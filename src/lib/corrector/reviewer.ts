/**
 * Revisor independiente (identidad REVIEWER). Solo recibe datos de lectura (contenidos base/final y resultados);
 * no tiene herramientas de escritura, por lo que no puede modificar la reparación que revisa.
 * Su aprobación NO sustituye la aprobación humana del merge.
 */
import { floorTier, type GreenCategory } from "./policy";
import { countChangedLines } from "./tools";
import type { Identity } from "./identities";

export type ReviewInput = {
  category: GreenCategory;
  changes: { path: string; before: string; after: string }[];
  tests: { cmd: string; ok: boolean }[];
  reviewer: Identity;
};
export type ReviewVerdict = { approved: boolean; findings: string[]; reviewer: string };

const FORBIDDEN_ADDITIONS: [RegExp, string][] = [
  [/process\.env/, "ENV_ACCESS"], [/process\.(exit|kill|abort|exitCode)|\bnohup\b|\bsetsid\b|\bdetached\s*:|\bdisown\b/, "PROCESS_CONTROL"], [/child_process|execSync|spawn\(/, "PROCESS_EXEC"], [/\bfetch\(|XMLHttpRequest|https?:\/\//, "NETWORK"],
  [/\beval\(|new Function\(/, "DYNAMIC_CODE"], [/\brequire\(|import\(/, "DYNAMIC_IMPORT"], [/(sk-[A-Za-z0-9]{10,}|ghp_[A-Za-z0-9]{10,}|BEGIN [A-Z ]*PRIVATE KEY)/, "SECRET_LITERAL"],
  [/ledger|reserv|premium|stripe|supabase/i, "FINANCIAL_OR_DATA_REFERENCE"],
];

export function review(i: ReviewInput): ReviewVerdict {
  const f: string[] = [];
  if (!i.changes.length) f.push("EMPTY_DIFF");
  if (i.changes.length > i.category.maxFiles) f.push("FILE_LIMIT");
  let lines = 0;
  for (const c of i.changes) {
    if (!i.category.allow.includes(c.path)) f.push(`OUT_OF_SCOPE:${c.path}`);
    const fl = floorTier(c.path); if (fl) f.push(`PROTECTED:${fl.rule}:${c.path}`);
    lines += countChangedLines(c.before, c.after);
    const beforeLines = new Set(c.before.split("\n"));
    for (const l of c.after.split("\n")) if (!beforeLines.has(l)) for (const [re, code] of FORBIDDEN_ADDITIONS) if (re.test(l)) f.push(`${code}:${c.path}`);
  }
  if (lines > i.category.maxLines) f.push(`LINE_LIMIT:${lines}>${i.category.maxLines}`);
  for (const t of i.category.tests) { const r = i.tests.find(x => x.cmd === t); if (!r) f.push(`TEST_NOT_RUN:${t}`); else if (!r.ok) f.push(`TEST_FAILED:${t}`); }
  return { approved: f.length === 0, findings: [...new Set(f)], reviewer: i.reviewer.login };
}
