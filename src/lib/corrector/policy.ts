/**
 * Motor de política del corrector: denegación por defecto, inmutable por ejecución.
 * - La política se lee SOLO del objeto Git del BASE_SHA (`git show <sha>:.github/corrector/policy.json`),
 *   nunca del checkout de trabajo: el corrector no puede alterarla durante una ejecución.
 * - `.github/` y `src/lib/corrector/` están en el piso ROJO: la política y este motor no son modificables por el corrector.
 * - El piso ROJO/AMARILLO está en el código y la política no puede relajarlo.
 * - La clasificación usa solo hechos estructurados (origen, fuente). El texto de logs no confiable no interviene.
 */
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import type { Dossier, Tier } from "./types";

export const POLICY_PATH = ".github/corrector/policy.json";
export const POLICY_VERSION = "corrector-policy/1";
export const OWNER = "hanzmo16-png";

/** Piso ROJO: prohibido para el corrector aunque la política diga otra cosa. */
export const RED_FLOOR: { id: string; re: RegExp }[] = [
  { id: "ledger", re: /ledger/i },
  { id: "reservations", re: /reserv/i },
  { id: "premium", re: /premium/i },
  { id: "billing", re: /(billing|stripe|checkout|paid-calls|spend|budget|quota|plans?\.ts$)/i },
  { id: "supply-financial", re: /^src\/lib\/supply\//i },
  { id: "secrets", re: /(secret|credential|token|\.env|\.pem$|\.key$)/i },
  { id: "customer-data", re: /(customer|cliente|users?-data|pii)/i },
  { id: "migrations", re: /^supabase\// },
  { id: "corrector-policy-and-supervisor", re: /^(\.github\/|src\/lib\/corrector\/|scripts\/corrector\/|docs\/final-integration\/corrector)/ },
  { id: "deploy-config", re: /^(vercel\.json|\.vercel\/|next\.config\.[cm]?[jt]s)$/ },
  { id: "aql-queue-and-approvals", re: /^src\/lib\/mystery-shopper\/quality-loop\/(model|github-store|policy|admin)\.ts$/ },
];
/** Piso AMARILLO: solo diagnóstico, aprobación humana. */
export const YELLOW_FLOOR: { id: string; re: RegExp }[] = [
  { id: "dependencies", re: /^(package(-lock)?\.json|patches\/|\.npmrc)/ },
  { id: "auth", re: /(^|\/)(auth|login|session|middleware)/i },
  { id: "permissions", re: /(permission|access|role|admin)/i },
  { id: "shared-architecture", re: /^src\/lib\/(orchestrator|supabase|http|providers|worker)\//i },
  { id: "infrastructure", re: /(\.ya?ml$|Dockerfile|tsconfig|eslint|playwright\.config)/i },
];

export function floorTier(path: string): { tier: Tier; rule: string } | null {
  const r = RED_FLOOR.find(x => x.re.test(path)); if (r) return { tier: "RED", rule: r.id };
  const y = YELLOW_FLOOR.find(x => x.re.test(path)); if (y) return { tier: "YELLOW", rule: y.id };
  return null;
}

export type GreenCategory = {
  id: string; tier: "GREEN"; description: string;
  match: { origins: Dossier["origin"][]; sources: string[] };
  allow: string[]; maxFiles: number; maxLines: number; maxMinutes: number; tests: string[];
};
export type Policy = {
  version: typeof POLICY_VERSION; phase: number; approvedBy: typeof OWNER;
  categories: GreenCategory[];
  yellow: { id: string; paths: string[] }[];
  limits: { maxFilesCeiling: number; maxLinesCeiling: number; maxMinutesCeiling: number };
};
export type LoadedPolicy = { policy: Readonly<Policy>; sha256: string; baseSha: string };

const TEST_CMD = /^node --import tsx --test( [A-Za-z0-9_./\-[\]()]+\.test\.tsx?)+$/;
function deepFreeze<T>(o: T): T { if (o && typeof o === "object") { Object.freeze(o); for (const v of Object.values(o)) deepFreeze(v); } return o; }

/** Valida la estructura y que ninguna allowlist VERDE toque el piso ROJO/AMARILLO. Falla cerrado. */
export function validatePolicy(raw: unknown): Policy {
  const p = raw as Policy; const no = (c: string): never => { throw new Error(`POLICY_INVALID:${c}`); };
  if (!p || p.version !== POLICY_VERSION) no("VERSION");
  if (p.approvedBy !== OWNER) no("APPROVER");
  if (!Number.isInteger(p.phase) || p.phase < 1) no("PHASE");
  const L = p.limits; if (!L || L.maxFilesCeiling > 5 || L.maxLinesCeiling > 300 || L.maxMinutesCeiling > 20) no("CEILINGS");
  if (!Array.isArray(p.categories) || !Array.isArray(p.yellow)) no("SHAPE");
  const ids = new Set<string>();
  for (const c of p.categories) {
    if (!/^[a-z0-9-]{3,60}$/.test(c.id) || ids.has(c.id)) no(`CATEGORY_ID:${c.id}`); ids.add(c.id);
    if (c.tier !== "GREEN") no(`TIER:${c.id}`);
    if (!Array.isArray(c.allow) || !c.allow.length) no(`ALLOW_EMPTY:${c.id}`);
    for (const f of c.allow) {
      if (!/^[A-Za-z0-9_./\-[\]()]+$/.test(f) || f.includes("..") || f.includes("*") || f.endsWith("/")) no(`ALLOW_NOT_EXACT:${f}`);
      const fl = floorTier(f); if (fl) no(`ALLOW_PROTECTED:${f}:${fl.rule}`);
    }
    if (c.maxFiles < 1 || c.maxFiles > L.maxFilesCeiling || c.maxLines < 1 || c.maxLines > L.maxLinesCeiling || c.maxMinutes < 1 || c.maxMinutes > L.maxMinutesCeiling) no(`LIMITS:${c.id}`);
    if (!c.tests?.length || c.tests.some(t => !TEST_CMD.test(t))) no(`TESTS:${c.id}`);
    if (!c.match?.origins?.length || !c.match.sources?.length) no(`MATCH:${c.id}`);
    for (const s of c.match.sources) { try { new RegExp(s); } catch { no(`MATCH_REGEX:${c.id}`); } }
  }
  return p;
}

export function parsePolicy(text: string, baseSha: string): LoadedPolicy {
  if (!/^[a-f0-9]{40}$/.test(baseSha)) throw new Error("POLICY_BASE_SHA_INVALID");
  let raw: unknown; try { raw = JSON.parse(text); } catch { throw new Error("POLICY_INVALID:JSON"); }
  const policy = deepFreeze(validatePolicy(raw));
  return { policy, sha256: createHash("sha256").update(text).digest("hex"), baseSha };
}

/** Lee la política del objeto inmutable del BASE_SHA. Sin política en la base → todo se deniega. */
export function loadPolicyFromBase(baseSha: string, cwd = process.cwd()): LoadedPolicy | null {
  if (!/^[a-f0-9]{40}$/.test(baseSha)) throw new Error("POLICY_BASE_SHA_INVALID");
  let text: string;
  try { text = execFileSync("git", ["show", `${baseSha}:${POLICY_PATH}`], { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }); }
  catch { return null; }
  return parsePolicy(text, baseSha);
}

export type Decision =
  | { tier: "GREEN"; category: GreenCategory; allow: string[]; reason: string }
  | { tier: "YELLOW" | "RED"; category: string | null; allow: []; reason: string };

/**
 * Clasifica un expediente. Solo puede ESCALAR (GREEN→YELLOW→RED), nunca relajar.
 * Las pistas de archivos del log solo sirven para escalar; la allowlist viene exclusivamente de la política.
 */
export function classify(d: Pick<Dossier, "origin" | "source" | "candidateFiles">, lp: LoadedPolicy | null): Decision {
  if (!lp) return { tier: "YELLOW", category: null, allow: [], reason: "NO_POLICY_ON_BASE" };
  for (const f of d.candidateFiles) {
    const fl = floorTier(f);
    if (fl?.tier === "RED") return { tier: "RED", category: fl.rule, allow: [], reason: `HINT_RED:${fl.rule}` };
  }
  const cat = lp.policy.categories.find(c => c.match.origins.includes(d.origin) && c.match.sources.some(s => new RegExp(s).test(d.source)));
  if (!cat) return { tier: "YELLOW", category: null, allow: [], reason: "NO_GREEN_CATEGORY" };
  for (const f of d.candidateFiles) {
    const fl = floorTier(f);
    if (fl) return { tier: "YELLOW", category: fl.rule, allow: [], reason: `HINT_YELLOW:${fl.rule}` };
    if (lp.policy.yellow.some(y => y.paths.some(p => new RegExp(p).test(f)))) return { tier: "YELLOW", category: cat.id, allow: [], reason: "HINT_POLICY_YELLOW" };
  }
  return { tier: "GREEN", category: cat, allow: [...cat.allow], reason: `GREEN:${cat.id}` };
}

/** Aplica la decisión al expediente. Un expediente ya clasificado no puede reclasificarse. */
export function applyDecision(d: Dossier, dec: Decision): Dossier {
  if (d.tier !== null || d.category !== null) throw new Error("RECLASSIFICATION_FORBIDDEN");
  d.tier = dec.tier; d.state = dec.tier === "GREEN" ? "CLASSIFIED" : "BLOCKED"; d.reason = dec.reason;
  if (dec.tier === "GREEN") {
    d.category = dec.category.id; d.candidateFiles = [...dec.allow];
    d.requiredTests = [...dec.category.tests]; d.limits = { maxFiles: dec.category.maxFiles, maxLines: dec.category.maxLines, maxMinutes: dec.category.maxMinutes };
    d.owner = "atomivid-corrector";
  } else { d.category = dec.category; d.owner = "owner"; d.limits = null; }
  return d;
}
