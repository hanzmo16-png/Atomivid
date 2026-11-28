/**
 * Resource Sentinel — capacidad operativa inmediata, SEPARADA del pronóstico financiero de 7 días.
 * Orden t988u punto E (#320): la capacidad inmediata se acredita solo con evidencia real;
 * el pronóstico se conserva como indicador independiente, sin inventar datos ni retirar controles.
 *
 * Función pura: recibe filas ya leídas, nunca credenciales; no reserva ni admite trabajo.
 */
import { SUPPLY_REFRESH_INTERVAL_MS } from "./billing-account";
import type { SentinelAccount } from "./sentinel";

export type GuardLevel = "GREEN" | "YELLOW" | "RED" | "UNKNOWN";
export interface CapacityGuard { provider: string; enabled: boolean; level: string }
export interface ImmediateCapacityInput {
  now: number;
  account: Pick<SentinelAccount, "account" | "providers" | "level" | "balanceStatus" | "checkedAt" | "free" | "auditStatus" | "forecast">;
  /** Salud del último snapshot real del proveedor (OK | DEGRADED | DOWN). Sin dato, no hay acreditación. */
  health: string | null | undefined;
  /** Guardas de admisión existentes (pi_supply_state) habilitadas para la cuenta. */
  guards: CapacityGuard[];
  /** Costo máximo de UN trabajo del producto, en la unidad de la cuenta. Sin dato, no hay acreditación. */
  maxJobUnits: number | null | undefined;
  /** Margen sobre el costo máximo cuando el consumo por unidad es estimado. */
  bufferRatio?: number;
}
export type ImmediateBlocker =
  | "BALANCE_NOT_REAL" | "BALANCE_NOT_FRESH" | "HEALTH_UNVERIFIED" | "PROVIDER_DOWN"
  | "LEDGER_OR_AUDIT_UNVERIFIED" | "FREE_CAPACITY_UNKNOWN" | "MAX_JOB_COST_UNKNOWN" | "FREE_BELOW_MAX_JOB_COST"
  | "ADMISSION_GUARD_MISSING" | "ADMISSION_GUARD_NOT_GREEN" | "FINANCIAL_CONTROL_RED";
export interface OperationalCapacity {
  version: "operational-capacity/1";
  immediate: { state: "VERIFIED_READY" | "NOT_READY"; blockers: ImmediateBlocker[]; evidence: { balanceStatus: string; checkedAt: string | null; ageMs: number | null; auditStatus: string; health: string | null } };
  /** Indicador independiente: NO participa en la acreditación inmediata (salvo RED, que es un control financiero). */
  forecast7d: { level: SentinelAccount["level"]; confidence: SentinelAccount["forecast"]["confidence"]; coverageDays: number | null; samples: number; activeDays: number; independent: true };
  scope: "READ_ONLY_NOT_ATOMIC_ADMISSION";
}

/** Estados de auditoría que prueban que `free` sale de un ledger completo y de un saldo real. */
const AUDIT_OK = new Set(["VERIFIED_LEDGER_ADJUSTMENT", "UNIT_CONSUMPTION_ESTIMATED"]);
const finite = (x: unknown): x is number => typeof x === "number" && Number.isFinite(x);

export function immediateCapacity(input: ImmediateCapacityInput): OperationalCapacity {
  const { account: a, now } = input;
  if (!finite(now)) throw new Error("INVALID_CAPACITY_CLOCK");
  const buffer = input.bufferRatio ?? 0.15;
  if (!finite(buffer) || buffer < 0 || buffer > 1) throw new Error("INVALID_CAPACITY_BUFFER");
  const blockers = new Set<ImmediateBlocker>();
  const checked = a.checkedAt ? Date.parse(a.checkedAt) : NaN;
  const ageMs = Number.isFinite(checked) ? now - checked : null;

  if (a.balanceStatus !== "REAL") blockers.add("BALANCE_NOT_REAL");
  if (ageMs === null || ageMs < 0 || ageMs > SUPPLY_REFRESH_INTERVAL_MS) blockers.add("BALANCE_NOT_FRESH");
  if (input.health === "DOWN") blockers.add("PROVIDER_DOWN");
  else if (input.health !== "OK" && input.health !== "DEGRADED") blockers.add("HEALTH_UNVERIFIED");
  // Controles financieros existentes: se conservan íntegros.
  if (!AUDIT_OK.has(a.auditStatus)) blockers.add("LEDGER_OR_AUDIT_UNVERIFIED");
  if (a.level === "RED") blockers.add("FINANCIAL_CONTROL_RED");

  const estimated = a.auditStatus === "UNIT_CONSUMPTION_ESTIMATED";
  const need = finite(input.maxJobUnits) && input.maxJobUnits > 0 ? input.maxJobUnits * (estimated ? 1 + buffer : 1) : null;
  if (!finite(a.free) || a.free < 0) blockers.add("FREE_CAPACITY_UNKNOWN");
  if (need === null) blockers.add("MAX_JOB_COST_UNKNOWN");
  if (finite(a.free) && need !== null && a.free < need) blockers.add("FREE_BELOW_MAX_JOB_COST");

  const guards = input.guards.filter(g => g.enabled && a.providers.includes(g.provider));
  if (!guards.length) blockers.add("ADMISSION_GUARD_MISSING");
  else if (guards.some(g => g.level !== "GREEN")) blockers.add("ADMISSION_GUARD_NOT_GREEN");

  const list = [...blockers].sort();
  return {
    version: "operational-capacity/1",
    immediate: { state: list.length ? "NOT_READY" : "VERIFIED_READY", blockers: list,
      evidence: { balanceStatus: a.balanceStatus, checkedAt: a.checkedAt, ageMs, auditStatus: a.auditStatus, health: input.health ?? null } },
    forecast7d: { level: a.level, confidence: a.forecast.confidence, coverageDays: a.forecast.coverageDays, samples: a.forecast.samples, activeDays: a.forecast.activeDays, independent: true },
    scope: "READ_ONLY_NOT_ATOMIC_ADMISSION",
  };
}
