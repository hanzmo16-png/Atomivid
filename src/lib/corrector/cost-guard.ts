/**
 * CORRECTOR COST GUARD — contabilidad propia del corrector (`corrector/cost.json` en la rama de estado),
 * separada del ledger financiero y de las reservas de ATOMIVID (no los lee ni los escribe).
 * Reglas: reserva previa del costo MÁXIMO (entrada + salida + razonamiento), rechazo si el máximo no es
 * verificable, interruptor de gasto, una reserva abierta a la vez, conciliación y bloqueo ante incertidumbre.
 * Los límites (0.50/2/20 USD) son una PROPUESTA: sin `authorized:true` en la base, el tope efectivo es USD 0.
 */
import { randomUUID } from "node:crypto";

/**
 * Precio fijado por el propietario (USD por millón de tokens). Para el costo MÁXIMO se toma la tarifa de entrada más
 * alta que el proveedor pueda aplicar (entrada normal, escritura de caché 30 min / 12 h) y se multiplica por `upliftMultiplier`
 * (p. ej. 1.1 = recargo de procesamiento regional). Por encima de `shortContextMaxInputTokens` el precio cambia: se rechaza.
 */
export type Price = {
  inputPerMTokUsd: number; outputPerMTokUsd: number;
  cachedInputPerMTokUsd?: number; cacheWritePerMTokUsd?: number; cacheWrite12hPerMTokUsd?: number;
  upliftMultiplier?: number; shortContextMaxInputTokens?: number;
  /** Único nivel de servicio admitido (el precio de "fast"/"priority" es otro). */
  serviceTier?: string;
  source: string; verifiedAt: string;
};
/** Tarifa de entrada más alta aplicable (cota superior honesta). */
export function worstInputRate(p: Price): number {
  return Math.max(p.inputPerMTokUsd, p.cachedInputPerMTokUsd ?? 0, p.cacheWritePerMTokUsd ?? 0, p.cacheWrite12hPerMTokUsd ?? 0);
}
const uplift = (p: Price) => (p.upliftMultiplier === undefined ? 1 : p.upliftMultiplier);
function priceProblem(p: Price | undefined): string | null {
  if (!p) return "NO_PRICE";
  const pos = (x: unknown) => typeof x === "number" && Number.isFinite(x) && x > 0;
  const opt = (x: unknown) => x === undefined || (typeof x === "number" && Number.isFinite(x) && x >= 0);
  if (!pos(p.inputPerMTokUsd) || !pos(p.outputPerMTokUsd)) return "PRICE_NOT_POSITIVE";
  if (![p.cachedInputPerMTokUsd, p.cacheWritePerMTokUsd, p.cacheWrite12hPerMTokUsd].every(opt)) return "PRICE_INVALID";
  if (p.upliftMultiplier !== undefined && !(Number.isFinite(p.upliftMultiplier) && p.upliftMultiplier >= 1)) return "UPLIFT_INVALID";
  if (!p.source || !/^https:\/\//.test(p.source) || !p.verifiedAt) return "PRICE_SOURCE_MISSING";
  return null;
}
export type BudgetConfig = {
  version: "corrector-budget/1";
  /** Solo el propietario lo pone en true mediante PR fusionado por él. */
  authorized: boolean;
  perRepairUsd: number; dailyUsd: number; monthlyUsd: number; maxConcurrent: 1; timezone: string;
  /** Precios fijados por el propietario. Modelo sin precio = costo no verificable = rechazo. */
  prices: Record<string, Price>;
  /** Suscripción OAuth: sin precio por llamada. Decisión del propietario; por defecto NO se admite. */
  subscription: { allowed: boolean; maxTurns: number; maxOutputTokens: number };
  /** Constancia de la autorización (quién, cuándo, referencia). Obligatoria si authorized=true. */
  authorization?: { by: string; at: string; ref: string };
  /** Límites por llamada que el adaptador debe respetar (la reserva usa estos topes). */
  callCaps?: { maxInputTokens: number; maxOutputTokens: number };
};
export const PROPOSED_BUDGET: BudgetConfig = {
  version: "corrector-budget/1", authorized: false, perRepairUsd: 0.5, dailyUsd: 2, monthlyUsd: 20, maxConcurrent: 1, timezone: "America/Cancun",
  prices: {}, subscription: { allowed: false, maxTurns: 0, maxOutputTokens: 0 },
};

export type CallRequest =
  | { mode: "stub"; model: "deterministic-stub" }
  | { mode: "metered"; model: string; maxInputTokens: number; maxOutputTokens: number; maxReasoningTokens: number }
  | { mode: "subscription"; model: string; maxTurns: number; maxOutputTokens: number };
export type Reservation = { id: string; dossierId: string; runId: string; mode: CallRequest["mode"]; model: string; maxUsd: number; at: string; state: "OPEN" | "SETTLED" | "UNCERTAIN"; actualUsd: number | null; usage?: ProviderUsage | null; note?: string };
export type CostLedger = { version: "corrector-cost/1"; spendEnabled: boolean; reservations: Reservation[]; violations: string[] };
/**
 * Libro nuevo: el gasto queda HABILITADO solo en la medida en que `budget.json` de la base esté autorizado por el propietario.
 * `spendEnabled=false` es el interruptor manual de gasto (y se apaga solo ante un sobrecosto); `violations` bloquea todo.
 */
export const initialLedger = (): CostLedger => ({ version: "corrector-cost/1", spendEnabled: true, reservations: [], violations: [] });

/** Costo máximo verificable o null (no verificable → se rechaza antes de llamar). */
export function maxCostUsd(req: CallRequest, cfg: BudgetConfig): number | null {
  if (req.mode === "stub") return 0;
  if (req.mode === "subscription") return null; // sin precio por llamada: nunca es verificable en USD
  const p = Object.prototype.hasOwnProperty.call(cfg.prices, req.model) ? cfg.prices[req.model] : undefined;
  const ints = [req.maxInputTokens, req.maxOutputTokens, req.maxReasoningTokens];
  if (priceProblem(p) || ints.some(n => !Number.isSafeInteger(n) || n < 0) || req.maxOutputTokens <= 0) return null;
  if (p!.shortContextMaxInputTokens !== undefined && req.maxInputTokens > p!.shortContextMaxInputTokens) return null;
  // El razonamiento se factura como salida (Anthropic / OpenAI): se reserva aparte del texto visible.
  return (req.maxInputTokens * worstInputRate(p!) + (req.maxOutputTokens + req.maxReasoningTokens) * p!.outputPerMTokUsd) / 1_000_000 * uplift(p!);
}

/** Uso reportado por el proveedor (campo `usage`). */
export type ProviderUsage = { inputTokens: number; outputTokens: number; serviceTier?: string | null };
/**
 * Costo conciliado a partir del `usage` real. Conservador: toda la entrada a la tarifa de entrada más alta.
 * Devuelve null (→ UNCERTAIN, bloqueo) si el uso falta, no es entero, o el nivel de servicio no es el del precio.
 */
export function costFromUsage(model: string, usage: ProviderUsage | null | undefined, cfg: BudgetConfig): number | null {
  const p = Object.prototype.hasOwnProperty.call(cfg.prices, model) ? cfg.prices[model] : undefined;
  if (!usage || priceProblem(p)) return null;
  if (![usage.inputTokens, usage.outputTokens].every(n => Number.isSafeInteger(n) && n >= 0)) return null;
  if (p!.serviceTier && usage.serviceTier !== p!.serviceTier) return null;
  if (p!.shortContextMaxInputTokens !== undefined && usage.inputTokens > p!.shortContextMaxInputTokens) return null;
  return (usage.inputTokens * worstInputRate(p!) + usage.outputTokens * p!.outputPerMTokUsd) / 1_000_000 * uplift(p!);
}

function periodKeys(iso: string, tz: string) {
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(iso));
  return { day: parts, month: parts.slice(0, 7) };
}
const committed = (r: Reservation) => (r.state === "SETTLED" ? (r.actualUsd ?? r.maxUsd) : r.maxUsd);

/**
 * Permiso de llamada en el MOMENTO de llamar (no solo al reservar): entre la reserva y la aprobación humana
 * pueden pasar hasta 60 min. Revalida interruptor de gasto, bloqueos, la propia reserva y el período (día/mes local).
 */
export function callPermitted(l: CostLedger | null, cfg: BudgetConfig | null, reservationId: string, runId: string, dossierId: string, nowIso: string): string | null {
  if (!l || !cfg) return "LEDGER_OR_BUDGET_UNAVAILABLE";
  if (l.violations.length) return "LOCKED_AFTER_VIOLATION";
  if (!cfg.authorized || !l.spendEnabled) return "SPEND_NOT_AUTHORIZED";
  const r = l.reservations.find(x => x.id === reservationId);
  if (!r || r.state !== "OPEN" || r.runId !== runId || r.dossierId !== dossierId) return "RESERVATION_NOT_OPEN";
  if (l.reservations.some(x => x.state === "UNCERTAIN")) return "UNRECONCILED_UNCERTAINTY";
  if (periodKeys(r.at, cfg.timezone).day !== periodKeys(nowIso, cfg.timezone).day) return "RESERVATION_PERIOD_CHANGED";
  return null;
}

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
export function settle(l: CostLedger, id: string, actualUsd: number | null, meta: { usage?: ProviderUsage | null; note?: string } = {}): Reservation {
  const r = l.reservations.find(x => x.id === id); if (!r || r.state !== "OPEN") throw new Error("COST_GUARD:RESERVATION_NOT_OPEN");
  if (meta.usage !== undefined) r.usage = meta.usage; if (meta.note) r.note = meta.note.slice(0, 200);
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
    || b.perRepairUsd > b.dailyUsd || b.dailyUsd > b.monthlyUsd || b.maxConcurrent !== 1 || typeof b.prices !== "object" || b.prices === null || !b.subscription) return PROPOSED_BUDGET;
  const capInt = (x: unknown) => Number.isSafeInteger(x) && (x as number) > 0;
  if (b.callCaps !== undefined && !(capInt(b.callCaps?.maxInputTokens) && capInt(b.callCaps?.maxOutputTokens))) return PROPOSED_BUDGET;
  // Una autorización sin constancia del propietario no vale: se degrada a no autorizado (tope USD 0).
  if (b.authorized && !(b.authorization?.by === "hanzmo16-png" && b.authorization.at && b.authorization.ref)) b = { ...b, authorized: false };
  return Object.freeze({ ...b, prices: Object.freeze({ ...b.prices }), subscription: Object.freeze({ ...b.subscription }) });
}
