/**
 * CORRECTOR COST GUARD — contabilidad propia del corrector (`corrector/cost.json` en la rama de estado),
 * separada del ledger financiero y de las reservas de ATOMIVID (no los lee ni los escribe).
 * Reglas: reserva previa del costo MÁXIMO (entrada + salida + razonamiento), rechazo si el máximo no es
 * verificable, interruptor de gasto, una reserva abierta a la vez, conciliación y bloqueo ante incertidumbre.
 * Los límites (0.50/2/20 USD) son una PROPUESTA: sin `authorized:true` en la base, el tope efectivo es USD 0.
 */
import { randomUUID } from "node:crypto";

export type Price = { inputPerMTokUsd: number; outputPerMTokUsd: number; source: string; verifiedAt: string };
export type BudgetConfig = {
  version: "corrector-budget/1";
  /** Solo el propietario lo pone en true mediante PR fusionado por él. */
  authorized: boolean;
  perRepairUsd: number; dailyUsd: number; monthlyUsd: number; maxConcurrent: 1; timezone: string;
  /** Precios fijados por el propietario. Modelo sin precio = costo no verificable = rechazo. */
  prices: Record<string, Price>;
  /** Suscripción OAuth: sin precio por llamada. Decisión del propietario; por defecto NO se admite. */
  subscription: { allowed: boolean; maxTurns: number; maxOutputTokens: number };
};
export const PROPOSED_BUDGET: BudgetConfig = {
  version: "corrector-budget/1", authorized: false, perRepairUsd: 0.5, dailyUsd: 2, monthlyUsd: 20, maxConcurrent: 1, timezone: "America/Cancun",
  prices: {}, subscription: { allowed: false, maxTurns: 0, maxOutputTokens: 0 },
};

export type CallRequest =
  | { mode: "stub"; model: "deterministic-stub" }
  | { mode: "metered"; model: string; maxInputTokens: number; maxOutputTokens: number; maxReasoningTokens: number }
  | { mode: "subscription"; model: string; maxTurns: number; maxOutputTokens: number };
export type Reservation = { id: string; dossierId: string; runId: string; mode: CallRequest["mode"]; model: string; maxUsd: number; at: string; state: "OPEN" | "SETTLED" | "UNCERTAIN"; actualUsd: number | null };
export type CostLedger = { version: "corrector-cost/1"; spendEnabled: boolean; reservations: Reservation[]; violations: string[] };
export const initialLedger = (): CostLedger => ({ version: "corrector-cost/1", spendEnabled: false, reservations: [], violations: [] });

/** Costo máximo verificable o null (no verificable → se rechaza antes de llamar). */
export function maxCostUsd(req: CallRequest, cfg: BudgetConfig): number | null {
  if (req.mode === "stub") return 0;
  if (req.mode === "subscription") return null; // sin precio por llamada: nunca es verificable en USD
  const p = cfg.prices[req.model];
  const ints = [req.maxInputTokens, req.maxOutputTokens, req.maxReasoningTokens];
  if (!p || ints.some(n => !Number.isSafeInteger(n) || n < 0) || req.maxOutputTokens <= 0) return null;
  if (!(p.inputPerMTokUsd > 0) || !(p.outputPerMTokUsd > 0) || !p.source || !p.verifiedAt) return null;
  // El razonamiento se factura como salida (Anthropic / OpenAI): se reserva aparte del texto visible.
  return (req.maxInputTokens * p.inputPerMTokUsd + (req.maxOutputTokens + req.maxReasoningTokens) * p.outputPerMTokUsd) / 1_000_000;
}

function periodKeys(iso: string, tz: string) {
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(iso));
  return { day: parts, month: parts.slice(0, 7) };
}
const committed = (r: Reservation) => (r.state === "SETTLED" ? (r.actualUsd ?? r.maxUsd) : r.maxUsd);

export function reserve(l: CostLedger, cfg: BudgetConfig, req: CallRequest, dossierId: string, runId: string, at: string): Reservation {
  const no = (c: string): never => { throw new Error(`COST_GUARD:${c}`); };
  if (l.violations.length) no("LOCKED_AFTER_VIOLATION");
  if (l.reservations.some(r => r.state === "UNCERTAIN")) no("UNRECONCILED_UNCERTAINTY");
  if (l.reservations.filter(r => r.state === "OPEN").length >= cfg.maxConcurrent) no("CONCURRENT_RESERVATION");
  if (req.mode === "subscription") {
    // Decisión honesta: una suscripción no tiene costo máximo verificable por llamada.
    if (!cfg.subscription.allowed) no("UNVERIFIABLE_MAX_COST_SUBSCRIPTION");
    if (req.maxTurns > cfg.subscription.maxTurns || req.maxOutputTokens > cfg.subscription.maxOutputTokens || req.maxTurns < 1) no("SUBSCRIPTION_CAPS_EXCEEDED");
  }
  const max = req.mode === "subscription" ? 0 : maxCostUsd(req, cfg);
  if (max === null) no("UNVERIFIABLE_MAX_COST");
  if ((max as number) > 0) {
    if (!cfg.authorized || !l.spendEnabled) no("SPEND_NOT_AUTHORIZED");
    if ((max as number) > cfg.perRepairUsd) no("PER_REPAIR_LIMIT");
    const k = periodKeys(at, cfg.timezone);
    const day = l.reservations.filter(r => periodKeys(r.at, cfg.timezone).day === k.day).reduce((a, r) => a + committed(r), 0);
    const month = l.reservations.filter(r => periodKeys(r.at, cfg.timezone).month === k.month).reduce((a, r) => a + committed(r), 0);
    const perRepair = l.reservations.filter(r => r.dossierId === dossierId).reduce((a, r) => a + committed(r), 0);
    if (perRepair + (max as number) > cfg.perRepairUsd) no("PER_REPAIR_LIMIT");
    if (day + (max as number) > cfg.dailyUsd) no("DAILY_LIMIT");
    if (month + (max as number) > cfg.monthlyUsd) no("MONTHLY_LIMIT");
  }
  const r: Reservation = { id: randomUUID(), dossierId, runId, mode: req.mode, model: req.model, maxUsd: max as number, at, state: "OPEN", actualUsd: null };
  l.reservations.push(r);
  return r;
}

/** Conciliación: costo real desconocido → UNCERTAIN (bloquea todo); real > reservado → violación y spend off. */
export function settle(l: CostLedger, id: string, actualUsd: number | null): Reservation {
  const r = l.reservations.find(x => x.id === id); if (!r || r.state !== "OPEN") throw new Error("COST_GUARD:RESERVATION_NOT_OPEN");
  if (actualUsd === null || !Number.isFinite(actualUsd) || actualUsd < 0) { r.state = "UNCERTAIN"; return r; }
  r.actualUsd = actualUsd; r.state = "SETTLED";
  if (actualUsd > r.maxUsd + 1e-9) { l.violations.push(`OVERSPEND:${id}`); l.spendEnabled = false; }
  return r;
}

export const BUDGET_PATH = ".github/corrector/budget.json";
/** Presupuesto leído del BASE_SHA. Ausente o inválido → no autorizado (tope efectivo USD 0). */
export function parseBudget(text: string | null): BudgetConfig {
  if (text === null) return PROPOSED_BUDGET;
  let b: BudgetConfig; try { b = JSON.parse(text); } catch { return PROPOSED_BUDGET; }
  const n = (x: unknown) => typeof x === "number" && Number.isFinite(x) && x >= 0;
  if (b?.version !== "corrector-budget/1" || typeof b.authorized !== "boolean" || ![b.perRepairUsd, b.dailyUsd, b.monthlyUsd].every(n)
    || b.perRepairUsd > b.dailyUsd || b.dailyUsd > b.monthlyUsd || b.maxConcurrent !== 1 || typeof b.prices !== "object" || !b.subscription) return PROPOSED_BUDGET;
  return Object.freeze({ ...b, prices: Object.freeze({ ...b.prices }), subscription: Object.freeze({ ...b.subscription }) });
}
