import assert from "node:assert/strict";
import test from "node:test";
import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { checkScope, gatherFromGit, type Approval, type ScopeInput } from "./scope-check";

const START = "c".repeat(40), NOW = Date.parse("2026-11-28T20:00:00Z");
const P = "src/lib/mystery-shopper/quality-loop/policy.ts";
const approval = (o: Partial<Approval> = {}): Approval => ({ defectId: "D-1", approver: "hanzmo16-png", startSha: START, files: [P], expiresAt: "2026-11-29T00:00:00Z", tests: ["policy.test.ts"], ...o });
const input = (o: Partial<ScopeInput> = {}): ScopeInput => ({ headRef: "corrector/D-1", mergeBase: START, approval: approval(), changed: [{ path: P, added: 10, deleted: 2 }], now: NOW, ...o });
const reason = (o: Partial<ScopeInput>) => { const r = checkScope(input(o)); return r.ok ? "OK" : r.reason; };

test("dentro de límites → OK", () => assert.equal(checkScope(input()).ok, true));
test("límites: rama, aprobación, dueño, SHA, vencimiento, pruebas", () => {
  assert.equal(reason({ headRef: "main" }), "BRANCH_NOT_CORRECTOR");
  assert.equal(reason({ approval: null }), "NO_APPROVAL_ON_BASE");
  assert.equal(reason({ approval: approval({ defectId: "D-2" }) }), "APPROVAL_DEFECT_MISMATCH");
  assert.equal(reason({ approval: approval({ approver: "otro" }) }), "APPROVER_NOT_OWNER");
  assert.equal(reason({ approval: approval({ startSha: "x" }) }), "APPROVAL_START_SHA_INVALID");
  assert.equal(reason({ approval: approval({ expiresAt: "2026-11-28T19:59:59Z" }) }), "APPROVAL_EXPIRED");
  assert.equal(reason({ approval: approval({ tests: [] }) }), "APPROVAL_WITHOUT_TESTS");
  assert.equal(reason({ mergeBase: "d".repeat(40) }), "MERGE_BASE_NOT_APPROVED_START");
  assert.equal(reason({ changed: [] }), "EMPTY_DIFF");
});
test("límites de rutas: prohibidas, fuera de allowlist global aunque estén aprobadas, binarios", () => {
  for (const p of [".github/workflows/x.yml", "supabase/migrations/1.sql", "src/app/auth/actions.ts", "src/lib/billing/webhook.ts", ".env.local", "package.json", "vercel.json", "scripts/corrector/scope-check.ts", "docs/final-integration/corrector-approvals/D-1.json"])
    assert.match(reason({ approval: approval({ files: [p] }), changed: [{ path: p, added: 1, deleted: 0 }] }), /^DENIED_PATH/, p);
  assert.match(reason({ approval: approval({ files: ["src/lib/other.ts"] }), changed: [{ path: "src/lib/other.ts", added: 1, deleted: 0 }] }), /^OUT_OF_APPROVED_SCOPE/);
  assert.match(reason({ changed: [{ path: P, added: null, deleted: null }] }), /^BINARY/);
});
test("límite de tamaño: 300 líneas o el menor aprobado", () => {
  assert.equal(reason({ changed: [{ path: P, added: 300, deleted: 0 }] }), "OK");
  assert.equal(reason({ changed: [{ path: P, added: 300, deleted: 1 }] }), "DIFF_TOO_LARGE:301>300");
  assert.equal(reason({ approval: approval({ maxLines: 50 }), changed: [{ path: P, added: 51, deleted: 0 }] }), "DIFF_TOO_LARGE:51>50");
  assert.equal(reason({ approval: approval({ maxLines: 9999 }), changed: [{ path: P, added: 301, deleted: 0 }] }), "DIFF_TOO_LARGE:301>300");
});
test("git real: aprobación leída de la base; diff con merge-base; reversión limpia restaura la base", () => {
  const d = mkdtempSync(join(tmpdir(), "corrector-")); const g = (...a: string[]) => execFileSync("git", a, { cwd: d, encoding: "utf8" }).trim();
  g("init", "-q", "-b", "base"); g("config", "user.email", "t@t"); g("config", "user.name", "t");
  mkdirSync(join(d, "src/lib/mystery-shopper/quality-loop"), { recursive: true }); writeFileSync(join(d, P), "export const a = 1;\n"); g("add", "."); g("commit", "-qm", "base");
  const start = g("rev-parse", "HEAD");
  mkdirSync(join(d, "docs/final-integration/corrector-approvals"), { recursive: true });
  writeFileSync(join(d, "docs/final-integration/corrector-approvals/D-1.json"), JSON.stringify(approval({ startSha: start, expiresAt: "2999-01-01T00:00:00Z" })));
  g("add", "docs"); g("commit", "-qm", "owner approval");
  const base = g("rev-parse", "HEAD");
  g("checkout", "-q", "-b", "corrector/D-1", start); writeFileSync(join(d, P), "export const a = 2;\n"); g("commit", "-qam", "fix");
  const head = g("rev-parse", "HEAD");
  const r = checkScope(gatherFromGit({ HEAD_SHA: head, BASE_SHA: base, HEAD_REF: "corrector/D-1" }, d));
  assert.deepEqual(r, { ok: true, summary: "defect=D-1 files=1 lines=2/2".replace("2/2", "2/300") });
  g("revert", "--no-edit", head); assert.equal(g("diff", start, "HEAD", "--", P), "", "rollback: git revert deja el archivo idéntico a la base");
});

test("untracked approval cannot authorize and SHA options are rejected", () => {
  const d = mkdtempSync(join(tmpdir(), "corrector-negative-"));
  const g = (...a: string[]) => execFileSync("git", a, { cwd: d, encoding: "utf8" }).trim();
  g("init", "-q"); g("config", "user.email", "t@t"); g("config", "user.name", "t");
  writeFileSync(join(d, "file"), "base"); g("add", "."); g("commit", "-qm", "base");
  const base = g("rev-parse", "HEAD");
  mkdirSync(join(d, "docs/final-integration/corrector-approvals"), { recursive: true });
  writeFileSync(join(d, "docs/final-integration/corrector-approvals/D-1.json"), JSON.stringify(approval({startSha: base})));
  assert.throws(() => gatherFromGit({HEAD_SHA: base, BASE_SHA: base, HEAD_REF: "corrector/D-1"}, d), /NO_VALID_APPROVAL_ON_BASE/);
  assert.throws(() => gatherFromGit({HEAD_SHA: "--help", BASE_SHA: base, HEAD_REF: "corrector/D-1"}, d), /INVALID_COMMIT_SHA/);
});

test("worktree replacement cannot override committed approval", () => {
  const d = mkdtempSync(join(tmpdir(), "corrector-origin-"));
  const g = (...a: string[]) => execFileSync("git", a, { cwd: d, encoding: "utf8" }).trim();
  g("init", "-q"); g("config", "user.email", "t@t"); g("config", "user.name", "t");
  writeFileSync(join(d, "file"), "base"); g("add", "."); g("commit", "-qm", "start");
  const start = g("rev-parse", "HEAD");
  const dir = join(d, "docs/final-integration/corrector-approvals"); mkdirSync(dir, {recursive: true});
  writeFileSync(join(dir, "D-1.json"), JSON.stringify(approval({startSha: start, approver: "not-owner"})));
  g("add", "."); g("commit", "-qm", "approval"); const base = g("rev-parse", "HEAD");
  writeFileSync(join(dir, "D-1.json"), JSON.stringify(approval({startSha: start})));
  assert.equal(gatherFromGit({HEAD_SHA: start, BASE_SHA: base, HEAD_REF: "corrector/D-1"}, d).approval?.approver, "not-owner");
});
