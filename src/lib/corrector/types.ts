/**
 * ATOMIVID AUTONOMOUS CORRECTOR 2.0 — tipos compartidos.
 * Todo texto que viene de logs, comentarios, artefactos o proveedores es DATO NO CONFIABLE:
 * se guarda saneado en `evidence` y nunca participa en decisiones de permiso.
 */
export type Origin = "github-actions" | "vercel-runtime" | "vercel-build" | "mystery-shopper" | "customer-job";
export type Severity = "P0" | "P1" | "P2" | "P3";
export type Tier = "GREEN" | "YELLOW" | "RED";
export type DossierState = "DETECTED" | "CLASSIFIED" | "CLAIMED" | "DIAGNOSED" | "FIXED" | "TESTED" | "REVIEWED" | "PR_DRAFT" | "NOTIFIED" | "MERGED_BY_OWNER" | "REVALIDATED" | "BLOCKED" | "STOPPED" | "EXPIRED";
export type Sha = string;
export const SHA_RE = /^[a-f0-9]{40}$/;

/** Hechos estructurados que el detector extrae del origen (no texto libre). */
export type Signal = {
  origin: Origin;
  /** Identificador estable del origen: workflow/job/test, ruta/función o check de Mystery Shopper. */
  source: string;
  /** Firma normalizada del error (tipo de error + mensaje sin números, hashes ni rutas temporales). */
  signature: string;
  sha: Sha;
  severity: Severity;
  /** URL verificable del run, log o ciclo (nunca contiene secretos). */
  evidenceUrl: string;
  /** Extracto saneado, solo para lectura humana / diagnóstico. */
  excerpt: string;
  /** Pistas de archivos citados por el log (no confiables: la política decide la allowlist). */
  fileHints: string[];
  /** Comando de prueba que reproduce el fallo, si el origen lo conoce (se valida contra la política). */
  reproTest?: string;
  aqlDefectId?: string;
  observedAt: string;
};

export type Dossier = {
  id: string;
  fingerprint: string;
  origin: Origin;
  source: string;
  signature: string;
  severity: Severity;
  affectedSha: Sha;
  evidence: { url: string; excerpt: string; untrusted: true }[];
  candidateFiles: string[];
  requiredTests: string[];
  limits: { maxFiles: number; maxLines: number; maxMinutes: number } | null;
  category: string | null;
  tier: Tier | null;
  expiresAt: string;
  state: DossierState;
  owner: "atomivid-corrector" | "owner" | "codex" | "claude" | null;
  aqlDefectId: string | null;
  occurrences: number;
  firstSeen: string;
  lastSeen: string;
  reason: string | null;
};

export class StopError extends Error {
  constructor(readonly code: string, detail = "") { super(detail ? `${code}: ${detail}` : code); this.name = "StopError"; }
}
