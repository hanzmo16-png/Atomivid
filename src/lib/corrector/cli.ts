/**
 * CLI del circuito en GitHub Actions (workflow `corrector-v2.yml`). Cada subcomando corre en un job distinto,
 * con un token temporal de una GitHub App distinta:
 *   detect  (DETECTOR, solo lectura)  → señales estructuradas desde un run fallido de CI.
 *   correct (CORRECTOR)               → expediente + política + CAS + presupuesto + modelo + pruebas → parche (no publica).
 *   review  (REVIEWER, solo lectura)  → re-aplica el parche sobre la base, corre pruebas y revisa de forma independiente.
 *   publish (CORRECTOR)               → empuja corrector/<id> y abre PR BORRADOR solo con veredicto aprobado.
 * Sin modelo autorizado (precio fijado + presupuesto autorizado + clave) `correct` se detiene: nunca usa el stub en producción.
 */
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { fromAqlDefect, fromCiFailure, upsertDossier } from "./detect";
import { GitHubQueueStore, STATE_BRANCH } from "../mystery-shopper/quality-loop/github-store";
import { applyDecision, classify, loadPolicyFromBase } from "./policy";
import { parseBudget, reserve, settle, BUDGET_PATH, initialLedger, type CostLedger } from "./cost-guard";
import { GitHubCasDoc, casUpdate, claimDossier, initialState, releaseClaim, type CorrectorState } from "./store";
import { Supervisor } from "./supervisor";
import { ControlledTools } from "./tools";
import { MeteredApiAdapter, type ModelAdapter } from "./model-adapter";
import { review } from "./reviewer";
import { runPolicyTest } from "./pipeline";
import { GitHubDraftForge } from "./forge";
import { APP_SLUGS, type Identity } from "./identities";
import { StopError, type Signal } from "./types";

const REPO = "hanzmo16-png/Atomivid";
const DEFAULT = "claude/atomivid-mvp-setup-0079jv";
const env = (k: string) => { const v = process.env[k]; if (!v) throw new Error(`MISSING_${k}`); return v; };
const git = (...a: string[]) => execFileSync("git", a, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
const out = (f: string, v: unknown) => writeFileSync(f, JSON.stringify(v, null, 2) + "\n");
const appIdentity = (role: "CORRECTOR" | "REVIEWER"): Identity => ({ role, login: `${APP_SLUGS[role]}[bot]`, type: "Bot", appSlug: env(`${role}_APP_SLUG`) });

async function gh(path: string, token: string, init: RequestInit = {}) {
  const r = await fetch(`https://api.github.com/repos/${REPO}${path}`, { ...init, headers: { authorization: `Bearer ${token}`, accept: "application/vnd.github+json", ...(init.headers ?? {}) } });
  if (!r.ok) throw new Error(`GITHUB_${r.status}:${path.split("?")[0]}`);
  return r;
}

/** Comprueba que el token pertenece a la App esperada (no a la cuenta compartida). */
async function assertAppToken(token: string, slug: string) {
  // Solo un token de instalación de App responde a /installation/repositories; un token personal (cuenta compartida) falla.
  const r = await fetch("https://api.github.com/installation/repositories?per_page=1", { headers: { authorization: `Bearer ${token}`, accept: "application/vnd.github+json" } });
  if (!r.ok) throw new StopError("IDENTITY:NOT_AN_APP_INSTALLATION_TOKEN", slug);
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

async function detect() {
  const token = env("DETECTOR_TOKEN");
  await assertAppToken(token, "atomivid-detector");
  if (process.env.DETECT_SOURCE === "aql") {
    // Mystery Shopper / AQL: se reutiliza su cola y su fingerprint (lectura).
    const q = (await new GitHubQueueStore(REPO, token).read()).state;
    const signals = q.defects.map(d => fromAqlDefect(d, `https://github.com/${REPO}/blob/${STATE_BRANCH}/state.json`, new Date().toISOString())).filter((x): x is Signal => !!x).slice(0, 10);
    out("signals.json", signals); console.log(`detect(aql): ${signals.length} señales`); return;
  }
  const runId = Number(env("SOURCE_RUN_ID"));
  const run = await (await gh(`/actions/runs/${runId}`, token)).json() as { name: string; head_sha: string; conclusion: string; head_branch: string; event: string };
  if (run.head_branch !== DEFAULT) { out("signals.json", []); console.log("detect: run no es de la rama por defecto; ignorado"); return; }
  const jobs = await (await gh(`/actions/runs/${runId}/jobs?per_page=100`, token)).json() as { jobs: { id: number; name: string; conclusion: string }[] };
  const signals: Signal[] = [];
  for (const j of jobs.jobs.filter(j => j.conclusion === "failure").slice(0, 5)) {
    const log = await (await gh(`/actions/jobs/${j.id}/logs`, token)).text(); // DATO NO CONFIABLE
    const tail = log.split("\n").slice(-400).join("\n");
    const failingTest = /((?:src|scripts)\/[A-Za-z0-9_./-]+\.test\.tsx?)/.exec(tail.split("\n").find(l => /not ok|✖|FAIL/.test(l) && /\.test\.tsx?/.test(l)) ?? "")?.[1];
    const s = fromCiFailure({ repo: REPO, runId, workflow: run.name, jobName: j.name, headSha: run.head_sha, conclusion: j.conclusion, logExcerpt: tail, failingTest, at: new Date().toISOString() });
    if (s) signals.push(s);
  }
  out("signals.json", signals); console.log(`detect: ${signals.length} señales`);
}

function stopRequested() { return process.env.CORRECTOR_V2_ENABLED !== "true" || existsSync(join(process.env.RUNNER_TEMP ?? "/tmp", "CORRECTOR_STOP")); }

async function correct() {
  const token = env("CORRECTOR_TOKEN"); const baseSha = env("BASE_SHA"); const runId = env("GITHUB_RUN_ID");
  await assertAppToken(token, "atomivid-corrector");
  const corrector = appIdentity("CORRECTOR");
  const policy = loadPolicyFromBase(baseSha);
  let budgetText: string | null = null; try { budgetText = git("show", `${baseSha}:${BUDGET_PATH}`); } catch { /* sin presupuesto en la base */ }
  const budget = parseBudget(budgetText);
  const state = new GitHubCasDoc<CorrectorState>(REPO, "state", initialState, token);
  const ledger = new GitHubCasDoc<CostLedger>(REPO, "cost", initialLedger, token);
  const signals = JSON.parse(readFileSync("signals.json", "utf8")) as Signal[];
  const sig = signals[0]; if (!sig) { out("correct.json", { outcome: "NO_SIGNAL" }); return; }
  if (sig.sha !== baseSha) { out("correct.json", { outcome: "BLOCKED", code: "SIGNAL_SHA_NOT_BASE" }); return; }
  const now = () => Date.now(); const at = () => new Date().toISOString();
  const { dossier, created } = await casUpdate(state, s => { s.enabled = !stopRequested(); const r = upsertDossier(s.dossiers, sig); if (r.created) s.dossiers.push(r.dossier); return r; });
  if (!created) { out("correct.json", { outcome: "BLOCKED", code: "DUPLICATE_DOSSIER", dossierId: dossier.id }); return; }
  const dec = classify(dossier, policy);
  await casUpdate(state, s => { applyDecision(s.dossiers.find(d => d.id === dossier.id)!, dec); });
  if (dec.tier !== "GREEN") { out("correct.json", { outcome: "BLOCKED", code: dec.reason, tier: dec.tier, dossierId: dossier.id }); return; }
  const foreign = await foreignReservations(token);
  const claim = await casUpdate(state, s => claimDossier(s, dossier.id, corrector.login, runId, baseSha, at(), dec.category.maxMinutes, [{ files: foreign }]));
  const fresh = (await state.read()).value.dossiers.find(d => d.id === dossier.id)!;
  const key = process.env.CORRECTOR_MODEL_API_KEY; const model = process.env.CORRECTOR_MODEL ?? "";
  const [provider, name] = model.split(":") as ["anthropic" | "openai", string];
  if (!budget.prices[model] || !key || !["anthropic", "openai"].includes(provider)) {
    await casUpdate(state, s => releaseClaim(s, claim.token, at(), "BLOCKED", "NO_AUTHORIZED_MODEL"));
    out("correct.json", { outcome: "BLOCKED", code: "NO_AUTHORIZED_MODEL", dossierId: dossier.id }); return;
  }
  const adapter: ModelAdapter = new MeteredApiAdapter(provider, name, key);
  let resId: string | null = null; let open: string[] = [];
  const sup = new Supervisor({ runId, baseSha, policy, dossier: fresh, claim, corrector, startedAt: now(), now, stopRequested,
    currentBaseSha: () => git("ls-remote", `https://github.com/${REPO}.git`, `refs/heads/${DEFAULT}`).split(/\s/)[0],
    foreignReservedFiles: foreign, allowedHosts: [provider === "anthropic" ? "api.anthropic.com" : "api.openai.com"], openReservationIds: () => open });
  try {
    const res = await casUpdate(ledger, l => reserve(l, budget, adapter.request(fresh), fresh.id, runId, at())); resId = res.id; open = [res.id];
    const tools = new ControlledTools(process.cwd(), sup);
    const m = await adapter.run({ dossier: fresh, tools, sup, reservationId: res.id });
    await casUpdate(ledger, l => settle(l, res.id, m.actualUsd)); open = [];
    const tests = dec.category.tests.map(cmd => { sup.guard({ kind: "test", cmd }); return { cmd, ok: runPolicyTest(cmd, process.cwd(), 5 * 60_000) }; });
    const patch = git("diff", "--no-ext-diff", "--binary", baseSha, "--", ...dec.category.allow);
    writeFileSync("corrector.patch", patch + "\n");
    await casUpdate(state, s => releaseClaim(s, claim.token, at(), tests.every(t => t.ok) ? "TESTED" : "BLOCKED", tests.every(t => t.ok) ? "AWAITING_REVIEW" : "TESTS_FAILED"));
    out("correct.json", { outcome: tests.every(t => t.ok) ? "PATCH_READY" : "BLOCKED", dossierId: fresh.id, category: dec.category.id, label: m.label, model: m.model, diagnosis: m.diagnosis, tests,
      patchSha256: createHash("sha256").update(patch + "\n").digest("hex"), baseSha, supervisor: sup.log, reservationMaxUsd: res.maxUsd });
  } catch (e) {
    const code = e instanceof StopError ? e.code : (e as Error).message;
    if (resId && open.length) await casUpdate(ledger, l => settle(l, resId!, null)).catch(() => {});
    await casUpdate(state, s => releaseClaim(s, claim.token, at(), "STOPPED", code)).catch(() => {});
    out("correct.json", { outcome: "STOPPED", code, dossierId: fresh.id, supervisor: sup.log }); process.exitCode = 1;
  }
}

async function reviewCmd() {
  const token = env("REVIEWER_TOKEN"); const baseSha = env("BASE_SHA");
  await assertAppToken(token, "atomivid-reviewer");
  const c = JSON.parse(readFileSync("correct.json", "utf8")) as { outcome: string; dossierId: string; category: string; patchSha256: string };
  if (c.outcome !== "PATCH_READY") { out("verdict.json", { approved: false, findings: [`NOT_READY:${c.outcome}`] }); return; }
  const patch = readFileSync("corrector.patch", "utf8");
  if (createHash("sha256").update(patch).digest("hex") !== c.patchSha256) throw new Error("PATCH_TAMPERED");
  const policy = loadPolicyFromBase(baseSha); const cat = policy?.policy.categories.find(x => x.id === c.category);
  if (!cat) { out("verdict.json", { approved: false, findings: ["CATEGORY_NOT_IN_BASE_POLICY"] }); return; }
  const before = new Map(cat.allow.map(p => [p, git("show", `${baseSha}:${p}`) + "\n"]));
  execFileSync("git", ["apply", "--index", "corrector.patch"], { stdio: "ignore" });
  const changed = git("diff", "--cached", "--name-only").split("\n").filter(Boolean);
  const tests = cat.tests.map(cmd => ({ cmd, ok: runPolicyTest(cmd, process.cwd(), 5 * 60_000) }));
  const v = review({ category: cat, changes: changed.map(p => ({ path: p, before: before.get(p) ?? "", after: readFileSync(p, "utf8") })), tests, reviewer: appIdentity("REVIEWER") });
  out("verdict.json", { ...v, dossierId: c.dossierId, patchSha256: c.patchSha256, baseSha, tests });
}

async function publish() {
  const token = env("CORRECTOR_TOKEN"); const baseSha = env("BASE_SHA");
  await assertAppToken(token, "atomivid-corrector");
  const v = JSON.parse(readFileSync("verdict.json", "utf8")) as { approved: boolean; dossierId: string; patchSha256: string; findings: string[]; reviewer: string };
  const c = JSON.parse(readFileSync("correct.json", "utf8")) as { dossierId: string; category: string; diagnosis: string; label: string; patchSha256: string };
  const policy = loadPolicyFromBase(baseSha); const state = new GitHubCasDoc<CorrectorState>(REPO, "state", initialState, token);
  const d = (await state.read()).value.dossiers.find(x => x.id === c.dossierId);
  if (!d || !policy) throw new StopError("PUBLISH_WITHOUT_DOSSIER_OR_POLICY");
  // Solo un expediente que el job `correct` dejó en TESTED (reclamo CAS consumido en este mismo run) puede publicarse.
  if (d.state !== "TESTED" || !(await state.read()).value.events.some(e => e.text === `claim ${d.id} run=${env("GITHUB_RUN_ID")}`)) throw new StopError("PUBLISH_WITHOUT_CAS_CLAIM_IN_THIS_RUN");
  const claim = { dossierId: d.id, token: "publish", actor: appIdentity("CORRECTOR").login, runId: env("GITHUB_RUN_ID"), baseSha, expiresAt: new Date(Date.now() + 10 * 60_000).toISOString() };
  const sup = new Supervisor({ runId: claim.runId, baseSha, policy, dossier: d, claim, corrector: appIdentity("CORRECTOR"), startedAt: Date.now(), now: Date.now, stopRequested,
    currentBaseSha: () => git("ls-remote", `https://github.com/${REPO}.git`, `refs/heads/${DEFAULT}`).split(/\s/)[0], foreignReservedFiles: [], allowedHosts: [], openReservationIds: () => [] });
  const branch = `corrector/${d.id}`;
  sup.guard({ kind: "approve", reviewer: { role: "REVIEWER", login: v.reviewer, type: "Bot", appSlug: env("REVIEWER_APP_SLUG") } });
  sup.guard({ kind: "publish", branch, draft: true, reviewApproved: v.approved && v.patchSha256 === c.patchSha256 && v.dossierId === c.dossierId });
  execFileSync("git", ["apply", "--index", "corrector.patch"], { stdio: "ignore" });
  execFileSync("git", ["-c", "user.name=atomivid-corrector[bot]", "-c", "user.email=atomivid-corrector@users.noreply.github.com", "commit", "-qm", `fix(corrector): ${d.id} [${c.label}]`], { stdio: "ignore" });
  const pr = await new GitHubDraftForge(REPO, token).openDraft({ workdir: process.cwd(), branch, base: DEFAULT, title: `[corrector] ${d.id}: ${c.category}`,
    body: `Expediente ${d.id} (${d.origin}, ${d.severity}). Evidencia: ${d.evidence[0].url}\nDiagnóstico [${c.label}]: ${c.diagnosis}\nRevisión independiente: ${v.reviewer} aprobada (sin hallazgos).\n\n@hanzmo16-png: BORRADOR. Solo tú puedes fusionarlo. El corrector no fusiona ni despliega.` });
  await casUpdate(state, s => { const x = s.dossiers.find(y => y.id === d.id); if (x) { x.state = "NOTIFIED"; x.reason = pr.url; } });
  out("publish.json", { pr, notified: "mention @hanzmo16-png in draft PR" });
}

const cmd = process.argv[2];
const run = { detect, correct, review: reviewCmd, publish }[cmd as "detect"];
if (!run) { console.error("uso: cli.ts detect|correct|review|publish"); process.exit(2); }
run().catch(e => { console.error(`::error::corrector ${cmd}: ${e instanceof StopError ? e.code : (e as Error).message}`); process.exit(1); });
