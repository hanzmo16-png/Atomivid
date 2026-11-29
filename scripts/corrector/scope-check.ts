/**
 * corrector-scope — verificador de alcance del corrector autónomo (propuesta #364, orden t988u).
 * NO ACTIVO: este parche no instala workflows ni activa identidades o automatizaciones.
 * Falla cerrado. La aprobación y este verificador se leen SIEMPRE desde la rama base.
 */
import { execFileSync } from "node:child_process";

export const GLOBAL_ALLOW = ["src/lib/mystery-shopper/quality-loop/policy.ts", "src/lib/mystery-shopper/quality-loop/policy.test.ts"] as const;
export const DENY = [/^\.github\//, /^supabase\/migrations\//, /(^|\/)auth\//, /(^|\/)billing\//, /(^|\/)\.env/, /^package(-lock)?\.json$/, /^vercel\.json$/, /^scripts\/corrector\//, /^docs\/final-integration\/corrector-approvals\//];
export const MAX_LINES = 300;
export interface Approval { defectId: string; approver: string; startSha: string; files: string[]; maxLines?: number; expiresAt: string; tests: string[] }
export interface ScopeInput { headRef: string; mergeBase: string; approval: Approval | null; changed: { path: string; added: number | null; deleted: number | null }[]; now: number }
export type ScopeResult = { ok: true; summary: string } | { ok: false; reason: string };

export function checkScope(i: ScopeInput): ScopeResult {
  const no = (reason: string): ScopeResult => ({ ok: false, reason });
  const m = /^corrector\/([A-Za-z0-9._-]{1,80})$/.exec(i.headRef); if (!m) return no("BRANCH_NOT_CORRECTOR");
  const a = i.approval; if (!a) return no("NO_APPROVAL_ON_BASE");
  if (a.defectId !== m[1]) return no("APPROVAL_DEFECT_MISMATCH");
  if (a.approver !== "hanzmo16-png") return no("APPROVER_NOT_OWNER");
  if (!/^[a-f0-9]{40}$/.test(a.startSha ?? "")) return no("APPROVAL_START_SHA_INVALID");
  if (!(Date.parse(a.expiresAt) > i.now)) return no("APPROVAL_EXPIRED");
  if (!Array.isArray(a.tests) || !a.tests.length) return no("APPROVAL_WITHOUT_TESTS");
  if (i.mergeBase !== a.startSha) return no("MERGE_BASE_NOT_APPROVED_START");
  if (!i.changed.length) return no("EMPTY_DIFF");
  const allowed = new Set((a.files ?? []).filter(f => (GLOBAL_ALLOW as readonly string[]).includes(f)));
  let lines = 0;
  for (const c of i.changed) {
    if (DENY.some(r => r.test(c.path))) return no(`DENIED_PATH:${c.path}`);
    if (!allowed.has(c.path)) return no(`OUT_OF_APPROVED_SCOPE:${c.path}`);
    if (c.added === null || c.deleted === null) return no(`BINARY:${c.path}`);
    lines += c.added + c.deleted;
  }
  const max = Math.min(MAX_LINES, Number.isInteger(a.maxLines) && a.maxLines! > 0 ? a.maxLines! : MAX_LINES);
  if (lines > max) return no(`DIFF_TOO_LARGE:${lines}>${max}`);
  return { ok: true, summary: `defect=${a.defectId} files=${i.changed.length} lines=${lines}/${max}` };
}

/** Lee git real. Uso (desde la base): HEAD_SHA, BASE_SHA, HEAD_REF en el entorno. */
export function gatherFromGit(env: Record<string, string | undefined>, cwd = process.cwd()): ScopeInput {
  const git = (...a: string[]) => execFileSync("git", a, { cwd, encoding: "utf8" }).trim();
  const { HEAD_SHA, BASE_SHA, HEAD_REF } = env;
  if (!HEAD_SHA || !BASE_SHA || !HEAD_REF) throw new Error("MISSING_ENV");
  if (!/^[a-f0-9]{40}$/.test(HEAD_SHA) || !/^[a-f0-9]{40}$/.test(BASE_SHA)) throw new Error("INVALID_COMMIT_SHA");
  const m = /^corrector\/([A-Za-z0-9._-]{1,80})$/.exec(HEAD_REF);
  let approval: Approval | null = null;
  if (m) {
    const path = `docs/final-integration/corrector-approvals/${m[1]}.json`;
    // Only an immutable base object can authorize; never consult the checkout.
    try { approval = JSON.parse(git("show", `${BASE_SHA}:${path}`)) as Approval; }
    catch { throw new Error("NO_VALID_APPROVAL_ON_BASE"); }
  }
  const mergeBase = git("merge-base", BASE_SHA, HEAD_SHA);
  const changed = git("diff", "--numstat", "--no-renames", `${mergeBase}..${HEAD_SHA}`).split("\n").filter(Boolean).map(l => {
    const [x, y, ...p] = l.split("\t"); return { path: p.join("\t"), added: x === "-" ? null : Number(x), deleted: y === "-" ? null : Number(y) };
  });
  return { headRef: HEAD_REF, mergeBase, approval, changed, now: Date.now() };
}

if (process.argv[1]?.endsWith("scope-check.ts")) {
  const r = checkScope(gatherFromGit(process.env));
  if (r.ok) console.log(`corrector-scope OK ${r.summary}`); else { console.error(`::error::corrector-scope: ${r.reason}`); process.exit(1); }
}
