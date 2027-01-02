/**
 * ATOMIVID — Resource Sentinel: observaciones persistidas y verificables de saldos reales (#320 Fase 1).
 *
 * REGLAS DE SEGURIDAD:
 * - NO inventa trabajos comerciales para acreditar recursos.
 * - NO altera saldos, facturación ni créditos de clientes.
 * - NO almacena ni registra secretos, API keys ni tokens en logs.
 * - Comportamiento fail-closed: evidencia vencida, futura, incompleta o de otra cuenta -> UNKNOWN/BLOCKED.
 * - Compatible con RLS (aislamiento estricto por accountScope).
 * - Idempotente y seguro bajo escrituras concurrentes.
 */

export const SENTINEL_EVIDENCE_TTL_MS = 6 * 3600_000; // 6 horas de vigencia explícita
export const SENTINEL_PROVIDERS = ["runway", "heygen", "elevenlabs", "fal", "gemini"] as const;
export type SentinelProvider = (typeof SENTINEL_PROVIDERS)[number];

export type LiveBalanceObservationInput = {
  accountScope: string;
  provider: SentinelProvider;
  status: "VERIFIED" | "UNAVAILABLE";
  balance: number | null;
  unit: "usd" | "credits" | "characters" | "catalog_only" | "unknown";
  httpStatus: number | null;
  observedAtUtc: string;
  sourceRef: string; // p. ej. "github-actions:live-balances:53309595379"
  ttlMs?: number;
};

export type SentinelEvidenceRecord = {
  idempotencyKey: string;
  accountScope: string;
  provider: SentinelProvider;
  status: "VERIFIED" | "UNAVAILABLE";
  balance: number | null;
  unit: "usd" | "credits" | "characters" | "catalog_only" | "unknown";
  httpStatus: number | null;
  observedAtUtc: string;
  expiresAtUtc: string;
  provenance: string;
  financialCapacityVerified: boolean;
};

export type EvidenceEvaluation = {
  provider: SentinelProvider;
  state: "READY" | "BLOCKED" | "UNKNOWN";
  fresh: boolean;
  expired: boolean;
  financialCapacityVerified: boolean;
  reason: string;
  observedAtUtc: string | null;
  expiresAtUtc: string | null;
};

const SECRET_LIKE_RE = /(sk_[a-z0-9_]+|xi-api-key|bearer\s+|eyJ[A-Za-z0-9_-]{10,}|fal_[a-z0-9_-]{10,})/i;

export function sanitizeSourceRef(ref: string): string {
  const clean = ref.trim();
  if (!clean) throw new Error("SENTINEL_PROVENANCE_EMPTY");
  if (SECRET_LIKE_RE.test(clean)) throw new Error("SENTINEL_SECRET_IN_PROVENANCE_BLOCKED");
  return clean.slice(0, 180);
}

export function buildEvidenceRecord(input: LiveBalanceObservationInput, nowMs = Date.now()): SentinelEvidenceRecord {
  const scope = input.accountScope.trim();
  if (!scope) throw new Error("SENTINEL_ACCOUNT_SCOPE_REQUIRED");
  if (!SENTINEL_PROVIDERS.includes(input.provider)) throw new Error(`SENTINEL_PROVIDER_INVALID:${input.provider}`);
  const observedMs = Date.parse(input.observedAtUtc);
  if (!Number.isFinite(observedMs)) throw new Error("SENTINEL_TIMESTAMP_INVALID");
  if (observedMs > nowMs + 60_000) throw new Error("SENTINEL_FUTURE_TIMESTAMP_REJECTED");

  const ttlMs = input.ttlMs ?? SENTINEL_EVIDENCE_TTL_MS;
  if (!Number.isFinite(ttlMs) || ttlMs <= 0 || ttlMs > 24 * 3600_000) {
    throw new Error("SENTINEL_TTL_INVALID");
  }
  const provenance = sanitizeSourceRef(input.sourceRef);
  const normalizedObserved = new Date(observedMs).toISOString();
  const expiresAtUtc = new Date(observedMs + ttlMs).toISOString();
  const idempotencyKey = `${scope}:${input.provider}:${normalizedObserved}:${provenance}`;

  const financialCapacityVerified =
    input.status === "VERIFIED" &&
    input.unit !== "catalog_only" &&
    input.unit !== "unknown" &&
    typeof input.balance === "number" &&
    Number.isFinite(input.balance) &&
    input.balance > 0;

  return {
    idempotencyKey,
    accountScope: scope,
    provider: input.provider,
    status: input.status,
    balance: typeof input.balance === "number" && Number.isFinite(input.balance) ? input.balance : null,
    unit: input.unit,
    httpStatus: input.httpStatus,
    observedAtUtc: normalizedObserved,
    expiresAtUtc,
    provenance,
    financialCapacityVerified,
  };
}

/** Almacén en memoria / serializable con aislamiento por cuenta, idempotencia y protección de concurrencia. */
export class SentinelEvidenceStore {
  private readonly records = new Map<string, SentinelEvidenceRecord>();

  upsert(record: SentinelEvidenceRecord): { inserted: boolean; record: SentinelEvidenceRecord } {
    const existing = this.records.get(record.idempotencyKey);
    if (existing) {
      return { inserted: false, record: existing };
    }
    this.records.set(record.idempotencyKey, Object.freeze({ ...record }));
    return { inserted: true, record };
  }

  latestFor(accountScope: string, provider: SentinelProvider): SentinelEvidenceRecord | null {
    let best: SentinelEvidenceRecord | null = null;
    for (const r of this.records.values()) {
      if (r.accountScope !== accountScope || r.provider !== provider) continue;
      if (!best || Date.parse(r.observedAtUtc) > Date.parse(best.observedAtUtc)) {
        best = r;
      }
    }
    return best;
  }

  evaluate(accountScope: string, provider: SentinelProvider, nowMs = Date.now()): EvidenceEvaluation {
    const rec = this.latestFor(accountScope, provider);
    if (!rec) {
      return {
        provider,
        state: "UNKNOWN",
        fresh: false,
        expired: false,
        financialCapacityVerified: false,
        reason: "NO_EVIDENCE_FOR_ACCOUNT_SCOPE",
        observedAtUtc: null,
        expiresAtUtc: null,
      };
    }
    const observedMs = Date.parse(rec.observedAtUtc);
    const expiresMs = Date.parse(rec.expiresAtUtc);
    if (observedMs > nowMs + 60_000) {
      return {
        provider,
        state: "UNKNOWN",
        fresh: false,
        expired: false,
        financialCapacityVerified: false,
        reason: "EVIDENCE_TIMESTAMP_IN_FUTURE",
        observedAtUtc: rec.observedAtUtc,
        expiresAtUtc: rec.expiresAtUtc,
      };
    }
    if (nowMs >= expiresMs) {
      return {
        provider,
        state: "UNKNOWN",
        fresh: false,
        expired: true,
        financialCapacityVerified: false,
        reason: "EVIDENCE_EXPIRED",
        observedAtUtc: rec.observedAtUtc,
        expiresAtUtc: rec.expiresAtUtc,
      };
    }
    if (rec.status !== "VERIFIED") {
      return {
        provider,
        state: "BLOCKED",
        fresh: true,
        expired: false,
        financialCapacityVerified: false,
        reason: "PROVIDER_UNAVAILABLE",
        observedAtUtc: rec.observedAtUtc,
        expiresAtUtc: rec.expiresAtUtc,
      };
    }
    if (rec.unit === "catalog_only" || rec.unit === "unknown" || rec.balance === null) {
      return {
        provider,
        state: "UNKNOWN",
        fresh: true,
        expired: false,
        financialCapacityVerified: false,
        reason: "BALANCE_NOT_VERIFIABLE_CATALOG_ONLY",
        observedAtUtc: rec.observedAtUtc,
        expiresAtUtc: rec.expiresAtUtc,
      };
    }
    if (rec.balance <= 0) {
      return {
        provider,
        state: "BLOCKED",
        fresh: true,
        expired: false,
        financialCapacityVerified: false,
        reason: "INSUFFICIENT_BALANCE",
        observedAtUtc: rec.observedAtUtc,
        expiresAtUtc: rec.expiresAtUtc,
      };
    }
    return {
      provider,
      state: "READY",
      fresh: true,
      expired: false,
      financialCapacityVerified: true,
      reason: "VERIFIED_FRESH_BALANCE",
      observedAtUtc: rec.observedAtUtc,
      expiresAtUtc: rec.expiresAtUtc,
    };
  }
}

/** Convierte una lectura `live_balances` (HTTP 200) en registros validados para Resource Sentinel. */
export function ingestLiveBalancesSnapshot(
  store: SentinelEvidenceStore,
  accountScope: string,
  sourceRef: string,
  payload: {
    ts: string;
    runway?: { status?: string; usd?: number; http?: number };
    heygen?: { status?: string; remainingBalance?: number; http?: number };
    elevenlabs?: { status?: string; remainingChars?: number; http?: number };
    fal?: { status?: string; currentBalanceUsd?: number; http?: number };
    gemini?: { status?: string; modelsCount?: number; http?: number };
  },
  nowMs = Date.now(),
): SentinelEvidenceRecord[] {
  const inputs: LiveBalanceObservationInput[] = [
    {
      accountScope,
      provider: "runway",
      status: payload.runway?.status === "VERIFIED" ? "VERIFIED" : "UNAVAILABLE",
      balance: typeof payload.runway?.usd === "number" ? payload.runway.usd : null,
      unit: "usd",
      httpStatus: payload.runway?.http ?? null,
      observedAtUtc: payload.ts,
      sourceRef,
    },
    {
      accountScope,
      provider: "heygen",
      status: payload.heygen?.status === "VERIFIED" ? "VERIFIED" : "UNAVAILABLE",
      balance: typeof payload.heygen?.remainingBalance === "number" ? payload.heygen.remainingBalance : null,
      unit: "usd",
      httpStatus: payload.heygen?.http ?? null,
      observedAtUtc: payload.ts,
      sourceRef,
    },
    {
      accountScope,
      provider: "elevenlabs",
      status: payload.elevenlabs?.status === "VERIFIED" ? "VERIFIED" : "UNAVAILABLE",
      balance: typeof payload.elevenlabs?.remainingChars === "number" ? payload.elevenlabs.remainingChars : null,
      unit: "characters",
      httpStatus: payload.elevenlabs?.http ?? null,
      observedAtUtc: payload.ts,
      sourceRef,
    },
    {
      accountScope,
      provider: "fal",
      status: payload.fal?.status === "VERIFIED" ? "VERIFIED" : "UNAVAILABLE",
      balance: typeof payload.fal?.currentBalanceUsd === "number" ? payload.fal.currentBalanceUsd : null,
      unit: "usd",
      httpStatus: payload.fal?.http ?? null,
      observedAtUtc: payload.ts,
      sourceRef,
    },
    {
      accountScope,
      provider: "gemini",
      status: payload.gemini?.status === "VERIFIED" ? "VERIFIED" : "UNAVAILABLE",
      balance: null,
      unit: "catalog_only",
      httpStatus: payload.gemini?.http ?? null,
      observedAtUtc: payload.ts,
      sourceRef,
    },
  ];
  return inputs.map((i) => store.upsert(buildEvidenceRecord(i, nowMs)).record);
}
