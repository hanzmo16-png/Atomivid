/**
 * Interfaz autorizada para Resource Sentinel: un `SentinelProvider` (contrato resource-sentinel/1) de solo lectura
 * con la disponibilidad del modelo del corrector y su presupuesto propio. No toca la vista ni el motor del Sentinel;
 * un `SentinelSource` puede incluir esta tarjeta. `null` = desconocido (nunca 0 inventado).
 */
import type { SentinelProvider } from "../command-center/sentinel/contract";
import { maxCostUsd, type BudgetConfig, type CostLedger } from "./cost-guard";

export type ModelAvailability = { adapter: string; credentialConfigured: boolean | null; checkedAt: string | null };

export function correctorProvider(cfg: BudgetConfig, ledger: CostLedger | null, model: ModelAvailability, now: string): SentinelProvider {
  // Same period and conservative commitment semantics as Cost Guard.
  const key = (at: string) => new Intl.DateTimeFormat("en-CA", { timeZone: cfg.timezone, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(at));
  const day = key(now), month = day.slice(0, 7);
  const spent = (pred: (at: string) => boolean) => ledger ? ledger.reservations.filter(r => pred(r.at)).reduce((a, r) => a + (r.state === "SETTLED" ? (r.actualUsd ?? r.maxUsd) : r.maxUsd), 0) : null;
  const daySpent = spent(a => key(a) === day), monthSpent = spent(a => key(a).slice(0, 7) === month);
  const age = model.checkedAt ? Date.parse(now) - Date.parse(model.checkedAt) : NaN;
  const verifiable = Object.keys(cfg.prices).some(m => maxCostUsd({ mode: "metered", model: m, maxInputTokens: 1, maxOutputTokens: 1, maxReasoningTokens: 0 }, cfg) !== null);
  const blockers = [
    !cfg.authorized && "budget not authorized",
    ledger === null && "cost ledger unreadable",
    ledger && !ledger.spendEnabled && "spend disabled",
    ledger?.violations.length && "cost violation lock",
    ledger?.reservations.some(r => r.state === "UNCERTAIN") && "unreconciled reservation",
    ledger && ledger.reservations.filter(r => r.state === "OPEN").length >= cfg.maxConcurrent && "concurrent reservation",
    model.credentialConfigured !== true && "model credential not verified",
    (!Number.isFinite(age) || age < 0 || age > 300_000) && "model observation stale or unavailable",
    !verifiable && "no verifiable max cost",
    daySpent !== null && daySpent >= cfg.dailyUsd && "daily budget exhausted",
    monthSpent !== null && monthSpent >= cfg.monthlyUsd && "monthly budget exhausted",
  ].filter(Boolean) as string[];
  return {
    provider: "corrector-model", aliases: [model.adapter], unit: "usd",
    balance: { status: "UNKNOWN", value: null, estimated: null, staleValue: null, checkedAt: model.checkedAt, source: null, health: model.credentialConfigured ? "UNCHECKED" : null },
    committedUsd: ledger ? ledger.reservations.filter(r => r.state === "OPEN").reduce((a, r) => a + r.maxUsd, 0) : null,
    openOperations: ledger ? ledger.reservations.filter(r => r.state === "OPEN").length : null,
    free: null, // Internal budget is not the model provider wallet.
    consumptionUsd: { day: daySpent, week: null, month: monthSpent },
    autonomy: { days: null, basis: null },
    level: !cfg.authorized || ledger?.spendEnabled === false || !!ledger?.violations.length ? "RED" : blockers.length ? "YELLOW" : "UNKNOWN",
    reason: blockers.length ? blockers.join("; ") : "internal budget checked; provider wallet unverified",
    limits: { dailyUsd: cfg.dailyUsd, monthlyUsd: cfg.monthlyUsd, enabled: cfg.authorized && ledger?.spendEnabled === true },
    recentAlerts: ledger ? ledger.violations.length : null,
    registry: null,
  };
}
