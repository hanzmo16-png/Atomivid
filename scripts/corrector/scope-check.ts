/**
 * corrector-scope — verificador de alcance del corrector autónomo (propuesta #364, orden t988u).
 * NO ACTIVO: este parche no instala workflows ni activa identidades o automatizaciones.
 * Falla cerrado. La aprobación y este verificador se leen SIEMPRE desde la rama base.
 */
import { execFileSync } from "node:child_process";

export const DEFAULT_BRANCH = "claude/atomivid-mvp-setup-0079jv";
export const NATIVE_BRANCH = "codex/aql-approved-policy-fix";
export const GLOBAL_ALLOW = ["src/lib/mystery-shopper/quality-loop/policy.ts", "src/lib/mystery-shopper/quality-loop/policy.test.ts"] as const;
export const DENY = [/^\.github\//, /^supabase\/migrations\//, /(^|\/)auth\//, /(^|\/)billing\//, /(^|\/)\.env/, /^package(-lock)?\.json$/, /^vercel\.json$/, /^scripts\/corrector\//, /^docs\/final-integration\/corrector-approvals\//];
export const MAX_LINES = 300;
export interface Approval { defectId: string; approver: string; startSha: string; files: string[]; maxLines?: number; expiresAt: string; tests: string[] }
export interface ScopeInput { headRef: string; defectId: string; mergeBase: string; approval: Approval | null; changed: { path: string; added: number | null; deleted: number | null }[]; now: number }
export type ScopeResult = { ok: true; summary: string } | { ok: false; reason: string };

export function checkScope(i: ScopeInput): ScopeResult {
  const no = (reason: string): ScopeResult => ({ ok: false, reason });
  if (i.headRef !== NATIVE_BRANCH) return no("BRANCH_NOT_CORRECTOR");
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/.test(i.defectId)) return no("INVALID_DEFECT_ID");
  const a = i.approval; if (!a) return no("NO_APPROVAL_ON_BASE");
  if (a.defectId !== i.defectId) return no("APPROVAL_DEFECT_MISMATCH");
  if (a.approver !== "hanzmo16-png") return no("APPROVER_NOT_OWNER");
  if (!/^[a-f0-9]{40}$/.test(a.startSha ?? "")) return no("APPROVAL_START_SHA_INVALID");
  if (!(Date.parse(a.expiresAt) > i.now)) return no("APPROVAL_EXPIRED");
  if (!Array.isArray(a.tests) || !a.tests.length) return no("APPROVAL_WITHOUT_TESTS");
  if (i.mergeBase !== a.startSha) return no("MERGE_BASE_NOT_APPROVED_START");
  if (!i.changed.length) return no("EMPTY_DIFF");
  if (!Array.isArray(a.files) || !a.files.length) return no("APPROVAL_FILES_INVALID");
  if (a.maxLines !== undefined && (!Number.isSafeInteger(a.maxLines) || a.maxLines <= 0)) return no("APPROVAL_MAX_LINES_INVALID");
  const allowed = new Set(a.files.filter(f => (GLOBAL_ALLOW as readonly string[]).includes(f)));
  let lines = 0;
  for (const c of i.changed) {
    if (DENY.some(r => r.test(c.path))) return no(`DENIED_PATH:${c.path}`);
    if (!allowed.has(c.path)) return no(`OUT_OF_APPROVED_SCOPE:${c.path}`);
    if (c.added === null || c.deleted === null) return no(`BINARY:${c.path}`);
    lines += c.added + c.deleted;
  }
  if (allowed.size !== a.files.length) return no("APPROVAL_FILES_INVALID");
  const max = Math.min(MAX_LINES, a.maxLines ?? MAX_LINES);
  if (lines > max) return no(`DIFF_TOO_LARGE:${lines}>${max}`);
  return { ok: true, summary: `defect=${a.defectId} files=${i.changed.length} lines=${lines}/${max}` };
}

/** Lee git real. Uso (desde la base): HEAD_SHA, BASE_SHA, BASE_REF, HEAD_REF, DEFECT_ID. La referencia origin debe ser del checkout confiable. */
export function gatherFromGit(env: Record<string, string | undefined>, cwd = process.cwd()): ScopeInput {
  const git = (...a: string[]) => execFileSync("git", a, { cwd, encoding: "utf8" }).trim();
  const { HEAD_SHA, BASE_SHA, BASE_REF, HEAD_REF, DEFECT_ID } = env;
  if (!HEAD_SHA || !BASE_SHA || !HEAD_REF) throw new Error("MISSING_ENV");
  if (!/^[a-f0-9]{40}$/.test(HEAD_SHA) || !/^[a-f0-9]{40}$/.test(BASE_SHA)) throw new Error("INVALID_COMMIT_SHA");
  if (BASE_REF !== DEFAULT_BRANCH) throw new Error("BASE_NOT_DEFAULT_BRANCH");
  if (BASE_SHA !== git("rev-parse", `refs/remotes/origin/${DEFAULT_BRANCH}^{commit}`)) throw new Error("BASE_NOT_TRUSTED_DEFAULT_TIP");
  if (HEAD_REF !== NATIVE_BRANCH) throw new Error("BRANCH_NOT_CORRECTOR");
  if (!DEFECT_ID || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/.test(DEFECT_ID)) throw new Error("INVALID_DEFECT_ID");
  let approval: Approval | null = null;
  {
    const path = `docs/final-integration/corrector-approvals/${DEFECT_ID}.json`;
    // Only an immutable base object can authorize; never consult the checkout.
    try { approval = JSON.parse(git("show", `${BASE_SHA}:${path}`)) as Approval; }
    catch { throw new Error("NO_VALID_APPROVAL_ON_BASE"); }
  }
  const mergeBase = git("merge-base", BASE_SHA, HEAD_SHA);
  // File allowlists must not admit symlinks, submodules, executables or deletions.
  const raw = git("diff", "--raw", "--no-ext-diff", "--no-textconv", "--no-renames", `${mergeBase}..${HEAD_SHA}`);
  for (const row of raw.split("\n").filter(Boolean)) {
    if (row.split(" ")[1] !== "100644") throw new Error("CHANGED_FILE_MODE_NOT_ALLOWED");
  }
  const changed = git("diff", "--numstat", "--no-ext-diff", "--no-textconv", "--no-renames", `${mergeBase}..${HEAD_SHA}`).split("\n").filter(Boolean).map(l => {
    const [x, y, ...p] = l.split("\t"); return { path: p.join("\t"), added: x === "-" ? null : Number(x), deleted: y === "-" ? null : Number(y) };
  });
  return { headRef: HEAD_REF, defectId: DEFECT_ID, mergeBase, approval, changed, now: Date.now() };
}

if (process.argv[1]?.endsWith("scope-check.ts")) {
  const r = checkScope(gatherFromGit(process.env));
  if (r.ok) console.log(`corrector-scope OK ${r.summary}`); else { console.error(`::error::corrector-scope: ${r.reason}`); process.exit(1); }
}
