/**
 * Pruebas del VIGILANTE DE FALLAS DE CLIENTES y su entrada al Corrector 2.0 (source=customer-job).
 * Sin red, sin Supabase real, sin modelo. USD 0.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, mkdtempSync, writeFileSync as wf, rmSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { spawnSync } from "node:child_process";
import {
  cancunTime, parseScanFile, cleanStage, correctorEligible, dedupeKey, existingKeys, failureRef, FAILURE_REF_RE, issueBody, issueTitle,
  overflowBody, parseRow, parseRows, planAlerts, sinceIso, stageKey, type Failure,
} from "./watch";
import { alert, rpcUrl, scan, githubClient, CORRECTOR_WORKFLOW, DEFAULT_BRANCH } from "./cli";
import { fromCustomerJob, upsertDossier, stableFingerprint, CUSTOMER_FAILURE_REF_RE } from "../corrector/detect";
import { classify, parsePolicy, applyDecision, floorTier } from "../corrector/policy";
import { buildRepairRequest, DEFAULT_CAPS } from "../corrector/openai";
import { parseBudget } from "../corrector/cost-guard";

const SHA = "a".repeat(40);
const JOB = "26919d06-39f4-4383-ad44-c262ccd8e41b";
const row = (extra: Record<string, unknown> = {}) => ({
  job_table: "documentary_script_jobs", job_id: JOB, stage: "Continuando el guion: plan narrativo", failure_kind: "technical",
  error_code: "2914b6eb", attempt: 1, created_at: "2026-12-08T23:55:00Z", failed_at: "2026-12-09T00:28:04.236Z", ...extra,
});
const F = parseRow(row()) as Failure;

test("filas: solo tablas vigiladas, ids UUID y campos saneados (sin contenido del cliente)", () => {
  assert.equal(F.table, "documentary_script_jobs");
  assert.equal(parseRow(row({ job_table: "subscriptions" })), null);
  assert.equal(parseRow(row({ job_table: "auth.users" })), null);
  assert.equal(parseRow(row({ job_id: "1; drop table x" })), null);
  assert.equal(parseRow(row({ failed_at: "nope" })), null);
  assert.equal(parseRow(null), null);
  assert.equal(parseRow(row({ error_code: "<script>" }))!.errorCode, null);
  assert.equal(parseRow(row({ failure_kind: "DROP TABLE" }))!.failureKind, null);
  assert.equal(parseRow(row({ attempt: -3 }))!.attempt, 0);
  const s = cleanStage("Etapa <b>x</b> https://evil.example/a?b=c cliente@correo.com\n@alguien " + "y".repeat(200));
  assert.ok(!/https?:|@|<|>/.test(s), s);
  assert.ok(s.length <= 80);
  assert.equal(cleanStage(null), "sin etapa registrada");
  assert.throws(() => parseRows({}), /WATCH_ROWS_NOT_ARRAY/);
  assert.equal(parseRows([row(), row({ job_table: "x" })]).length, 1);
});

test("dedupe: la misma falla avisa UNA vez; un reintento con el MISMO error no abre otro aviso (#436/#437); otro error sí", () => {
  const k = dedupeKey(F);
  assert.match(k, /^[a-f0-9]{24}$/);
  assert.equal(dedupeKey({ ...F }), k);
  assert.equal(dedupeKey({ ...F, attempt: 2 }), k, "mismo trabajo y mismo error: un solo aviso aunque cambie el intento");
  assert.notEqual(dedupeKey({ ...F, errorCode: "eea21ab5" }), k);
  const body = issueBody(F, "disabled", "https://github.com/x/y/actions/runs/1");
  const seen = existingKeys([body, null, "sin marcador"]);
  assert.deepEqual([...seen], [k]);
  assert.equal(planAlerts([F], seen).toOpen.length, 0);
  const p = planAlerts([F, { ...F }, { ...F, attempt: 2 }, { ...F, attempt: 3, errorCode: "eea21ab5" }], new Set());
  assert.equal(p.toOpen.length, 2, "duplicados e intentos del mismo error cuentan una vez; un error distinto es otro aviso");
  const many = Array.from({ length: 13 }, (_, i) => ({ ...F, jobId: JOB.replace(/^.{2}/, String(10 + i)), failedAt: new Date(Date.parse(F.failedAt) + i * 1000).toISOString() }));
  const q = planAlerts(many, new Set(), 10);
  assert.equal(q.toOpen.length, 10); assert.equal(q.overflow.length, 3);
  assert.equal(existingKeys([overflowBody(q.overflow, "u")]).size, 3, "el resumen marca todas las claves");
});

test("aviso en español: tabla, etapa, código y hora de Cancún; sin id completo ni contenido", () => {
  const t = cancunTime("2026-12-09T00:28:04.236Z");
  assert.match(t, /8/); assert.match(t, /dic/i); assert.match(t, /7:28/); assert.match(t, /hora de Cancún/);
  const body = issueBody(F, "dispatched", "https://github.com/x/y/actions/runs/1");
  for (const s of ["Guion de documental", "Continuando el guion: plan narrativo", "2914b6eb", "hora de Cancún", "26919d06", "@hanzmo16-png", "Corrector 2.0"]) assert.ok(body.includes(s), s);
  assert.ok(!body.includes(JOB), "no publica el id completo");
  assert.equal((body.match(/@\w/g) ?? []).length, 1, "solo menciona a Hans");
  assert.match(issueTitle(F), /^Falla de cliente: Guion de documental \(Long Form\) · Continuando el guion: plan narrativo · 2914b6eb$/);
  assert.equal(sinceIso(Date.parse("2026-12-09T03:00:00Z"), 72), "2026-12-06T03:00:00.000Z");
  assert.equal(sinceIso(0, -5), new Date(-72 * 3_600_000).toISOString(), "ventana inválida → 72 h");
});

test("referencia al corrector: estable, sin ids, y aceptada por el gate y por el detector", () => {
  assert.equal(stageKey("Continuando el guion: plan narrativo"), "continuando-el-guion-plan-narrativo");
  assert.equal(stageKey("Planificando imágenes: bloque 7 de 10"), "planificando-imagenes-bloque-n-de-n");
  const ref = failureRef(F);
  assert.equal(ref, "documentary_script_jobs:continuando-el-guion-plan-narrativo:technical:2914b6eb");
  assert.ok(!ref.includes(JOB.slice(0, 8)));
  const wf = readFileSync(".github/workflows/corrector-v2.yml", "utf8");
  const gateRe = /\[\[ "\$fref" =~ (\S+) &&/.exec(wf)?.[1];
  assert.equal(gateRe, FAILURE_REF_RE.source.replace(/^\^/, "^"), "el gate usa la misma forma que el vigilante");
  assert.equal(CUSTOMER_FAILURE_REF_RE.source.replace(/[()]/g, ""), FAILURE_REF_RE.source);
  assert.ok(correctorEligible(F));
  assert.ok(!correctorEligible({ ...F, failureKind: "editorial" }), "lo editorial no es un bug");
  assert.ok(!correctorEligible({ ...F, errorCode: null }));
  assert.ok(!correctorEligible({ ...F, table: "video_requests" }));
});

test("scan: solo HTTPS a <ref>.supabase.co y SOLO la función de lectura; un error no filtra el cuerpo", async () => {
  assert.equal(rpcUrl("https://msyxczcdjhbednmfzxqq.supabase.co/"), "https://msyxczcdjhbednmfzxqq.supabase.co/rest/v1/rpc/watcher_customer_failures");
  assert.throws(() => rpcUrl("http://msyxczcdjhbednmfzxqq.supabase.co"), /WATCH_SUPABASE_URL_INVALID/);
  assert.throws(() => rpcUrl("https://evil.example.com"), /WATCH_SUPABASE_URL_INVALID/);
  const calls: { url: string; body: string }[] = [];
  const fetcher = (async (url: string, init: RequestInit) => { calls.push({ url, body: String(init.body) }); return new Response(JSON.stringify([row(), row({ job_table: "subscriptions" })]), { status: 200 }); }) as unknown as typeof fetch;
  const out = await scan({ supabaseUrl: "https://msyxczcdjhbednmfzxqq.supabase.co", key: "k", nowMs: Date.parse("2026-12-09T03:00:00Z"), fetcher });
  assert.equal(out.length, 1);
  assert.equal(calls.length, 1); assert.match(calls[0].url, /\/rest\/v1\/rpc\/watcher_customer_failures$/);
  assert.deepEqual(JSON.parse(calls[0].body), { p_since: "2026-12-06T03:00:00.000Z", p_limit: 100, p_exclude_users: [] });
  const bad = (async () => new Response("secreto del cliente", { status: 500 })) as unknown as typeof fetch;
  await assert.rejects(scan({ supabaseUrl: "https://msyxczcdjhbednmfzxqq.supabase.co", key: "k", nowMs: 0, fetcher: bad }), (e: Error) => e.message === "WATCH_RPC_HTTP_500");
});

/** GitHub falso en memoria: issues, etiqueta y dispatches. */
function fakeGitHub(opts: { listStatus?: number; dispatchStatus?: number } = {}) {
  const issues: { number: number; title: string; body: string; labels: string[]; assignees: string[] }[] = [];
  const dispatches: { ref: string; inputs: Record<string, string> }[] = []; const comments: string[] = []; let label = false;
  const fetcher = (async (url: string, init: RequestInit = {}) => {
    const path = url.replace("https://api.github.com/repos/hanzmo16-png/Atomivid", ""); const method = init.method ?? "GET";
    const body = init.body ? JSON.parse(String(init.body)) : null;
    if (method === "GET" && path.startsWith("/issues?")) return opts.listStatus ? new Response("{}", { status: opts.listStatus }) : new Response(JSON.stringify(issues.map(i => ({ body: i.body }))), { status: 200 });
    if (method === "GET" && path.startsWith("/labels/")) return new Response("{}", { status: label ? 200 : 404 });
    if (method === "POST" && path === "/labels") { label = true; return new Response("{}", { status: 201 }); }
    if (method === "POST" && path === "/issues") { const n = issues.length + 1; issues.push({ number: n, ...body }); return new Response(JSON.stringify({ number: n }), { status: 201 }); }
    if (method === "POST" && path === `/actions/workflows/${CORRECTOR_WORKFLOW}/dispatches`) { if (opts.dispatchStatus) return new Response("{}", { status: opts.dispatchStatus }); dispatches.push(body); return new Response(null, { status: 204 }); }
    if (method === "POST" && /^\/issues\/\d+\/comments$/.test(path)) { comments.push(body.body); return new Response("{}", { status: 201 }); }
    throw new Error(`ruta inesperada ${method} ${path}`);
  }) as unknown as typeof fetch;
  return { gh: githubClient("hanzmo16-png/Atomivid", "t", fetcher), issues, dispatches, comments, label: () => label };
}
const NOW = Date.parse("2026-12-09T03:00:00Z"); const RUN = "https://github.com/hanzmo16-png/Atomivid/actions/runs/9";

test("alert: abre UN issue falla-cliente asignado a Hans y envía UNA falla al corrector; la siguiente revisión no repite", async () => {
  const g = fakeGitHub();
  const r1 = await alert({ gh: g.gh, failures: [F], nowMs: NOW, runUrl: RUN, correctorEnabled: true });
  assert.equal(r1.opened.length, 1); assert.equal(r1.opened[0].note, "dispatched"); assert.equal(r1.dispatched, 1);
  assert.ok(g.label());
  assert.deepEqual(g.issues[0].labels, ["falla-cliente"]); assert.deepEqual(g.issues[0].assignees, ["hanzmo16-png"]);
  assert.deepEqual(g.dispatches[0], { ref: DEFAULT_BRANCH, inputs: { source: "customer-job", failure_ref: "documentary_script_jobs:continuando-el-guion-plan-narrativo:technical:2914b6eb", issue_number: "1" } });
  const r2 = await alert({ gh: g.gh, failures: [F], nowMs: NOW + 600_000, runUrl: RUN, correctorEnabled: true });
  assert.equal(r2.opened.length, 0); assert.equal(r2.skipped, 1); assert.equal(g.issues.length, 1); assert.equal(g.dispatches.length, 1);
});

test("alert: corrector apagado → solo aviso; máximo 1 envío por revisión; lo no elegible solo avisa", async () => {
  const g = fakeGitHub();
  const r = await alert({ gh: g.gh, failures: [F], nowMs: NOW, runUrl: RUN, correctorEnabled: false });
  assert.equal(r.opened[0].note, "disabled"); assert.equal(g.dispatches.length, 0);
  const g2 = fakeGitHub();
  const second = { ...F, jobId: JOB.replace(/^26/, "99"), errorCode: "eea21ab5" };
  const video = parseRow(row({ job_table: "video_requests", failure_kind: "visual", error_code: "h1a2b3c4", job_id: JOB.replace(/^26/, "77") }))!;
  const r2 = await alert({ gh: g2.gh, failures: [F, second, video], nowMs: NOW, runUrl: RUN, correctorEnabled: true });
  assert.deepEqual(r2.opened.map(o => o.note).sort(), ["dispatched", "limit", "not-eligible"]);
  assert.equal(g2.dispatches.length, 1);
});

test("alert: si no puede leer los avisos previos, no abre nada (mejor no avisar doble); un dispatch fallido queda comentado", async () => {
  const g = fakeGitHub({ listStatus: 502 });
  await assert.rejects(alert({ gh: g.gh, failures: [F], nowMs: NOW, runUrl: RUN, correctorEnabled: true }), /WATCH_GITHUB_502:list/);
  assert.equal(g.issues.length, 0);
  const g2 = fakeGitHub({ dispatchStatus: 403 });
  const r = await alert({ gh: g2.gh, failures: [F], nowMs: NOW, runUrl: RUN, correctorEnabled: true });
  assert.equal(r.opened[0].note, "error"); assert.equal(r.dispatched, 0); assert.match(g2.comments[0], /HTTP 403/);
  const g3 = fakeGitHub();
  const none = await alert({ gh: g3.gh, failures: [], nowMs: NOW, runUrl: RUN, correctorEnabled: true });
  assert.equal(none.opened.length, 0); assert.equal(g3.label(), false);
});

test("corrector: customer-job de guion → GREEN documentary-script-failure; otras tablas → solo diagnóstico (YELLOW)", () => {
  const policyText = readFileSync("docs/final-integration/corrector-v2/policy.proposed.json", "utf8");
  assert.equal(readFileSync(".github/corrector/policy.json", "utf8"), policyText, "política activa = propuesta");
  const lp = parsePolicy(policyText, SHA);
  assert.equal(lp.policy.categories[0].id, "onboarding-pure-regression");
  const sig = fromCustomerJob({ repo: "hanzmo16-png/Atomivid", failureRef: failureRef(F), issueNumber: 7, baseSha: SHA, at: "2026-12-09T03:00:00Z" })!;
  assert.equal(sig.origin, "customer-job"); assert.equal(sig.sha, SHA); assert.equal(sig.evidenceUrl, "https://github.com/hanzmo16-png/Atomivid/issues/7");
  const { dossier } = upsertDossier([], sig);
  const dec = classify(dossier, lp);
  assert.equal(dec.tier, "GREEN"); assert.equal(dec.tier === "GREEN" && dec.category.id, "documentary-script-failure");
  applyDecision(dossier, dec);
  assert.deepEqual(dossier.candidateFiles, ["src/lib/video/long-form/narrative-fragments.ts"]);
  // Mismo bug con otro código/intento → mismo expediente (no gasta otro intento).
  const again = fromCustomerJob({ repo: "hanzmo16-png/Atomivid", failureRef: failureRef({ ...F, errorCode: "eea21ab5" }), issueNumber: 8, baseSha: SHA, at: "2026-12-09T03:10:00Z" })!;
  assert.equal(stableFingerprint(again), stableFingerprint(sig));
  const vid = fromCustomerJob({ repo: "hanzmo16-png/Atomivid", failureRef: "video_requests:n:visual:h1a2b3c4", issueNumber: 9, baseSha: SHA, at: "2026-12-09T03:00:00Z" })!;
  assert.equal(classify(upsertDossier([], vid).dossier, lp).tier, "YELLOW");
  assert.equal(fromCustomerJob({ repo: "r/r", failureRef: "documentary_script_jobs:x:technical:2914b6eb;rm -rf", issueNumber: 1, baseSha: SHA, at: "2026-12-09T03:00:00Z" }), null);
  assert.equal(fromCustomerJob({ repo: "r/r", failureRef: failureRef(F), issueNumber: 0, baseSha: SHA, at: "2026-12-09T03:00:00Z" }), null);
});

test("corrector: la petición al modelo de esta categoría cabe en el tope POR LLAMADA del presupuesto (límite aplicado, no supuesto)", () => {
  const lp = parsePolicy(readFileSync(".github/corrector/policy.json", "utf8"), SHA);
  const budget = parseBudget(readFileSync(".github/corrector/budget.json", "utf8"));
  assert.equal(budget.perRepairUsd, 0.5); assert.equal(budget.dailyUsd, 2); assert.equal(budget.monthlyUsd, 20);
  const cat = lp.policy.categories.find(c => c.id === "documentary-script-failure")!;
  const sig = fromCustomerJob({ repo: "hanzmo16-png/Atomivid", failureRef: failureRef(F), issueNumber: 7, baseSha: SHA, at: "2026-12-09T03:00:00Z" })!;
  const { dossier } = upsertDossier([], sig); applyDecision(dossier, classify(dossier, lp));
  // Misma selección de archivos que cli.ts filesForPrompt: allowlist ∩ expediente + hasta 2 archivos de prueba.
  const tests = [...new Set(cat.tests.flatMap(t => t.split(" ").filter(x => /^[\w./-]+\.test\.tsx?$/.test(x))))].slice(0, 2);
  const files = [...cat.allow, ...tests].map(p => ({ path: p, content: readFileSync(p, "utf8") + "\n" }));
  const req = buildRepairRequest({ dossier, files, model: "gpt-6.2-sol", serviceTier: "default", maxOutputTokens: 16000 });
  const cap = Math.min(budget.callCaps?.maxInputTokens ?? DEFAULT_CAPS.maxInputTokens, DEFAULT_CAPS.maxInputTokens);
  assert.ok(req.inputUpperBoundTokens <= cap, `entrada ${req.inputUpperBoundTokens} > tope ${cap}`);
});

test("workflow del vigilante: apagado por variable, secretos solo en scan, sin secretos en alert, acciones fijadas, nunca une", () => {
  const yaml = createRequire(import.meta.url)("js-yaml") as { load(s: string): unknown };
  const text = readFileSync(".github/workflows/customer-failure-watcher.yml", "utf8");
  type Job = { if?: string; permissions?: Record<string, string>; steps: { uses?: string; env?: Record<string, string> }[] };
  const wf = yaml.load(text) as { permissions: unknown; on: Record<string, unknown>; jobs: Record<string, Job> };
  assert.deepEqual(wf.permissions, {});
  assert.ok(!("pull_request_target" in wf.on) && !("pull_request" in wf.on));
  assert.match(wf.jobs.scan.if!, /vars\.CUSTOMER_WATCHER_ENABLED == 'true'/);
  assert.deepEqual(wf.jobs.scan.permissions, {});
  const secretsIn = (j: string) => [...JSON.stringify(wf.jobs[j]).matchAll(/secrets\.([A-Z0-9_]+)/g)].map(m => m[1]).sort().join(",");
  assert.equal(secretsIn("scan"), "SUPABASE_SERVICE_ROLE_KEY,SUPABASE_URL");
  assert.equal(secretsIn("alert"), "");
  assert.deepEqual(wf.jobs.alert.permissions, { issues: "write", actions: "write" });
  for (const j of Object.values(wf.jobs)) for (const s of j.steps) if (s.uses) assert.match(s.uses, /@[0-9a-f]{40}$/, s.uses);
  assert.ok(!/\bmerge\b|--admin|gh pr merge/i.test(text.replace(/^#.*$/gm, "")));
  const cli = readFileSync("src/lib/customer-watcher/cli.ts", "utf8");
  for (const f of ["src/lib/customer-watcher/watch.ts", "src/lib/customer-watcher/cli.ts", ".github/workflows/customer-failure-watcher.yml", "supabase/migrations/20261209042448_customer_failure_watcher.sql"]) assert.equal(floorTier(f)?.tier, "RED", `el corrector no puede tocar ${f}`);
  assert.ok(!/\/merges?\b|\/pulls\/\d|"merge"/.test(cli), "el vigilante nunca une PRs");
});

test("regresión run 48292754470: lo que escribe scan (camelCase) lo lee alert sin perder fallas", () => {
  const fromDb = parseRows([row()]);            // lo que devuelve la función de la base (snake_case)
  const artifact = JSON.parse(JSON.stringify(fromDb)); // failures.json tal como lo escribe scan
  assert.equal(parseRows(artifact).length, 0, "el lector antiguo descartaba la falla (bug)");
  assert.deepEqual(parseScanFile(artifact), fromDb);
  assert.deepEqual(parseScanFile([row()]), fromDb, "también acepta la forma de la base");
  assert.deepEqual(parseScanFile([]), []);
  assert.throws(() => parseScanFile({}), /WATCH_SCAN_FILE_NOT_ARRAY/);
  assert.throws(() => parseScanFile([...artifact, { table: "subscriptions" }]), /WATCH_SCAN_FILE_INVALID:1/, "una entrada inválida falla en rojo, no se ignora");
});

test("regresión run 48292754470: el CLI alert completo abre el issue con el artefacto real de scan", () => {
  const dir = mkdtempSync(join(tmpdir(), "cw-"));
  try {
    // Ruta absoluta: el proceso hijo corre en un directorio temporal y no encontraría el paquete «tsx».
    const nodeLoader = process.env.TS_TEST_LOADER ? ["--import", process.env.TS_TEST_LOADER] : ["--import", pathToFileURL(resolve("node_modules/tsx/dist/loader.mjs")).href];
    wf(join(dir, "failures.json"), JSON.stringify(parseRows([row()])));
    // Servidor GitHub falso vía NODE_OPTIONS? No: se ejecuta el CLI con un fetch sustituido por un preload mínimo.
    const preload = join(dir, "fake-gh.mjs");
    const log = join(dir, "calls.jsonl");
    wf(preload, `import { appendFileSync } from "node:fs";
const issues = [];
globalThis.fetch = async (url, init = {}) => {
  const u = String(url); const m = init.method ?? "GET"; const body = init.body ? JSON.parse(String(init.body)) : null;
  appendFileSync(${JSON.stringify(log)}, JSON.stringify({ u: u.replace("https://api.github.com/repos/hanzmo16-png/Atomivid", ""), m }) + "\\n");
  if (m === "GET" && u.includes("/issues?")) return new Response("[]", { status: 200 });
  if (m === "GET" && u.includes("/labels/")) return new Response("{}", { status: 200 });
  if (m === "POST" && u.endsWith("/issues")) { issues.push(body); return new Response(JSON.stringify({ number: issues.length }), { status: 201 }); }
  return new Response("{}", { status: 500 });
};`);
    const r = spawnSync(process.execPath, ["--experimental-transform-types", "--import", preload, ...nodeLoader, join(process.cwd(), "src/lib/customer-watcher/cli.ts"), "alert"], {
      cwd: dir, encoding: "utf8",
      env: { ...process.env, CUSTOMER_WATCHER_ENABLED: "true", CUSTOMER_WATCHER_CORRECTOR: "", GITHUB_REPOSITORY: "hanzmo16-png/Atomivid", GITHUB_TOKEN: "fake", GITHUB_RUN_ID: "1", GITHUB_STEP_SUMMARY: "" },
    });
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /archivo de scan con 1 entradas → 1 fallas válidas/);
    assert.match(r.stdout, /alert: 1 avisos nuevos/);
    assert.match(readFileSync(log, "utf8"), /"u":"\/issues","m":"POST"/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
