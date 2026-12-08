/**
 * Interfaz autorizada para Resource Sentinel: un `SentinelProvider` (contrato resource-sentinel/1) de solo lectura
 * con la disponibilidad del modelo del corrector y su presupuesto propio. No toca la vista ni el motor del Sentinel;
 * un `SentinelSource` puede incluir esta tarjeta. `null` = desconocido (nunca 0 inventado).
 */
import type { SentinelProvider } from "../command-center/sentinel/contract";
import { maxCostUsd, type BudgetConfig, type CostLedger } from "./cost-guard";

export type ModelAvailability = { adapter: string; credentialConfigured: boolean | null; checkedAt: string | null };

export function correctorProvider(cfg: BudgetConfig, ledger: CostLedger | null, model: ModelAvailability, now: string): SentinelProvider {
  const day = now.slice(0, 10), month = now.slice(0, 7);
  const spent = (pred: (at: string) => boolean) => ledger ? ledger.reservations.filter(r => pred(r.at)).reduce((a, r) => a + (r.actualUsd ?? r.maxUsd), 0) : null;
  const blockers = [
    !cfg.authorized && "budget not authorized",
    ledger === null && "cost ledger unreadable",
    ledger?.violations.length && "cost violation lock",
    ledger?.reservations.some(r => r.state === "UNCERTAIN") && "unreconciled reservation",
    model.credentialConfigured !== true && "model credential not verified",
    Object.keys(cfg.prices).length === 0 && !cfg.subscription.allowed && "no verifiable max cost",
  ].filter(Boolean) as string[];
  const verifiable = Object.keys(cfg.prices).some(m => maxCostUsd({ mode: "metered", model: m, maxInputTokens: 1, maxOutputTokens: 1, maxReasoningTokens: 0 }, cfg) !== null);
  return {
    provider: "corrector-model", aliases: [model.adapter], unit: "usd",
    balance: { status: "UNKNOWN", value: null, estimated: null, staleValue: null, checkedAt: model.checkedAt, source: null, health: model.credentialConfigured ? "UNCHECKED" : null },
    committedUsd: ledger ? ledger.reservations.filter(r => r.state === "OPEN").reduce((a, r) => a + r.maxUsd, 0) : null,
    openOperations: ledger ? ledger.reservations.filter(r => r.state === "OPEN").length : null,
    free: cfg.authorized && ledger ? Math.max(0, cfg.monthlyUsd - (spent(a => a.slice(0, 7) === month) ?? 0)) : null,
    consumptionUsd: { day: spent(a => a.slice(0, 10) === day), week: null, month: spent(a => a.slice(0, 7) === month) },
    autonomy: { days: null, basis: null },
    level: blockers.length ? (cfg.authorized ? "YELLOW" : "RED") : "GREEN",
    reason: blockers.length ? blockers.join("; ") : verifiable ? "metered model with verified max cost" : "subscription caps approved by owner",
    limits: { dailyUsd: cfg.dailyUsd, monthlyUsd: cfg.monthlyUsd, enabled: cfg.authorized },
    recentAlerts: ledger ? ledger.violations.length : null,
    registry: null,
  };
}
