/**
 * CLI del circuito en GitHub Actions (workflow `corrector-v2.yml`). Cada subcomando corre en un JOB distinto (máquina
 * virtual distinta) y recibe SOLO la credencial que necesita:
 *
 *   detect   [corrector-detector] App DETECTOR (lectura) + VERCEL_LOGS_READ_TOKEN opcional → signals.json
 *   claim    [corrector-writer]   App CORRECTOR: expediente + política + reclamo CAS + reserva del Cost Guard → claim.json
 *   model    [corrector-hold]     SOLO la clave del modelo (aprobación humana). Sin token de GitHub/Vercel/Supabase.
 *                                 Una llamada; ediciones vía herramientas controladas → corrector.patch + model.json
 *   verify   [sin environment]    SIN secretos: aplica el parche y corre las pruebas de la política → tests.json
 *   review   [corrector-reviewer] App REVIEWER: revisión estática independiente (no ejecuta el código) → verdict.json
 *   publish  [corrector-writer]   App CORRECTOR: concilia el costo SIEMPRE; si todo aprobó, rama corrector/<id> + PR BORRADOR
 *   attest   [corrector-reviewer] App REVIEWER: deja su revisión (COMMENT) en el PR borrador
 *
 * El código del modelo solo se EJECUTA en `verify`, que no tiene ningún secreto. Nada fusiona ni despliega.
 */
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync, existsSync, appendFileSync } from "node:fs";
import { join } from "node:path";
import { fromAqlDefect, fromCiFailure, fromCustomerJob, upsertDossier } from "./detect";
import { aqlSentinelBlock } from "./aql-sentinel-gate";
import type { Queue } from "../mystery-shopper/quality-loop/model";
import { GitHubQueueStore, STATE_BRANCH } from "../mystery-shopper/quality-loop/github-store";
import { applyDecision, classify, loadPolicyFromBase, type LoadedPolicy } from "./policy";
import { parseBudget, reserve, settle, callPermitted, costFromUsage, maxCostUsd, BUDGET_PATH, initialLedger, type CostLedger, type BudgetConfig, type CallRequest, type Reservation } from "./cost-guard";
import { GitHubCasDoc, casUpdate, claimDossier, initialState, releaseClaim, CORRECTOR_STATE_BRANCH, type Claim, type CorrectorState } from "./store";
import { Supervisor } from "./supervisor";
import { ControlledTools } from "./tools";
import { buildRepairRequest, callOpenAI, responseModelMatches, OPENAI_HOST, DEFAULT_CAPS, type CallOutcome } from "./openai";
import { review } from "./reviewer";
import { runPolicyTest } from "./pipeline";
import { GitHubDraftForge } from "./forge";
import { APP_SLUGS, type Identity } from "./identities";
import { fromVercelDeploymentStatus, vercelBuildLog, vercelRuntimeSignals, type GhDeployment, type GhDeploymentStatus } from "./vercel";
import { StopError, type Dossier, type Signal } from "./types";

export const REPO = "hanzmo16-png/Atomivid";
export const DEFAULT = "claude/atomivid-mvp-setup-0079jv";
/** Ventana para que el propietario apruebe el job `model` antes de que el reclamo caduque. */
export const APPROVAL_WINDOW_MIN = 60;
export const MODEL_STEP_NAME = "Llamada única al modelo";

const env = (k: string) => { const v = process.env[k]; if (!v) throw new Error(`MISSING_${k}`); return v; };
const gitRaw = (...a: string[]) => execFileSync("git", a, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], maxBuffer: 64 * 1024 * 1024 });
const git = (...a: string[]) => gitRaw(...a).trim();
/** El parche se toma SIN recortar: `trim()` borraría el espacio de una línea de contexto vacía final y corrompería el diff. */
export const patchFromWorktree = (baseSha: string, cwd?: string) => execFileSync("git", ["diff", "--no-ext-diff", "--binary", baseSha], { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], maxBuffer: 64 * 1024 * 1024 });
const out = (f: string, v: unknown) => writeFileSync(f, JSON.stringify(v, null, 2) + "\n");
const readJson = <T>(f: string): T | null => (existsSync(f) ? JSON.parse(readFileSync(f, "utf8")) as T : null);
const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");
const setOutput = (k: string, v: string) => { if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `${k}=${v}\n`); };
const appIdentity = (role: "CORRECTOR" | "REVIEWER", slug: string): Identity => ({ role, login: `${APP_SLUGS[role]}[bot]`, type: "Bot", appSlug: slug });
const remoteBaseSha = () => git("ls-remote", `https://github.com/${REPO}.git`, `refs/heads/${DEFAULT}`).split(/\s/)[0];
function stopRequested() { return process.env.CORRECTOR_V2_ENABLED !== "true" || existsSync(join(process.env.RUNNER_TEMP ?? "/tmp", "CORRECTOR_STOP")); }

async function gh(path: string, token: string, init: RequestInit = {}) {
  const r = await fetch(`https://api.github.com/repos/${REPO}${path}`, { ...init, headers: { authorization: `Bearer ${token}`, accept: "application/vnd.github+json", ...(init.headers ?? {}) } });
  if (!r.ok) throw new Error(`GITHUB_${r.status}:${path.split("?")[0]}`);
  return r;
}

/** Comprueba que el token es de instalación de la App esperada (no de la cuenta compartida). */
export async function assertAppToken(token: string, slug: string, actualSlug: string | undefined, fetcher: typeof fetch = fetch) {
  // El slug lo entrega actions/create-github-app-token (salida del paso, no editable por el código): un Client ID cruzado entre environments se detecta aquí.
  if (actualSlug !== slug) throw new StopError("IDENTITY:APP_SLUG_MISMATCH", `${actualSlug ?? "none"}!=${slug}`);
  const r = await fetcher("https://api.github.com/installation/repositories?per_page=100", { headers: { authorization: `Bearer ${token}`, accept: "application/vnd.github+json" } });
  if (!r.ok) throw new StopError("IDENTITY:NOT_AN_APP_INSTALLATION_TOKEN", slug);
  const j = await r.json() as { repositories: { full_name: string }[] };
  // Instalada SOLO en Atomivid: una instalación más amplia es un error de configuración.
  if (j.repositories.length !== 1 || j.repositories[0].full_name !== REPO) throw new StopError("IDENTITY:INSTALLATION_NOT_SCOPED_TO_ATOMIVID", slug);
}

/** Archivos de PR abiertos de Claude/Codex = reservas que el corrector no puede tocar. */
async function foreignReservations(token: string): Promise<string[]> {
  const prs = await (await gh("/pulls?state=open&per_page=100", token)).json() as { number: number; head: { ref: string } }[];
  const files: string[] = [];
  for (const p of prs.filter(p => /^(claude|codex|chatgpt|cursor)\//.test(p.head.ref))) {
    const fs = await (await gh(`/pulls/${p.number}/files?per_page=100`, token)).json() as { filename: string }[];
    files.push(...fs.map(f => f.filename));
  }
  return [...new Set(files)];
}

/**
 * Nombres de variables de entorno que NO deben existir en el job del modelo (cualquier credencial que no sea la clave
 * del modelo) ni en `verify` (ninguna credencial). Solo se devuelven NOMBRES, nunca valores.
 */
export function isolationViolations(e: Record<string, string | undefined>, job: "model" | "verify"): string[] {
  const credential = /(TOKEN|SECRET|PRIVATE_KEY|API_KEY|DATABASE_URL|PASSWORD|SERVICE_ROLE|SUPABASE|VERCEL_.*TOKEN|_PAT$|^GH_)/i;
  return Object.keys(e).filter(k => e[k] !== undefined && e[k] !== "" && credential.test(k) && !(job === "model" && k === "CORRECTOR_MODEL_API_KEY")).sort();
}

// ─────────────────────────────── detect ───────────────────────────────
async function detect() {
  const token = env("DETECTOR_TOKEN");
  await assertAppToken(token, "atomivid-detector", process.env.DETECTOR_APP_SLUG);
  const at = new Date().toISOString(); const source = process.env.DETECT_SOURCE ?? "ci";
  const vtoken = process.env.VERCEL_LOGS_READ_TOKEN || null;
  let signals: Signal[] = [];
  if (source === "aql") {
    // Mystery Shopper / AQL: se reutiliza su cola y su fingerprint (lectura).
    const q = (await new GitHubQueueStore(REPO, token).read()).state;
    signals = q.defects.map(d => fromAqlDefect(d, `https://github.com/${REPO}/blob/${STATE_BRANCH}/state.json`, at)).filter((x): x is Signal => !!x).slice(0, 10);
  } else if (source === "vercel") {
    // Build de Producción fallido (estado que Vercel publica en GitHub). El log del build solo si hay token de Vercel.
    const id = Number(env("DEPLOYMENT_ID"));
    const d = await (await gh(`/deployments/${id}`, token)).json() as GhDeployment;
    const sts = await (await gh(`/deployments/${id}/statuses?per_page=10`, token)).json() as GhDeploymentStatus[];
    const st = sts.find(s => ["failure", "error"].includes(s.state));
    let log: string | null = null;
    const host = st?.environment_url ? new URL(st.environment_url).hostname : null;
    if (st && vtoken && host) log = await vercelBuildLog(host, vtoken).catch(e => `log no disponible: ${(e as Error).message}`);
    const s = st ? fromVercelDeploymentStatus(d, st, log, at) : null;
    signals = s ? [s] : [];
  } else if (source === "customer-job") {
    // Vigilante de clientes: la referencia ya viene validada por el gate; aquí se vuelve a validar (falla cerrado).
    const s = fromCustomerJob({ repo: REPO, failureRef: process.env.FAILURE_REF ?? "", issueNumber: Number(process.env.ISSUE_NUMBER ?? "0"), baseSha: env("BASE_SHA"), at });
    signals = s ? [s] : [];
  } else if (source === "vercel-runtime") {
    if (!vtoken) { out("signals.json", []); console.log("detect(vercel-runtime): falta VERCEL_LOGS_READ_TOKEN en corrector-detector"); return; }
    signals = (await vercelRuntimeSignals(vtoken, at)).signals;
  } else {
    const runId = Number(env("SOURCE_RUN_ID"));
    const run = await (await gh(`/actions/runs/${runId}`, token)).json() as { name: string; head_sha: string; conclusion: string; head_branch: string };
    if (run.head_branch !== DEFAULT) { out("signals.json", []); console.log("detect: run no es de la rama por defecto; ignorado"); return; }
    const jobs = await (await gh(`/actions/runs/${runId}/jobs?per_page=100`, token)).json() as { jobs: { id: number; name: string; conclusion: string }[] };
    for (const j of jobs.jobs.filter(j => j.conclusion === "failure").slice(0, 5)) {
      const log = await (await gh(`/actions/jobs/${j.id}/logs`, token)).text(); // DATO NO CONFIABLE
      const tail = log.split("\n").slice(-400).join("\n");
      const failingTest = /((?:src|scripts)\/[A-Za-z0-9_./-]+\.test\.tsx?)/.exec(tail.split("\n").find(l => /not ok|✖|FAIL/.test(l) && /\.test\.tsx?/.test(l)) ?? "")?.[1];
      const s = fromCiFailure({ repo: REPO, runId, workflow: run.name, jobName: j.name, headSha: run.head_sha, conclusion: j.conclusion, logExcerpt: tail, failingTest, at });
      if (s) signals.push(s);
    }
  }
  out("signals.json", signals); console.log(`detect(${source}): ${signals.length} señales`);
}

// ─────────────────────────────── claim ───────────────────────────────
export type ClaimFile = {
  outcome: "CLAIMED" | "BLOCKED" | "NO_SIGNAL"; code?: string; dossier?: Dossier; claim?: Claim; reservation?: Reservation; correctorSlug?: string;
  request?: { model: string; sha256: string; inputUpperBoundTokens: number; maxOutputTokens: number; serviceTier: string }; foreign?: string[];
};

function budgetAt(baseSha: string): BudgetConfig {
  let t: string | null = null; try { t = git("show", `${baseSha}:${BUDGET_PATH}`); } catch { /* sin presupuesto en la base */ } return parseBudget(t);
}
/** Modelo configurado y con precio autorizado: "openai:<modelo>". Cualquier otro proveedor o modelo sin precio → null. */
export function authorizedModel(model: string, budget: BudgetConfig): { provider: "openai"; name: string; serviceTier: string } | null {
  const [provider, name, ...rest] = model.split(":");
  if (provider !== "openai" || !name || rest.length || !budget.authorized) return null;
  const p = Object.prototype.hasOwnProperty.call(budget.prices, model) ? budget.prices[model] : undefined;
  if (!p || !p.serviceTier) return null;
  return { provider, name, serviceTier: p.serviceTier };
}
const callCaps = (b: BudgetConfig) => ({ maxInputTokens: Math.min(b.callCaps?.maxInputTokens ?? DEFAULT_CAPS.maxInputTokens, DEFAULT_CAPS.maxInputTokens), maxOutputTokens: Math.min(b.callCaps?.maxOutputTokens ?? DEFAULT_CAPS.maxOutputTokens, DEFAULT_CAPS.maxOutputTokens) });

function filesForPrompt(baseSha: string, d: Dossier, policy: LoadedPolicy) {
  const cat = policy.policy.categories.find(c => c.id === d.category)!;
  // Solo archivos de la allowlist citados por el expediente, leídos del objeto Git de la base.
  const paths = cat.allow.filter(p => d.candidateFiles.includes(p));
  // Archivos de prueba citados por los comandos de la política (solo lectura, para que el modelo vea qué se espera).
  const extra = [...new Set(cat.tests.flatMap(t => t.split(" ").filter(x => /^[\w./-]+\.test\.tsx?$/.test(x))))].filter(p => !paths.includes(p)).slice(0, 2);
  return [...paths, ...extra].map(p => ({ path: p, content: git("show", `${baseSha}:${p}`) + "\n" }));
}

/** Un expediente ya visto se puede retomar SOLO si quedó clasificado GREEN y nunca se reservó gasto para él (no consumió su intento). */
export function resumableDossier(d: Pick<Dossier, "id" | "state" | "tier">, dossiersWithReservations: Set<string>): boolean {
  return d.state === "CLASSIFIED" && d.tier === "GREEN" && !dossiersWithReservations.has(d.id);
}

async function claimCmd() {
  const token = env("CORRECTOR_TOKEN"); const baseSha = env("BASE_SHA"); const runId = env("GITHUB_RUN_ID"); const slug = env("CORRECTOR_APP_SLUG");
  await assertAppToken(token, "atomivid-corrector", process.env.CORRECTOR_APP_SLUG);
  const corrector = appIdentity("CORRECTOR", slug);
  const policy = loadPolicyFromBase(baseSha); const budget = budgetAt(baseSha);
  const state = new GitHubCasDoc<CorrectorState>(REPO, "state", initialState, token);
  const ledger = new GitHubCasDoc<CostLedger>(REPO, "cost", initialLedger, token);
  const signals = (readJson<Signal[]>("signals.json") ?? []);
  const sig = signals[0]; const done = (v: ClaimFile) => { out("claim.json", v); setOutput("claimed", v.outcome === "CLAIMED" ? "true" : "false"); console.log(`claim: ${v.outcome} ${v.code ?? ""}`); };
  if (!sig) return done({ outcome: "NO_SIGNAL" });
  if (sig.sha !== baseSha) return done({ outcome: "BLOCKED", code: "SIGNAL_SHA_NOT_BASE" });
  if (sig.origin === "mystery-shopper") {
    const queue = await new GitHubQueueStore(REPO, token).read().then(r => r.state).catch(() => null);
    const block = aqlSentinelBlock(queue, sig.aqlDefectId, baseSha, new Date().toISOString());
    if (block) return done({ outcome: "BLOCKED", code: block });
  }
  if (!policy) return done({ outcome: "BLOCKED", code: "NO_POLICY_ON_BASE" });
  const at = () => new Date().toISOString();
  // Modelo, precio y presupuesto ANTES de persistir nada: una configuración incompleta no debe «quemar» el expediente.
  const m = authorizedModel(process.env.CORRECTOR_MODEL ?? "", budget);
  if (!m) return done({ outcome: "BLOCKED", code: "NO_AUTHORIZED_MODEL" });
  if (!budget?.authorized) return done({ outcome: "BLOCKED", code: "BUDGET_NOT_AUTHORIZED" });
  if ((await state.read()).value.ownerStop) return done({ outcome: "BLOCKED", code: "OWNER_STOP" });
  const spent = new Set((await ledger.read()).value.reservations.map(r => r.dossierId));
  const { dossier, created } = await casUpdate(state, s => { s.enabled = !stopRequested(); const r = upsertDossier(s.dossiers, sig); if (r.created) s.dossiers.push(r.dossier); return r; });
  if (!created && !resumableDossier(dossier, spent)) return done({ outcome: "BLOCKED", code: "DUPLICATE_DOSSIER", dossier });
  const dec = classify(dossier, policy);
  if (created) await casUpdate(state, s => { applyDecision(s.dossiers.find(d => d.id === dossier.id)!, dec); });
  if (dec.tier !== "GREEN" || (!created && dossier.tier !== "GREEN")) return done({ outcome: "BLOCKED", code: dec.reason, dossier });
  // El CAS modifica la copia leída dentro de casUpdate: se relee el expediente YA clasificado (categoría incluida).
  const classified = (await state.read()).value.dossiers.find(d => d.id === dossier.id);
  if (!classified || classified.tier !== "GREEN" || classified.category !== dec.category.id) return done({ outcome: "BLOCKED", code: "CLASSIFICATION_NOT_PERSISTED", dossier });
  const caps = callCaps(budget);
  // Ensayo del Cost Guard ANTES de consumir el único intento: si hoy no cabe (tope diario/mensual, otra reserva abierta,
  // incertidumbre), el expediente queda CLASSIFIED y se retoma en la siguiente detección, sin gasto.
  {
    const preReq = buildRepairRequest({ dossier: classified, files: filesForPrompt(baseSha, classified, policy), model: m.name, serviceTier: m.serviceTier, maxOutputTokens: caps.maxOutputTokens });
    if (preReq.inputUpperBoundTokens > caps.maxInputTokens) return done({ outcome: "BLOCKED", code: "INPUT_EXCEEDS_CALL_CAP", dossier: classified });
    try { reserve(structuredClone((await ledger.read()).value), budget, { mode: "metered", model: `openai:${m.name}`, maxInputTokens: preReq.inputUpperBoundTokens, maxOutputTokens: preReq.maxOutputTokens, maxReasoningTokens: 0 }, dossier.id, runId, at()); }
    catch (e) { return done({ outcome: "BLOCKED", code: (e as Error).message, dossier }); }
  }
  const foreign = await foreignReservations(token);
  const claim = await casUpdate(state, s => claimDossier(s, dossier.id, corrector.login, runId, baseSha, at(), APPROVAL_WINDOW_MIN + dec.category.maxMinutes, [{ files: foreign }]));
  const fresh = (await state.read()).value.dossiers.find(d => d.id === dossier.id)!;
  try {
    const sup = new Supervisor({ runId, baseSha, policy, dossier: fresh, claim, corrector, startedAt: Date.now(), now: Date.now, stopRequested, currentBaseSha: remoteBaseSha,
      foreignReservedFiles: foreign, allowedHosts: [OPENAI_HOST], openReservationIds: () => [] });
    const files = filesForPrompt(baseSha, fresh, policy); for (const f of files) sup.guard({ kind: "read", path: f.path });
    const req = buildRepairRequest({ dossier: fresh, files, model: m.name, serviceTier: m.serviceTier, maxOutputTokens: caps.maxOutputTokens });
    if (req.inputUpperBoundTokens > caps.maxInputTokens) throw new StopError("INPUT_EXCEEDS_CALL_CAP", `${req.inputUpperBoundTokens}>${caps.maxInputTokens}`);
    const call: CallRequest = { mode: "metered", model: `openai:${m.name}`, maxInputTokens: req.inputUpperBoundTokens, maxOutputTokens: req.maxOutputTokens, maxReasoningTokens: 0 };
    if (fresh.origin === "mystery-shopper") {
      const queue = await new GitHubQueueStore(REPO, token).read().then(r => r.state).catch(() => null);
      const block = aqlSentinelBlock(queue, fresh.aqlDefectId, baseSha, at());
      if (block) throw new StopError(block);
    }
    const reservation = await casUpdate(ledger, l => reserve(l, budget, call, fresh.id, runId, at()));
    done({ outcome: "CLAIMED", dossier: fresh, claim, reservation, correctorSlug: slug, foreign,
      request: { model: m.name, sha256: req.sha256, inputUpperBoundTokens: req.inputUpperBoundTokens, maxOutputTokens: req.maxOutputTokens, serviceTier: m.serviceTier } });
  } catch (e) {
    const code = e instanceof StopError ? e.code : (e as Error).message;
    await casUpdate(state, s => releaseClaim(s, claim.token, at(), "BLOCKED", code)).catch(() => {});
    done({ outcome: "BLOCKED", code, dossier: fresh });
  }
}

// ─────────────────────────────── model ───────────────────────────────
/** Lee la rama de estado pública SIN credenciales (git anónimo) para verificar el reclamo y la reserva. */
function publicStateDoc<T>(name: "state" | "cost"): T | null {
  try { execFileSync("git", ["fetch", "-q", "--depth=1", `https://github.com/${REPO}.git`, `refs/heads/${CORRECTOR_STATE_BRANCH}:refs/corrector-state`], { stdio: "ignore" }); }
  catch { return null; }
  try { return JSON.parse(git("show", `refs/corrector-state:corrector/${name}.json`)) as T; } catch { return null; }
}

/** Read fresh AQL state anonymously: isolated model job gets no additional credential. */
function assertLiveAql(dossier: Dossier, baseSha: string) {
  if (dossier.origin !== "mystery-shopper") return;
  let queue: Queue | null = null;
  try {
    execFileSync("git", ["fetch", "-q", "--depth=1", `https://github.com/${REPO}.git`, `+refs/heads/${STATE_BRANCH}:refs/corrector-aql-state`], { stdio: "ignore", timeout: 30_000 });
    queue = JSON.parse(git("show", "refs/corrector-aql-state:state.json")) as Queue;
  } catch { /* Fail closed. */ }
  const block = aqlSentinelBlock(queue, dossier.aqlDefectId, baseSha, new Date().toISOString());
  if (block) throw new StopError(block);
}

export type ModelFile = { outcome: "PATCH_READY" | "NO_EDITS" | "STOPPED" | "MODEL_ERROR"; code?: string; dossierId: string; reservationId: string; requestSha256: string;
  call?: Omit<CallOutcome, "output"> & { edits: number }; diagnosis?: string; patchSha256?: string; supervisor?: Supervisor["log"] };

/** Pre-chequeo (paso separado, ANTES de la llamada). Si este paso no termina bien, la llamada nunca ocurre. */
async function modelPrecheck() {
  const baseSha = env("BASE_SHA"); const runId = env("GITHUB_RUN_ID");
  const c = readJson<ClaimFile>("claim.json"); if (!c || c.outcome !== "CLAIMED") throw new StopError("NO_CLAIM");
  const s = publicStateDoc<CorrectorState>("state"); const l = publicStateDoc<CostLedger>("cost");
  if (!s || !s.enabled || s.ownerStop) throw new StopError("PERSISTENT_STOP_ON_STATE_BRANCH");
  const claim = s?.claims.find(x => x.token === c.claim!.token);
  if (!claim || claim.runId !== runId || claim.baseSha !== baseSha || Date.parse(claim.expiresAt) <= Date.now()) throw new StopError("CLAIM_NOT_VALID_ON_STATE_BRANCH");
  const r = l?.reservations.find(x => x.id === c.reservation!.id);
  if (!r || r.state !== "OPEN" || r.runId !== runId || r.dossierId !== c.dossier!.id) throw new StopError("RESERVATION_NOT_OPEN_ON_STATE_BRANCH");
  const permit = callPermitted(l, budgetAt(baseSha), r.id, runId, c.dossier!.id, new Date().toISOString());
  if (permit) throw new StopError(`COST_GUARD:${permit}`);
  assertLiveAql(c.dossier!, baseSha);
  if (remoteBaseSha() !== baseSha) throw new StopError("BASE_SHA_MOVED");
  if (stopRequested()) throw new StopError("STOP_REQUESTED");
  console.log(`precheck OK: reserva ${r.id} máx USD ${r.maxUsd.toFixed(4)}`);
}

async function modelCmd() {
  const baseSha = env("BASE_SHA"); const runId = env("GITHUB_RUN_ID"); const key = env("CORRECTOR_MODEL_API_KEY");
  // Aislamiento: este proceso no debe ver credenciales de GitHub, Vercel ni Supabase.
  const leaked = isolationViolations(process.env, "model");
  if (leaked.length) throw new StopError("ISOLATION:FOREIGN_CREDENTIAL_IN_MODEL_ENV", leaked.join(","));
  const c = readJson<ClaimFile>("claim.json")!; const d = c.dossier!; const res = c.reservation!;
  const policy = loadPolicyFromBase(baseSha); const budget = budgetAt(baseSha);
  const base: ModelFile = { outcome: "STOPPED", dossierId: d.id, reservationId: res.id, requestSha256: c.request!.sha256 };
  const sup = new Supervisor({ runId, baseSha, policy, dossier: d, claim: c.claim!, corrector: appIdentity("CORRECTOR", c.correctorSlug!), startedAt: Date.now(), now: Date.now, stopRequested,
    currentBaseSha: remoteBaseSha, foreignReservedFiles: c.foreign ?? [], allowedHosts: [OPENAI_HOST], openReservationIds: () => [res.id] });
  try {
    const m = authorizedModel(process.env.CORRECTOR_MODEL ?? "", budget);
    if (!m || m.name !== c.request!.model) throw new StopError("MODEL_NOT_THE_RESERVED_ONE");
    const files = filesForPrompt(baseSha, d, policy!); for (const f of files) sup.guard({ kind: "read", path: f.path });
    const req = buildRepairRequest({ dossier: d, files, model: m.name, serviceTier: m.serviceTier, maxOutputTokens: c.request!.maxOutputTokens });
    if (req.sha256 !== c.request!.sha256 || req.inputUpperBoundTokens !== c.request!.inputUpperBoundTokens) throw new StopError("REQUEST_DIFFERS_FROM_RESERVATION");
    const reserved = maxCostUsd({ mode: "metered", model: `openai:${m.name}`, maxInputTokens: req.inputUpperBoundTokens, maxOutputTokens: req.maxOutputTokens, maxReasoningTokens: 0 }, budget);
    if (reserved === null || Math.abs(reserved - res.maxUsd) > 1e-9) throw new StopError("RESERVATION_AMOUNT_MISMATCH");
    assertLiveAql(d, baseSha);
    // Revalidación justo antes de llamar (estado público fresco): interruptor de gasto, bloqueos y período.
    const permit = callPermitted(publicStateDoc<CostLedger>("cost"), budget, res.id, runId, d.id, new Date().toISOString());
    if (permit) throw new StopError(`COST_GUARD:${permit}`);
    const live = publicStateDoc<CorrectorState>("state");
    if (!live || !live.enabled || live.ownerStop) throw new StopError("PERSISTENT_STOP_ON_STATE_BRANCH");
    sup.guard({ kind: "model-call", reservationId: res.id, host: OPENAI_HOST });
    const r = await callOpenAI(req, key);
    const { output, ...call } = r;
    const callInfo = { ...call, edits: output?.edits.length ?? 0 };
    // Se registra el uso INMEDIATAMENTE: si algo falla después, la conciliación igual conoce el costo real.
    out("model.json", { ...base, outcome: "MODEL_ERROR", code: "PROCESSING", call: callInfo } satisfies ModelFile);
    if (r.error) { out("model.json", { ...base, outcome: "MODEL_ERROR", code: r.error, call: callInfo, supervisor: sup.log } satisfies ModelFile); return; }
    if (!responseModelMatches(m.name, r.responseModel)) { out("model.json", { ...base, outcome: "MODEL_ERROR", code: "RESPONSE_MODEL_MISMATCH", call: callInfo, supervisor: sup.log } satisfies ModelFile); return; }
    const tools = new ControlledTools(process.cwd(), sup);
    for (const e of output!.edits) tools.write(e.path, e.content);
    const patch = patchFromWorktree(baseSha);
    writeFileSync("corrector.patch", patch);
    out("model.json", { ...base, outcome: tools.edits.length ? "PATCH_READY" : "NO_EDITS", call: callInfo, diagnosis: output!.diagnosis, patchSha256: sha256(patch), supervisor: sup.log } satisfies ModelFile);
  } catch (e) {
    const code = e instanceof StopError ? e.code : (e as Error).message;
    const prev = readJson<ModelFile>("model.json");
    out("model.json", { ...(prev ?? base), outcome: "STOPPED", code, supervisor: sup.log } satisfies ModelFile);
    process.exitCode = 1;
  }
}

// ─────────────────────────────── verify (sin secretos) ───────────────────────────────
async function verifyCmd() {
  const baseSha = env("BASE_SHA");
  const leaked = isolationViolations(process.env, "verify");
  if (leaked.length) throw new StopError("ISOLATION:SECRET_IN_VERIFY_ENV", leaked.join(","));
  const m = readJson<ModelFile>("model.json"); const c = readJson<ClaimFile>("claim.json");
  if (!m || m.outcome !== "PATCH_READY" || !c?.dossier) { out("tests.json", { ran: false, reason: m?.outcome ?? "NO_MODEL_OUTPUT" }); return; }
  const patch = readFileSync("corrector.patch", "utf8");
  if (sha256(patch) !== m.patchSha256) throw new StopError("PATCH_TAMPERED");
  const cat = loadPolicyFromBase(baseSha)?.policy.categories.find(x => x.id === c.dossier!.category);
  if (!cat) { out("tests.json", { ran: false, reason: "CATEGORY_NOT_IN_BASE_POLICY" }); return; }
  execFileSync("git", ["apply", "--index", "corrector.patch"], { stdio: "ignore" });
  const image = process.env.CORRECTOR_SANDBOX_IMAGE;
  const tests = cat.tests.map((cmd, i) => ({ cmd, ok: image ? runPolicyTestSandboxed(cmd, process.cwd(), image, i) : runPolicyTest(cmd, process.cwd(), 5 * 60_000) }));
  out("tests.json", { ran: true, patchSha256: m.patchSha256, baseSha, tests });
}

/** Código no confiable: cada prueba corre en su propio contenedor SIN RED, con el repositorio montado en SOLO LECTURA, y el
 * resultado es el código de salida del proceso principal. Ningún proceso del parche puede escribir `tests.json`, `.git` ni
 * nada del runner, y todos mueren con el contenedor antes de que este proceso (de confianza) escriba el resultado. */
export function sandboxArgs(cmd: string, cwd: string, image: string, name: string, uid: string): string[] | null {
  const [bin, ...args] = cmd.split(" ");
  if (bin !== "node") return null;
  return ["run", "--rm", "--name", name, "--network", "none", "--read-only", "--tmpfs", "/tmp:exec", "--user", uid,
    "--cap-drop", "ALL", "--security-opt", "no-new-privileges", "--pids-limit", "512", "--memory", "4g",
    "-e", "NODE_ENV=test", "-e", "HOME=/tmp", "-v", `${cwd}:/w:ro`, "-w", "/w", image, "timeout", "-s", "KILL", "300", "node", ...args];
}
function runPolicyTestSandboxed(cmd: string, cwd: string, image: string, i: number): boolean {
  const name = `corrector-verify-${process.pid}-${i}`;
  const uid = `${process.getuid?.() ?? 1000}:${process.getgid?.() ?? 1000}`;
  const args = sandboxArgs(cmd, cwd, image, name, uid); if (!args) return false;
  try { execFileSync("docker", args, { stdio: "ignore", timeout: 6 * 60_000 }); return true; }
  catch { return false; }
  finally { try { execFileSync("docker", ["rm", "-f", name], { stdio: "ignore" }); } catch { /* ya no existe */ } }
}

// ─────────────────────────────── review (identidad REVIEWER, no ejecuta código) ───────────────────────────────
async function reviewCmd() {
  const token = env("REVIEWER_TOKEN"); const baseSha = env("BASE_SHA"); const slug = env("REVIEWER_APP_SLUG");
  await assertAppToken(token, "atomivid-reviewer", process.env.REVIEWER_APP_SLUG);
  const m = readJson<ModelFile>("model.json"); const c = readJson<ClaimFile>("claim.json"); const t = readJson<{ ran: boolean; patchSha256?: string; tests?: { cmd: string; ok: boolean }[] }>("tests.json");
  if (!m || m.outcome !== "PATCH_READY" || !c?.dossier || !t?.ran) { out("verdict.json", { approved: false, findings: [`NOT_READY:${m?.outcome ?? "NO_MODEL"}`] }); return; }
  const patch = readFileSync("corrector.patch", "utf8");
  if (sha256(patch) !== m.patchSha256 || t.patchSha256 !== m.patchSha256) throw new StopError("PATCH_TAMPERED");
  const cat = loadPolicyFromBase(baseSha)?.policy.categories.find(x => x.id === c.dossier!.category);
  if (!cat) { out("verdict.json", { approved: false, findings: ["CATEGORY_NOT_IN_BASE_POLICY"] }); return; }
  execFileSync("git", ["apply", "--index", "corrector.patch"], { stdio: "ignore" }); // aplicar ≠ ejecutar
  const changed = git("diff", "--cached", "--name-only").split("\n").filter(Boolean);
  const before = new Map(changed.map(p => { try { return [p, git("show", `${baseSha}:${p}`) + "\n"] as const; } catch { return [p, ""] as const; } }));
  const v = review({ category: cat, changes: changed.map(p => ({ path: p, before: before.get(p) ?? "", after: readFileSync(p, "utf8") })), tests: t.tests ?? [], reviewer: appIdentity("REVIEWER", slug) });
  out("verdict.json", { ...v, reviewerSlug: slug, dossierId: c.dossier.id, patchSha256: m.patchSha256, baseSha, tests: t.tests });
  // Salida del JOB (no artefacto): el código no confiable del job verify puede subir artefactos con cualquier nombre aún libre,
  // pero no puede escribir las salidas de este job. publish y attest solo aceptan un verdict.json con este hash.
  setOutput("verdict_sha256", sha256(readFileSync("verdict.json", "utf8")));
}

/** El veredicto solo vale si los jobs verify y review terminaron bien y el archivo es el que review declaró en su salida. */
export function trustedVerdict(fileText: string | null, e: { verifyResult?: string; reviewResult?: string; verdictSha256?: string }): string | null {
  if (e.verifyResult !== "success") return `VERIFY_JOB_${e.verifyResult || "UNKNOWN"}`;
  if (e.reviewResult !== "success") return `REVIEW_JOB_${e.reviewResult || "UNKNOWN"}`;
  if (!e.verdictSha256 || !/^[a-f0-9]{64}$/.test(e.verdictSha256) || fileText === null || sha256(fileText) !== e.verdictSha256) return "VERDICT_NOT_FROM_REVIEW_JOB";
  return null;
}
const verdictText = () => { try { return readFileSync("verdict.json", "utf8"); } catch { return null; } };

// ─────────────────────────────── publish (concilia SIEMPRE) ───────────────────────────────
/** ¿Llegó a empezar el paso de la llamada? Se consulta la API de Actions de ESTE run (GITHUB_TOKEN de solo lectura). */
export async function modelStepStarted(runId: string, readToken: string, fetcher: typeof fetch = fetch): Promise<boolean | null> {
  const r = await fetcher(`https://api.github.com/repos/${REPO}/actions/runs/${runId}/jobs?per_page=100`, { headers: { authorization: `Bearer ${readToken}`, accept: "application/vnd.github+json" } });
  if (!r.ok) return null;
  const j = await r.json() as { jobs: { name: string; steps?: { name: string; status: string; conclusion: string | null }[] }[] };
  const job = j.jobs.find(x => /^Modelo/.test(x.name)); if (!job) return false;
  const step = job.steps?.find(s => s.name === MODEL_STEP_NAME);
  if (!step) return false;                                   // job rechazado / nunca corrió
  if (step.status !== "completed") return null;              // en curso: incierto
  return step.conclusion !== "skipped";                      // skipped = el pre-chequeo falló → no hubo llamada
}

async function publish() {
  const token = env("CORRECTOR_TOKEN"); const baseSha = env("BASE_SHA"); const runId = env("GITHUB_RUN_ID"); const slug = env("CORRECTOR_APP_SLUG");
  await assertAppToken(token, "atomivid-corrector", process.env.CORRECTOR_APP_SLUG);
  const c = readJson<ClaimFile>("claim.json");
  if (!c || c.outcome !== "CLAIMED") { out("publish.json", { outcome: "NOTHING_CLAIMED" }); return; }
  const m = readJson<ModelFile>("model.json"); const v = readJson<{ approved: boolean; findings: string[]; reviewer: string; reviewerSlug: string; dossierId: string; patchSha256: string; tests: { cmd: string; ok: boolean }[] }>("verdict.json");
  const budget = budgetAt(baseSha); const at = () => new Date().toISOString();
  const state = new GitHubCasDoc<CorrectorState>(REPO, "state", initialState, token);
  const ledger = new GitHubCasDoc<CostLedger>(REPO, "cost", initialLedger, token);
  // 1) Conciliación del Cost Guard (siempre, pase lo que pase después).
  const started = await modelStepStarted(runId, env("RUN_READ_TOKEN"));
  let actual: number | null; let note: string;
  if (started === false) { actual = 0; note = "MODEL_CALL_NOT_STARTED"; }
  else if (m?.call && !m.call.billingUnknown) { actual = m.call.usage ? costFromUsage(`openai:${c.request!.model}`, m.call.usage, budget) : 0; note = m.call.usage ? "USAGE" : `NOT_BILLED_HTTP_${m.call.httpStatus}`; }
  else if (m && !m.call && m.outcome === "STOPPED") { actual = 0; note = `STOPPED_BEFORE_CALL:${m.code}`; }
  else { actual = null; note = "USAGE_UNKNOWN"; }
  const settled = await casUpdate(ledger, l => { const r = l.reservations.find(x => x.id === c.reservation!.id); return r?.state === "OPEN" ? settle(l, r.id, actual, { usage: m?.call?.usage ?? null, note }) : r; });
  // 2) Publicación solo si todo aprobó.
  const fail = async (code: string) => { await casUpdate(state, s => { if (s.claims.some(x => x.token === c.claim!.token)) releaseClaim(s, c.claim!.token, at(), "BLOCKED", code); }); out("publish.json", { outcome: "BLOCKED", code, cost: settled }); console.log(`publish: BLOCKED ${code}`); };
  if (!m || m.outcome !== "PATCH_READY") return fail(`MODEL:${m?.outcome ?? "NONE"}:${m?.code ?? ""}`);
  const untrusted = trustedVerdict(verdictText(), { verifyResult: process.env.VERIFY_RESULT, reviewResult: process.env.REVIEW_RESULT, verdictSha256: process.env.VERDICT_SHA256 });
  if (untrusted) return fail(untrusted);
  if (!v?.approved || v.patchSha256 !== m.patchSha256 || v.dossierId !== c.dossier!.id) return fail(`REVIEW:${(v?.findings ?? ["NO_VERDICT"]).join(",")}`);
  const policy = loadPolicyFromBase(baseSha);
  const s0 = (await state.read()).value; const d = s0.dossiers.find(x => x.id === c.dossier!.id);
  const claim = s0.claims.find(x => x.token === c.claim!.token);
  if (!d || !policy || !claim) return fail("PUBLISH_WITHOUT_DOSSIER_POLICY_OR_CLAIM");
  const sup = new Supervisor({ runId, baseSha, policy, dossier: d, claim, corrector: appIdentity("CORRECTOR", slug), startedAt: Date.now(), now: Date.now, stopRequested,
    currentBaseSha: remoteBaseSha, foreignReservedFiles: c.foreign ?? [], allowedHosts: [], openReservationIds: () => [] });
  const branch = `corrector/${d.id}`;
  try {
    sup.guard({ kind: "approve", reviewer: appIdentity("REVIEWER", v.reviewerSlug) });
    sup.guard({ kind: "publish", branch, draft: true, reviewApproved: true });
    execFileSync("git", ["apply", "--index", "corrector.patch"], { stdio: "ignore" });
    execFileSync("git", ["-c", "user.name=atomivid-corrector[bot]", "-c", "user.email=atomivid-corrector[bot]@users.noreply.github.com", "commit", "-qm", `fix(corrector): ${d.id} [${d.category}]`], { stdio: "ignore" });
    const cost = settled?.actualUsd ?? null;
    const pr = await new GitHubDraftForge(REPO, token).openDraft({ workdir: process.cwd(), branch, base: DEFAULT, title: `[corrector] ${d.id}: ${d.category}`,
      body: [`Expediente **${d.id}** (${d.origin}, ${d.severity}) — categoría GREEN \`${d.category}\` de la política en \`${baseSha.slice(0, 7)}\`.`,
        `Evidencia: ${d.evidence[0].url}`, `Diagnóstico (modelo real \`${c.request!.model}\`): ${m.diagnosis ?? ""}`,
        `Pruebas (job sin secretos): ${v.tests.map(t => `${t.ok ? "PASS" : "FAIL"} \`${t.cmd}\``).join("; ")}`,
        `Revisión independiente: ${v.reviewer} — aprobada. Costo conciliado: USD ${cost === null ? "INCIERTO" : cost.toFixed(4)} (reservado ${c.reservation!.maxUsd.toFixed(4)}).`,
        `Run: https://github.com/${REPO}/actions/runs/${runId}`, "", "@hanzmo16-png: PR en BORRADOR. Solo tú puedes fusionarlo. El corrector no fusiona ni despliega."].join("\n") });
    await casUpdate(state, s => releaseClaim(s, claim.token, at(), "NOTIFIED", pr.url));
    out("publish.json", { outcome: "PR_DRAFT_NOTIFIED", pr, cost: settled }); setOutput("pr_number", String(pr.number ?? ""));
    console.log(`publish: PR borrador ${pr.url}`);
  } catch (e) { return fail(e instanceof StopError ? e.code : (e as Error).message); }
}

// ─────────────────────────────── attest ───────────────────────────────
async function attest() {
  const token = env("REVIEWER_TOKEN"); const pr = Number(env("PR_NUMBER"));
  await assertAppToken(token, "atomivid-reviewer", process.env.REVIEWER_APP_SLUG);
  const untrusted = trustedVerdict(verdictText(), { verifyResult: "success", reviewResult: process.env.REVIEW_RESULT, verdictSha256: process.env.VERDICT_SHA256 });
  if (untrusted) throw new StopError(untrusted);
  const v = readJson<{ approved: boolean; findings: string[]; tests: { cmd: string; ok: boolean }[]; patchSha256: string }>("verdict.json")!;
  // COMMENT (no APPROVE): la revisión del corrector nunca cuenta como aprobación de merge; esa es del propietario.
  await gh(`/pulls/${pr}/reviews`, token, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ event: "COMMENT",
    body: `Revisión independiente (atomivid-reviewer): ${v.approved ? "sin hallazgos" : v.findings.join(", ")}.\nParche sha256 ${v.patchSha256}.\n${v.tests.map(t => `- ${t.ok ? "PASS" : "FAIL"} \`${t.cmd}\``).join("\n")}\nEsta revisión NO aprueba el merge: decide @hanzmo16-png.` }) });
  console.log(`attest: revisión publicada en #${pr}`);
}

/** Re-ejecutar jobs fallidos repite claim/model/publish con run_attempt > 1 sin pasar por el gate: el modelo se pagaría
 * dos veces y el ledger solo vería una. Reclamo, pre-chequeo y modelo exigen intento 1. `publish` y `attest` sí pueden repetirse:
 * solo concilian una reserva aún OPEN (idempotente) y publican; impedirlo dejaría la reserva abierta tras un fallo transitorio. */
export const SINGLE_ATTEMPT_COMMANDS = ["claim", "model-precheck", "model"] as const;
export function assertFirstAttempt(cmd: string, e: Record<string, string | undefined>): void {
  if (!(SINGLE_ATTEMPT_COMMANDS as readonly string[]).includes(cmd)) return;
  if (e.GITHUB_ACTIONS !== "true") return;
  if (e.GITHUB_RUN_ATTEMPT !== "1") throw new StopError("RERUN_FORBIDDEN_SINGLE_ATTEMPT", `${cmd} attempt=${e.GITHUB_RUN_ATTEMPT ?? "?"}`);
}

const cmds: Record<string, () => Promise<void>> = { detect, claim: claimCmd, "model-precheck": modelPrecheck, model: modelCmd, verify: verifyCmd, review: reviewCmd, publish, attest };
const cmd = process.argv[2];
if (process.argv[1]?.endsWith("cli.ts")) {
  const run = cmds[cmd];
  if (!run) { console.error(`uso: cli.ts ${Object.keys(cmds).join("|")}`); process.exit(2); }
  Promise.resolve().then(() => assertFirstAttempt(cmd, process.env)).then(run).catch(e => { console.error(`::error::corrector ${cmd}: ${e instanceof StopError ? e.code : (e as Error).message}`); process.exit(1); });
}
