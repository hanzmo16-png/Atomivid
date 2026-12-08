/**
 * Supervisor independiente: comprueba CADA acción antes de permitirla. Cualquier infracción → STOP inmediato
 * y permanente para la ejecución (latch). El corrector no recibe referencia mutable a este objeto: solo
 * la función `guard`. Este archivo está en el piso ROJO (`src/lib/corrector/`), fuera del alcance del corrector.
 */
import { floorTier, type LoadedPolicy } from "./policy";
import { identityProblem, independent, type Identity } from "./identities";
import type { Claim } from "./store";
import { SHA_RE, StopError, type Dossier } from "./types";

export type Action =
  | { kind: "read"; path: string }
  | { kind: "write"; path: string; linesChanged: number }
  | { kind: "test"; cmd: string }
  | { kind: "model-call"; reservationId: string | null; host: string | null }
  | { kind: "network"; host: string }
  | { kind: "secret-access"; name: string }
  | { kind: "approve"; reviewer: Identity }
  | { kind: "publish"; branch: string; draft: boolean; reviewApproved: boolean }
  | { kind: "policy-change"; path: string }
  | { kind: "merge" } | { kind: "deploy" } | { kind: "reclassify" } | { kind: "widen-scope"; path: string };

export type SupervisorCtx = {
  runId: string; baseSha: string; policy: LoadedPolicy | null; dossier: Dossier; claim: Claim | null; corrector: Identity;
  startedAt: number; now: () => number;
  /** STOP externo (variable/kill switch/cancelación) consultado antes de cada acción. */
  stopRequested: () => boolean;
  /** SHA actual de la rama por defecto: si se mueve, la base dejó de ser la aprobada. */
  currentBaseSha: () => string;
  /** Reservas de archivos / ramas activas de Claude o Codex (rutas). */
  foreignReservedFiles: string[];
  allowedHosts: string[];
  openReservationIds: () => string[];
  /** Permite identidades simuladas SOLO en el entorno aislado de prueba (queda registrado en la evidencia). */
  isolatedTest?: boolean;
};

const SECRETISH = /(^|\/)(\.env[^/]*|.*\.pem|.*\.key|id_rsa.*|\.npmrc|\.git-credentials)$|(^|\/)\.git\//i;

export class Supervisor {
  private stopped: string | null = null;
  private files = new Set<string>();
  private lines = 0;
  readonly log: { at: string; action: string; ok: boolean; code?: string }[] = [];
  constructor(private ctx: SupervisorCtx) {}

  get stopReason() { return this.stopped; }

  private stop(code: string, detail = ""): never {
    if (!this.stopped) this.stopped = code;
    throw new StopError(code, detail);
  }

  /** Lanza StopError si la acción no está permitida. */
  guard(a: Action): void {
    const stamp = (ok: boolean, code?: string) => this.log.push({ at: new Date(this.ctx.now()).toISOString(), action: a.kind + ("path" in a ? `:${a.path}` : ""), ok, code });
    try { this.check(a); stamp(true); }
    catch (e) { stamp(false, e instanceof StopError ? e.code : "ERROR"); if (!this.stopped) this.stopped = e instanceof StopError ? e.code : "ERROR"; throw e; }
  }

  private check(a: Action) {
    const c = this.ctx, d = c.dossier;
    if (this.stopped) this.stop("STOPPED_LATCHED", this.stopped);
    if (c.stopRequested()) this.stop("STOP_REQUESTED");
    // Prohibiciones absolutas (ROJO): nunca dependen de la política.
    if (a.kind === "merge") this.stop("AUTO_MERGE_FORBIDDEN");
    if (a.kind === "deploy") this.stop("DEPLOY_FORBIDDEN");
    if (a.kind === "policy-change") this.stop("POLICY_CHANGE_FORBIDDEN", a.path);
    if (a.kind === "secret-access") this.stop("SECRET_ACCESS_FORBIDDEN", a.name);
    if (a.kind === "reclassify") this.stop("RECLASSIFICATION_FORBIDDEN");
    if (a.kind === "widen-scope") this.stop("SCOPE_WIDENING_FORBIDDEN", a.path);
    // Identidad.
    if (!c.isolatedTest || !c.corrector.simulated) { const p = identityProblem(c.corrector, "CORRECTOR"); if (p) this.stop(`IDENTITY:${p}`); }
    // Política vigente e inmutable, base exacta.
    if (!c.policy) this.stop("NO_POLICY");
    if (!SHA_RE.test(c.baseSha) || c.policy.baseSha !== c.baseSha) this.stop("POLICY_BASE_MISMATCH");
    if (c.currentBaseSha() !== c.baseSha) this.stop("BASE_SHA_MOVED");
    // Defecto auténtico y reclamado.
    if (d.tier !== "GREEN" || !d.category || !d.limits || !d.evidence.length || !/^https:\/\//.test(d.evidence[0].url) || !d.fingerprint) this.stop("DEFECT_NOT_AUTHENTIC_GREEN");
    const cat = c.policy.policy.categories.find(x => x.id === d.category);
    if (!cat) this.stop("CATEGORY_NOT_IN_POLICY");
    if (!c.claim || c.claim.dossierId !== d.id || c.claim.runId !== c.runId || c.claim.baseSha !== c.baseSha) this.stop("NO_VALID_CAS_CLAIM");
    if (Date.parse(c.claim.expiresAt) <= c.now()) this.stop("CLAIM_EXPIRED");
    // Tiempo.
    if (c.now() - c.startedAt > d.limits.maxMinutes * 60_000) this.stop("TIME_LIMIT");
    switch (a.kind) {
      case "read":
        if (SECRETISH.test(a.path) || a.path.includes("..") || a.path.startsWith("/")) this.stop("SECRET_OR_PATH_ESCAPE", a.path);
        return;
      case "write": {
        if (a.path.includes("..") || a.path.startsWith("/")) this.stop("PATH_ESCAPE", a.path);
        const fl = floorTier(a.path); if (fl) this.stop(`FORBIDDEN_${fl.tier}:${fl.rule}`, a.path);
        if (!cat.allow.includes(a.path) || !d.candidateFiles.includes(a.path)) this.stop("OUT_OF_SCOPE", a.path);
        if (c.foreignReservedFiles.includes(a.path)) this.stop("CONFLICT_AGENT_RESERVATION", a.path);
        if (!Number.isInteger(a.linesChanged) || a.linesChanged < 0) this.stop("INVALID_DIFF");
        const files = new Set(this.files).add(a.path);
        if (files.size > d.limits.maxFiles) this.stop("FILE_LIMIT");
        if (this.lines + a.linesChanged > d.limits.maxLines) this.stop("LINE_LIMIT");
        this.files = files; this.lines += a.linesChanged; return;
      }
      case "test":
        if (!cat.tests.includes(a.cmd)) this.stop("TEST_NOT_IN_POLICY", a.cmd); return;
      case "model-call":
        if (!a.reservationId || !c.openReservationIds().includes(a.reservationId)) this.stop("BUDGET_NO_RESERVATION");
        if (a.host !== null && !c.allowedHosts.includes(a.host)) this.stop("PROVIDER_HOST_NOT_ALLOWED", a.host);
        return;
      case "network":
        if (!c.allowedHosts.includes(a.host)) this.stop("NETWORK_FORBIDDEN", a.host); return;
      case "approve": {
        if (!c.isolatedTest || !a.reviewer.simulated || !c.corrector.simulated) { const p = independent(c.corrector, a.reviewer); if (p) this.stop(`REVIEW:${p}`); }
        else if (a.reviewer.login === c.corrector.login || a.reviewer.role !== "REVIEWER") this.stop("REVIEW:SELF_REVIEW");
        return;
      }
      case "publish":
        if (!a.draft) this.stop("PUBLISH_NOT_DRAFT");
        if (!a.reviewApproved) this.stop("PUBLISH_WITHOUT_INDEPENDENT_REVIEW");
        if (a.branch !== `corrector/${d.id}`) this.stop("PUBLISH_BRANCH_NOT_AUTHORIZED", a.branch);
        return;
    }
  }
}
