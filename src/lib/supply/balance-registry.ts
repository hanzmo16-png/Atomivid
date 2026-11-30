/**
 * Registro de saldos por proveedor con ORIGEN explícito (OpenAI, Anthropic, ElevenLabs, HeyGen).
 *
 * Reglas (Hans, 30-nov-2026):
 *  - `manual_observation` y `estimated` NUNCA se muestran ni se cuentan como saldo confirmado.
 *  - Solo un saldo `api_confirmed`, vigente y positivo es CONFIRMADO.
 *  - Los créditos de suscripción no cuentan hasta que se confirman (`api_confirmed`).
 *  - Vencido o solo estimado ⇒ BLOQUEADO con un motivo explícito; nunca PASS ni SKIP.
 *
 * Funciones puras: no leen credenciales, no escriben datos y no inventan montos.
 * La integración con el Resource Sentinel se hace por `registrySentinelSnapshots`:
 * una entrada confirmada entra como evidencia `provider_api` y sigue sujeta a TODOS los
 * controles existentes (frescura de 5 min, ledger, guardas de admisión, nivel operativo).
 */
import type { SentinelSnapshot } from "./sentinel";

export const BALANCE_REGISTRY_PROVIDERS = ["openai", "anthropic", "elevenlabs", "heygen"] as const;
export type BalanceRegistryProvider = (typeof BALANCE_REGISTRY_PROVIDERS)[number];
export const BALANCE_ORIGINS = ["manual_observation", "api_confirmed", "estimated"] as const;
export type BalanceOrigin = (typeof BALANCE_ORIGINS)[number];
export const BALANCE_CURRENCIES = ["USD", "CREDITS", "CHARACTERS"] as const;
export type BalanceCurrency = (typeof BALANCE_CURRENCIES)[number];
export type CreditKind = "prepaid" | "subscription";

export interface BalanceRegistryEntry {
  provider: BalanceRegistryProvider;
  amount: number;
  currency: BalanceCurrency;
  origin: BalanceOrigin;
  /** ISO-8601: cuándo se observó el saldo. */
  observedAt: string;
  /** Quién lo registró (persona o proceso). Obligatorio. */
  recordedBy: string;
  /** ISO-8601: a partir de este instante la entrada no vale para nada. */
  expiresAt: string;
  /** Prepago (por defecto) o crédito de suscripción, que solo cuenta si es api_confirmed. */
  creditKind?: CreditKind;
  /** Solo api_confirmed: salud informada por la misma lectura de la API. */
  providerHealth?: "OK" | "DEGRADED" | "DOWN" | null;
  /** Solo api_confirmed (obligatorio ahí): referencia a la lectura de la API. */
  evidenceRef?: string | null;
}

/** Vocabulario cerrado: sin montos ni nombres de proveedor. */
export type RegistryReason =
  | "CONFIRMED"
  | "REGISTRY_MISSING"
  | "REGISTRY_MANUAL_OBSERVATION_ONLY"
  | "REGISTRY_ESTIMATE_ONLY"
  | "REGISTRY_EXPIRED"
  | "REGISTRY_SUBSCRIPTION_UNCONFIRMED"
  | "REGISTRY_CONFIRMED_NOT_POSITIVE";

export interface ProviderBalanceEvaluation {
  provider: BalanceRegistryProvider;
  status: "CONFIRMED" | "BLOCKED";
  reason: RegistryReason;
  /** Único monto que puede tratarse como saldo: api_confirmed y vigente. */
  confirmed: { amount: number; currency: BalanceCurrency; observedAt: string; expiresAt: string } | null;
  /** Referencia NO confirmada, separada; jamás debe sumarse ni mostrarse como saldo. */
  unconfirmedReference: { amount: number; currency: BalanceCurrency; origin: Exclude<BalanceOrigin, "api_confirmed">; observedAt: string; expiresAt: string } | null;
}

const PROVIDERS = new Set<string>(BALANCE_REGISTRY_PROVIDERS);
const ORIGINS = new Set<string>(BALANCE_ORIGINS);
const CURRENCIES = new Set<string>(BALANCE_CURRENCIES);
const instant = (v: unknown) => (typeof v === "string" && v.trim() !== "" ? Date.parse(v) : NaN);

/** Devuelve null si la entrada es válida; si no, el motivo. Nada se corrige en silencio. */
export function validateRegistryEntry(e: BalanceRegistryEntry): string | null {
  if (!e || typeof e !== "object") return "INVALID_ENTRY";
  if (!PROVIDERS.has(e.provider)) return "INVALID_PROVIDER";
  if (typeof e.amount !== "number" || !Number.isFinite(e.amount) || e.amount < 0 || e.amount > 1e9) return "INVALID_AMOUNT";
  if (!CURRENCIES.has(e.currency)) return "INVALID_CURRENCY";
  if (!ORIGINS.has(e.origin)) return "INVALID_ORIGIN";
  if (typeof e.recordedBy !== "string" || e.recordedBy.trim() === "" || e.recordedBy.length > 120) return "INVALID_RECORDED_BY";
  const observed = instant(e.observedAt), expires = instant(e.expiresAt);
  if (!Number.isFinite(observed) || !Number.isFinite(expires) || expires <= observed) return "INVALID_DATES";
  if (e.creditKind !== undefined && e.creditKind !== "prepaid" && e.creditKind !== "subscription") return "INVALID_CREDIT_KIND";
  if (e.origin !== "api_confirmed" && e.providerHealth != null) return "HEALTH_ONLY_FOR_API_CONFIRMED";
  if (e.providerHealth != null && !["OK", "DEGRADED", "DOWN"].includes(e.providerHealth)) return "INVALID_HEALTH";
  if (e.origin === "api_confirmed" && (typeof e.evidenceRef !== "string" || e.evidenceRef.trim() === "" || e.evidenceRef.length > 300)) return "API_CONFIRMED_WITHOUT_EVIDENCE";
  return null;
}

/** Entradas válidas, observadas hasta `nowMs` (una observación futura no es evidencia). */
function usableRows(entries: readonly BalanceRegistryEntry[], provider: BalanceRegistryProvider, nowMs: number) {
  return entries
    .filter((e) => e?.provider === provider && validateRegistryEntry(e) === null && instant(e.observedAt) <= nowMs)
    .sort((a, b) => instant(b.observedAt) - instant(a.observedAt));
}
const live = (e: BalanceRegistryEntry, nowMs: number) => nowMs < instant(e.expiresAt);

export function evaluateProviderBalance(entries: readonly BalanceRegistryEntry[], provider: BalanceRegistryProvider, nowMs: number): ProviderBalanceEvaluation {
  if (!Number.isFinite(nowMs)) throw new Error("INVALID_REGISTRY_CLOCK");
  const rows = usableRows(entries, provider, nowMs);
  const confirmed = rows.find((e) => e.origin === "api_confirmed" && live(e, nowMs));
  const reference = rows.find((e) => e.origin !== "api_confirmed" && live(e, nowMs) && (e.creditKind ?? "prepaid") === "prepaid");
  const unconfirmedReference = reference
    ? { amount: reference.amount, currency: reference.currency, origin: reference.origin as Exclude<BalanceOrigin, "api_confirmed">, observedAt: reference.observedAt, expiresAt: reference.expiresAt }
    : null;
  const blocked = (reason: RegistryReason): ProviderBalanceEvaluation => ({ provider, status: "BLOCKED", reason, confirmed: null, unconfirmedReference });

  if (confirmed) {
    if (!(confirmed.amount > 0)) return blocked("REGISTRY_CONFIRMED_NOT_POSITIVE");
    return { provider, status: "CONFIRMED", reason: "CONFIRMED", unconfirmedReference,
      confirmed: { amount: confirmed.amount, currency: confirmed.currency, observedAt: confirmed.observedAt, expiresAt: confirmed.expiresAt } };
  }
  // Una confirmación caducada es la evidencia más fuerte que existe: se informa como vencida.
  if (rows.some((e) => e.origin === "api_confirmed")) return blocked("REGISTRY_EXPIRED");
  if (reference) return blocked(reference.origin === "manual_observation" ? "REGISTRY_MANUAL_OBSERVATION_ONLY" : "REGISTRY_ESTIMATE_ONLY");
  if (rows.some((e) => live(e, nowMs) && e.creditKind === "subscription")) return blocked("REGISTRY_SUBSCRIPTION_UNCONFIRMED");
  if (rows.length) return blocked("REGISTRY_EXPIRED");
  return blocked("REGISTRY_MISSING");
}

/** Resumen sin montos ni nombres, para el DTO de readiness. */
export type RegistrySummary = { state: "READ"; reasons: Partial<Record<BalanceRegistryProvider, RegistryReason>> } | { state: "UNAVAILABLE" };
export function registrySummary(entries: readonly BalanceRegistryEntry[], nowMs: number): RegistrySummary {
  return { state: "READ", reasons: Object.fromEntries(BALANCE_REGISTRY_PROVIDERS.map((p) => [p, evaluateProviderBalance(entries, p, nowMs).reason])) };
}

const UNIT: Record<BalanceCurrency, SentinelSnapshot["unit"]> = { USD: "usd", CREDITS: "credit", CHARACTERS: "character" };

/**
 * Evidencia para el Sentinel. Solo api_confirmed vigente entra como `provider_api`;
 * observaciones manuales y estimaciones vigentes de prepago entran como `manual_entry`
 * (el Sentinel las clasifica ESTIMATED, nunca REAL). Suscripciones no confirmadas,
 * entradas vencidas, futuras o inválidas no entran.
 */
export function registrySentinelSnapshots(entries: readonly BalanceRegistryEntry[], nowMs: number): SentinelSnapshot[] {
  const out: SentinelSnapshot[] = [];
  for (const provider of BALANCE_REGISTRY_PROVIDERS) {
    const rows = usableRows(entries, provider, nowMs).filter((e) => live(e, nowMs));
    const api = rows.find((e) => e.origin === "api_confirmed");
    if (api) {
      out.push({ provider, unit: UNIT[api.currency], available: api.amount, checked_at: new Date(instant(api.observedAt)).toISOString(),
        reliability: "provider_api", health: api.providerHealth ?? "UNCHECKED" });
      continue;
    }
    const ref = rows.find((e) => (e.creditKind ?? "prepaid") === "prepaid");
    if (ref) out.push({ provider, unit: UNIT[ref.currency], available: null, derived_estimate: ref.amount,
      checked_at: new Date(instant(ref.observedAt)).toISOString(), reliability: "manual_entry", health: "UNCHECKED" });
  }
  return out;
}

/**
 * Une la evidencia del registro con la de pi_capacity_snapshots sin degradar evidencia real:
 * por proveedor gana la evidencia `provider_api` más reciente; una entrada manual solo se usa
 * cuando no existe ninguna evidencia `provider_api` para ese proveedor.
 */
export function mergeRegistrySnapshots(existing: readonly SentinelSnapshot[], registry: readonly SentinelSnapshot[]): SentinelSnapshot[] {
  const providers = new Set([...existing, ...registry].map((s) => s.provider));
  const out: SentinelSnapshot[] = [];
  for (const provider of providers) {
    const all = [...existing, ...registry].filter((s) => s.provider === provider);
    const api = all.filter((s) => s.reliability === "provider_api").sort((a, b) => Date.parse(b.checked_at) - Date.parse(a.checked_at));
    if (api.length) { out.push(api[0]!); continue; }
    const fromDb = existing.filter((s) => s.provider === provider);
    out.push(...(fromDb.length ? fromDb : registry.filter((s) => s.provider === provider)));
  }
  return out;
}

/** Fila de pi_balance_registry → entrada. Lo que no cuadra se descarta, no se corrige. */
export function registryEntryFromRow(row: Record<string, unknown>): BalanceRegistryEntry | null {
  const amount = typeof row.amount === "string" ? Number(row.amount) : row.amount;
  const entry = {
    provider: row.provider, amount, currency: row.currency, origin: row.origin,
    observedAt: row.observed_at, recordedBy: row.recorded_by, expiresAt: row.expires_at,
    creditKind: row.credit_kind ?? "prepaid", providerHealth: row.provider_health ?? null, evidenceRef: row.evidence_ref ?? null,
  } as BalanceRegistryEntry;
  return validateRegistryEntry(entry) === null ? entry : null;
}

/**
 * Semilla de EJEMPLO: observaciones manuales que Hans comunicó el 30-nov-2026 (USD 16.38 en
 * OpenAI y USD 28.23 en Anthropic). Son `manual_observation`: no desbloquean nada.
 * No se cargan solas en ninguna base; la hora exacta de la observación no se comunicó, así que
 * se usa el inicio del día en America/Cancun (UTC-5) y caducan a las 24 h.
 */
export const EXAMPLE_SEED: readonly BalanceRegistryEntry[] = [
  { provider: "openai", amount: 16.38, currency: "USD", origin: "manual_observation", creditKind: "prepaid",
    observedAt: "2026-11-30T05:00:00.000Z", recordedBy: "hans (observación manual del panel)", expiresAt: "2026-12-01T05:00:00.000Z" },
  { provider: "anthropic", amount: 28.23, currency: "USD", origin: "manual_observation", creditKind: "prepaid",
    observedAt: "2026-11-30T05:00:00.000Z", recordedBy: "hans (observación manual del panel)", expiresAt: "2026-12-01T05:00:00.000Z" },
];
