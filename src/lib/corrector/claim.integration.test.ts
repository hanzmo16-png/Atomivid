/**
 * Integración REAL del comando `cli.ts claim` (el mismo binario que corre en Actions), contra un repo Git temporal
 * con la política y el presupuesto de #392 y una API de GitHub en memoria. Sin red, sin modelo, USD 0.
 */
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, copyFileSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { fromCiFailure } from "./detect";
import { reserve, initialLedger, parseBudget, settle } from "./cost-guard";

const ROOT = resolve(".");
const DEFAULT = "claude/atomivid-mvp-setup-0079jv";
const evidence: Record<string, unknown>[] = [];

function repo() {
  const d = mkdtempSync(join(tmpdir(), "corrector-claim-"));
  const g = (...a: string[]) => execFileSync("git", a, { cwd: d, encoding: "utf8" }).trim();
  g("init", "-q", "-b", DEFAULT);
  mkdirSync(join(d, ".github/corrector"), { recursive: true }); mkdirSync(join(d, "src/lib/onboarding"), { recursive: true });
  copyFileSync(join(ROOT, "docs/final-integration/corrector-v2/policy.proposed.json"), join(d, ".github/corrector/policy.json"));
  copyFileSync(join(ROOT, "docs/final-integration/corrector-v2/budget.proposed.json"), join(d, ".github/corrector/budget.json"));
  for (const f of ["src/lib/onboarding/steps.ts", "src/lib/onboarding/steps.test.ts"]) copyFileSync(join(ROOT, f), join(d, f));
  g("add", "-A"); g("-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "base");
  const sha = g("rev-parse", "HEAD");
  const bare = mkdtempSync(join(tmpdir(), "corrector-bare-")); execFileSync("git", ["clone", "-q", "--bare", d, bare]);
  return { d, sha, bare };
}

function runClaim(r: { d: string; sha: string; bare: string }, store: string, runId: string) {
  const sig = fromCiFailure({ repo: "hanzmo16-png/Atomivid", runId: 4242, jobName: "green", workflow: "Corrector GREEN suite", headSha: r.sha, conclusion: "failure",
    logExcerpt: "not ok 1 - onboarding steps order\n  at src/lib/onboarding/steps.ts:10", failingTest: "src/lib/onboarding/steps.test.ts", at: new Date().toISOString() });
  writeFileSync(join(r.d, "signals.json"), JSON.stringify([sig]));
  const outFile = join(r.d, `out-${runId}.txt`); writeFileSync(outFile, "");
  const p = spawnSync(process.execPath, ["--import", pathToFileURL(join(ROOT, "node_modules/tsx/dist/loader.mjs")).href, "--import", pathToFileURL(join(ROOT, "src/lib/corrector/fixtures/mock-github.mjs")).href, join(ROOT, "src/lib/corrector/cli.ts"), "claim"], {
    cwd: r.d, encoding: "utf8", env: {
      NODE_ENV: "test", PATH: process.env.PATH, HOME: process.env.HOME, NODE_PATH: join(ROOT, "node_modules"), MOCK_GH_STORE: store,
      CORRECTOR_TOKEN: "ghs_test_not_real", CORRECTOR_APP_SLUG: "atomivid-corrector", BASE_SHA: r.sha, GITHUB_RUN_ID: runId, GITHUB_OUTPUT: outFile,
      CORRECTOR_V2_ENABLED: "true", CORRECTOR_MODEL: "openai:gpt-6.2-sol", RUNNER_TEMP: r.d,
      GIT_CONFIG_COUNT: "1", GIT_CONFIG_KEY_0: `url.${r.bare}.insteadOf`, GIT_CONFIG_VALUE_0: "https://github.com/hanzmo16-png/Atomivid.git",
    } });
  const claim = existsSync(join(r.d, "claim.json")) ? JSON.parse(readFileSync(join(r.d, "claim.json"), "utf8")) : null;
  return { claim, stdout: p.stdout, stderr: p.stderr, status: p.status, output: readFileSync(outFile, "utf8") };
}
const doc = (store: string, name: string) => { const s = JSON.parse(readFileSync(store, "utf8")); const f = s.files[`corrector/${name}.json`]; return f ? JSON.parse(Buffer.from(f.content, "base64").toString("utf8")) : null; };

test("claim real (cli.ts): primer defecto GREEN → CLAIMED con reserva ≤ USD 0.50; repetir el mismo expediente → bloqueado; sin red ni OpenAI", () => {
  const r = repo(); const store = join(r.d, "gh.json");
  const a = runClaim(r, store, "1001");
  assert.equal(a.claim?.outcome, "CLAIMED", `${a.claim?.code ?? ""}\n${a.stderr}`);
  assert.equal(a.output.includes("claimed=true"), true);
  assert.ok(a.claim.reservation.maxUsd > 0 && a.claim.reservation.maxUsd <= 0.5);
  assert.equal(a.claim.dossier.category, "onboarding-pure-regression");
  const cost = doc(store, "cost"); const st = doc(store, "state");
  assert.equal(cost.reservations.length, 1); assert.equal(cost.reservations[0].state, "OPEN");
  assert.equal(st.claims.length, 1); assert.equal(st.attempts[a.claim.dossier.id], 1);
  const calls: string[] = JSON.parse(readFileSync(store, "utf8")).calls;
  assert.equal(calls.some(c => !c.includes("api.github.com")), false, "solo api.github.com (sin OpenAI)");
  const b = runClaim(r, store, "1002");
  assert.equal(b.claim?.outcome, "BLOCKED"); assert.equal(b.output.includes("claimed=false"), true);
  assert.equal(doc(store, "cost").reservations.length, 1, "no se reserva un segundo intento");
  evidence.push({ test: "claim-real", first: { outcome: a.claim.outcome, maxUsd: a.claim.reservation.maxUsd, category: a.claim.dossier.category }, second: { outcome: b.claim.outcome, code: b.claim.code }, githubCalls: calls.length });
});

test("claim real (cli.ts): tope diario agotado → BLOCKED sin consumir el intento; el expediente queda CLASSIFIED y se retoma al día siguiente", () => {
  const r = repo(); const store = join(r.d, "gh.json");
  const budget = parseBudget(readFileSync(join(ROOT, "docs/final-integration/corrector-v2/budget.proposed.json"), "utf8"));
  const l = initialLedger(); const today = new Date().toISOString();
  const spend = (inp: number, out: number, i: number) => { const x = reserve(l, budget, { mode: "metered", model: "openai:gpt-6.2-sol", maxInputTokens: inp, maxOutputTokens: out, maxReasoningTokens: 0 }, `other${i}`, `r${i}`, today); settle(l, x.id, x.maxUsd); };
  for (let i = 0; i < 5; i++) spend(30_000, 16_000, i);
  for (let i = 5; i < 100; i++) { try { spend(1_000, 2_000, i); } catch { break; } } // se llena el día hasta < USD 0.03 libres (Cancún)
  assert.ok(l.reservations.reduce((a, x) => a + (x.actualUsd ?? 0), 0) > 1.9);
  const content = Buffer.from(JSON.stringify(l)).toString("base64");
  writeFileSync(store, JSON.stringify({ files: { "corrector/cost.json": { content, sha: "c".repeat(40) } }, branch: true, calls: [] }));
  const a = runClaim(r, store, "2001");
  assert.equal(a.claim?.outcome, "BLOCKED"); assert.equal(a.claim?.code, "COST_GUARD:DAILY_LIMIT");
  const st = doc(store, "state"); const d = st.dossiers[0];
  assert.equal(d.state, "CLASSIFIED"); assert.equal(st.attempts[d.id] ?? 0, 0); assert.equal(st.claims.length, 0);
  assert.equal(doc(store, "cost").reservations.length, l.reservations.length, "no se agregó reserva");
  // «Día siguiente»: se libera el ledger (otro día) y el MISMO expediente se retoma.
  writeFileSync(store, JSON.stringify({ ...JSON.parse(readFileSync(store, "utf8")), files: { ...JSON.parse(readFileSync(store, "utf8")).files, "corrector/cost.json": { content: Buffer.from(JSON.stringify(initialLedger())).toString("base64"), sha: "d".repeat(40) } } }));
  const b = runClaim(r, store, "2002");
  assert.equal(b.claim?.outcome, "CLAIMED", `${b.claim?.code ?? ""}\n${b.stderr}`); assert.equal(b.claim.dossier.id, d.id);
  evidence.push({ test: "daily-limit-real", blocked: a.claim.code, dossierState: d.state, resumed: b.claim.outcome });
});

test("parche (revisión Codex P2): una línea de contexto vacía al final del hunk no se corrompe; con trim() sí se corrompía", async () => {
  const { patchFromWorktree } = await import("./cli");
  const d = mkdtempSync(join(tmpdir(), "corrector-patch-"));
  const g = (...a: string[]) => execFileSync("git", a, { cwd: d, encoding: "utf8" });
  g("init", "-q"); writeFileSync(join(d, "f.ts"), "uno\ndos\ntres\n\"Sigue el progreso\"\ncinco\n\n");
  g("add", "-A"); g("-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "base"); const base = g("rev-parse", "HEAD").trim();
  writeFileSync(join(d, "f.ts"), "uno\ndos\ntres\n\"Sigue tu progreso\"\ncinco\n\n");
  const good = patchFromWorktree(base, d); const bad = good.trim() + "\n";
  g("checkout", "-q", "--", "f.ts");
  const check = (p: string) => { writeFileSync(join(d, "x.patch"), p); return spawnSync("git", ["apply", "--check", "x.patch"], { cwd: d }).status; };
  assert.equal(check(good), 0, "el parche sin recortar aplica");
  assert.notEqual(check(bad), 0, "el recorte anterior corrompía el parche (regresión cubierta)");
  evidence.push({ test: "patch-trailing-context", untrimmedApplies: true, trimmedCorrupt: true });
});

after(() => { const dir = process.env.CORRECTOR_EVIDENCE_DIR; if (dir) { mkdirSync(dir, { recursive: true }); writeFileSync(join(dir, "claim-integration.json"), JSON.stringify({ generatedAt: new Date().toISOString(), usd: 0, evidence }, null, 2)); } });

test("STOP persistente del propietario (revisión Codex P2): claim real no reclama ni lo borra; prechequeo y modelo lo revisan", async () => {
  const { claimDossier, initialState } = await import("./store");
  const r = repo(); const store = join(r.d, "gh.json");
  const st = { ...initialState(), enabled: true, ownerStop: { at: new Date().toISOString(), by: "hanzmo16-png", reason: "prueba" } };
  writeFileSync(store, JSON.stringify({ files: { "corrector/state.json": { content: Buffer.from(JSON.stringify(st)).toString("base64"), sha: "a".repeat(40) } }, branch: true, calls: [] }));
  const a = runClaim(r, store, "3001");
  assert.equal(a.claim?.outcome, "BLOCKED"); assert.equal(a.claim?.code, "OWNER_STOP");
  assert.deepEqual(doc(store, "state").ownerStop, st.ownerStop, "el corrector no borra el STOP");
  assert.equal(doc(store, "cost"), null, "no se tocó el ledger");
  assert.throws(() => claimDossier({ ...st, dossiers: [] }, "x", "a", "1", r.sha, new Date().toISOString(), 60), /STOPPED/);
  const cli = readFileSync(join(ROOT, "src/lib/corrector/cli.ts"), "utf8");
  const pre = cli.slice(cli.indexOf("async function modelPrecheck"), cli.indexOf("async function modelCmd"));
  const mod = cli.slice(cli.indexOf("async function modelCmd"), cli.indexOf("callOpenAI(req"));
  assert.ok(pre.includes("PERSISTENT_STOP_ON_STATE_BRANCH") && mod.includes("PERSISTENT_STOP_ON_STATE_BRANCH"));
  evidence.push({ test: "owner-stop", claim: a.claim.code, stopPreserved: true });
});
