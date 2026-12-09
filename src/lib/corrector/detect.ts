/**
 * Detección → expediente. Orígenes: fallos de CI de GitHub Actions, errores de ejecución de Vercel,
 * fallas de clientes (vigilante, `customer-job`) y defectos de Mystery Shopper / AQL (se reutiliza su fingerprint y su cola; no se crea otro detector).
 * Los extractos de log son datos no confiables: se sanean, se truncan y NUNCA amplían permisos.
 */
import { createHash } from "node:crypto";
import { sanitize } from "../mystery-shopper/v3/detect";
import { fingerprint as aqlFingerprint, type Defect as AqlDefect } from "../mystery-shopper/quality-loop/model";
import { SHA_RE, type Dossier, type Severity, type Signal } from "./types";

const MAX_EXCERPT = 1500;
const DAY = 86_400_000;

/** Quita lo variable (números, hashes, rutas temporales, horas) para que el mismo fallo tenga la misma firma. */
export function normalizeSignature(text: string): string {
  return sanitize(text)
    .replace(/\x1b\[[0-9;]*m/g, "")
    .replace(/\b[0-9a-f]{7,64}\b/gi, "<hex>")
    .replace(/\/(?:tmp|home\/runner|var\/folders)\/[^\s:'"]+/g, "<tmp>")
    .replace(/\d{4}-\d{2}-\d{2}T[\d:.]+Z?/g, "<ts>")
    .replace(/\d+(\.\d+)?/g, "<n>")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 300);
}

export function stableFingerprint(s: Pick<Signal, "origin" | "source" | "signature" | "aqlDefectId">): string {
  if (s.origin === "mystery-shopper" && s.aqlDefectId) return `aql:${s.aqlDefectId}`; // misma identidad que la cola AQL
  return createHash("sha256").update(`${s.origin}|${s.source}|${normalizeSignature(s.signature)}`).digest("hex").slice(0, 24);
}

const REPO_PATH = /^(?:src|scripts|e2e|tests?)\/[A-Za-z0-9_./\-[\]()@]+\.(?:tsx?|mjs|cjs|jsx?)$/;
/** Archivos citados en un log: solo rutas relativas del repo con forma válida, sin `..`. */
export function extractFileHints(text: string): string[] {
  const out = new Set<string>();
  for (const m of String(text).matchAll(/((?:src|scripts|e2e|tests?)\/[A-Za-z0-9_./\-[\]()@]+\.(?:tsx?|mjs|cjs|jsx?))/g)) {
    const p = m[1].replace(/^\.\//, "");
    if (!p.includes("..") && REPO_PATH.test(p)) out.add(p);
  }
  return [...out].slice(0, 20);
}

function base(sig: Signal): Signal {
  if (!SHA_RE.test(sig.sha)) throw new Error("DETECT_INVALID_SHA");
  if (!/^https:\/\//.test(sig.evidenceUrl)) throw new Error("DETECT_EVIDENCE_NOT_VERIFIABLE");
  return { ...sig, excerpt: sanitize(sig.excerpt).slice(0, MAX_EXCERPT), source: sanitize(sig.source).slice(0, 200), signature: normalizeSignature(sig.signature) };
}

/** GitHub Actions: un job fallido de un run real (datos de la API de Actions + extracto del log). */
export function fromCiFailure(i: { repo: string; runId: number; jobName: string; workflow: string; headSha: string; conclusion: string; logExcerpt: string; failingTest?: string; at: string }): Signal | null {
  if (i.conclusion !== "failure") return null; // cancelled/skipped no son defectos
  const lines = i.logExcerpt.split("\n");
  const tap = lines.map(l => /^\s*not ok \d+ - (.+)$/.exec(l)?.[1]).find(Boolean);
  const sigLine = tap ?? lines.find(l => /error|fail|assert|expected/i.test(l)) ?? lines[0] ?? "failure";
  return base({ origin: "github-actions", source: `${i.workflow}/${i.jobName}${i.failingTest ? `/${i.failingTest}` : ""}`, signature: sigLine, sha: i.headSha, severity: "P2",
    evidenceUrl: `https://github.com/${i.repo}/actions/runs/${i.runId}`, excerpt: i.logExcerpt, fileHints: extractFileHints(i.logExcerpt), reproTest: i.failingTest, observedAt: i.at });
}

/** Vercel: error de ejecución (runtime log / excepción) asociado al SHA desplegado. */
export function fromVercelError(i: { deploymentUrl: string; deploymentSha: string; route: string; level: string; message: string; stack?: string; count: number; at: string }): Signal | null {
  if (i.level !== "error" && i.level !== "fatal") return null;
  const severity: Severity = i.level === "fatal" || i.count >= 50 ? "P1" : "P2";
  return base({ origin: "vercel-runtime", source: `route:${i.route}`, signature: i.message, sha: i.deploymentSha, severity,
    evidenceUrl: i.deploymentUrl, excerpt: `${i.message}\n${i.stack ?? ""}`, fileHints: extractFileHints(i.stack ?? ""), observedAt: i.at });
}

/** Referencia de falla de cliente: tabla:etapa:tipo:código (la arma el vigilante; sin ids ni contenido del cliente). */
export const CUSTOMER_FAILURE_REF_RE = /^([a-z_]{3,40}):([a-z-]{1,60}):([a-z_]{1,32}):([a-z0-9]{1,16})$/;

/**
 * Vigilante de clientes: un trabajo que falló en Producción (p. ej. `documentary_script_jobs` en «plan narrativo»).
 * La firma usa tabla + etapa + tipo (NO el código, que cambia en cada intento): la misma falla repetida cae en el mismo
 * expediente y no gasta otro intento. El código solo va en la evidencia, para buscar el log en Vercel.
 */
export function fromCustomerJob(i: { repo: string; failureRef: string; issueNumber: number; baseSha: string; at: string }): Signal | null {
  const m = CUSTOMER_FAILURE_REF_RE.exec(i.failureRef);
  if (!m || !Number.isInteger(i.issueNumber) || i.issueNumber < 1) return null;
  const [, table, stage, kind, code] = m;
  return base({ origin: "customer-job", source: `customer-job:${table}/${stage}`, signature: `${table}:${stage}:${kind}`, sha: i.baseSha, severity: "P1",
    evidenceUrl: `https://github.com/${i.repo}/issues/${i.issueNumber}`,
    excerpt: `Falla de un cliente en Producción. Tabla ${table}; etapa «${stage}»; tipo ${kind}; código ${code} (busca [atomivid:script-job:${code}] en los logs de Vercel). Sin contenido del cliente.`,
    fileHints: [], observedAt: i.at });
}

/** Mystery Shopper / AQL: reutiliza el defecto ya deduplicado por la cola AQL. */
export function fromAqlDefect(d: AqlDefect, evidenceUrl: string, at: string): Signal | null {
  if (d.state !== "DETECTED" || !d.sha) return null;
  return base({ origin: "mystery-shopper", source: `${d.product}/${d.checkId}`, signature: `${d.module}:${d.checkId}`, sha: d.sha, severity: d.severity,
    evidenceUrl: /^https:\/\//.test(evidenceUrl) ? evidenceUrl : `https://github.com/hanzmo16-png/Atomivid/tree/automation/quality-loop-state`,
    excerpt: d.evidence, fileHints: [], aqlDefectId: d.id, observedAt: at });
}
export { aqlFingerprint };

/** Crea o actualiza (dedupe) el expediente. La clasificación la decide después la política. */
export function upsertDossier(existing: Dossier[], sig: Signal, ttlDays = 7): { dossier: Dossier; created: boolean } {
  const fp = stableFingerprint(sig);
  const prev = existing.find(d => d.fingerprint === fp && !["REVALIDATED", "EXPIRED"].includes(d.state));
  if (prev) {
    prev.occurrences++; prev.lastSeen = sig.observedAt; prev.affectedSha = sig.sha;
    prev.evidence = [...prev.evidence, { url: sig.evidenceUrl, excerpt: sig.excerpt, untrusted: true as const }].slice(-5);
    return { dossier: prev, created: false };
  }
  const dossier: Dossier = {
    id: `COR-${sig.observedAt.slice(0, 10).replace(/-/g, "")}-${createHash("sha256").update(fp).digest("hex").slice(0, 10)}`, fingerprint: fp, origin: sig.origin, source: sig.source, signature: sig.signature,
    severity: sig.severity, affectedSha: sig.sha, evidence: [{ url: sig.evidenceUrl, excerpt: sig.excerpt, untrusted: true }],
    candidateFiles: sig.fileHints, requiredTests: sig.reproTest ? [sig.reproTest] : [], limits: null, category: null, tier: null,
    expiresAt: new Date(Date.parse(sig.observedAt) + ttlDays * DAY).toISOString(), state: "DETECTED", owner: null, aqlDefectId: sig.aqlDefectId ?? null,
    occurrences: 1, firstSeen: sig.observedAt, lastSeen: sig.observedAt, reason: null,
  };
  return { dossier, created: true };
}
