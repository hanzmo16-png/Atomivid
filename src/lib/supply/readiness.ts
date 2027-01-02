import type { SupabaseClient } from "@supabase/supabase-js";
import type { JobSupplyDemand } from "./job";
import { REFRESHABLE_PROVIDERS, refreshProviderSnapshot, type RefreshableProvider } from "./monitor";

/** Readiness of one production's supply, shared by the real start click and the
 * preflight. It applies the admission rule of pi_reserve_job_supply to the same
 * inputs (pi_supply_state, units conversion, provider and global spend ceilings).
 * Stale or unverified balances of THIS production's providers are refreshed just
 * in time with the official billing observation (GET only, never generation);
 * the 5-minute freshness rule itself is unchanged and still enforced in SQL.
 * Anything not provable stays fail-closed. It never reserves anything. */
/** Accurate for the start click: refused before any state change, reservation or charge. */
export const START_SUPPLY_UNAVAILABLE = "No pudimos confirmar en este momento la capacidad de los proveedores. No se inició la producción ni se generó ningún cargo; tu solicitud sigue lista y puedes volver a intentarlo en unos minutos.";
/** Resume of a production that already advanced: earlier steps may have been paid, so only «nothing new» is claimed. */
export const RESUME_SUPPLY_UNAVAILABLE = "No pudimos confirmar en este momento la capacidad de los proveedores de Atomicvid. No se hizo ninguna llamada de pago nueva y tus avances se conservan; no tienes que recargar nada. Vuelve a intentarlo en unos minutos.";
export type ProviderReadiness = { provider: string; refreshed: boolean; level: string | null; reason: string | null; free: number | null; units: number | null; usd: number; ok: boolean; failure?: string };
export type SupplyReadiness = { ready: boolean; providers: ProviderReadiness[]; failure?: { provider: string; reason: string } };
type Policy = { provider: string; enabled: boolean; unit: string; unit_cost_usd: number; daily_cap_usd: number; monthly_cap_usd: number; max_daily_calls?: number; timezone: string; evidence?: string;
  /** Escala 2026-12-13: fusible diario de anomalía. Con valor reemplaza al tope diario heredado (misma regla que la base). */
  fuse_daily_usd?: number | string | null; fuse_daily_calls?: number | string | null };
const num = (v: unknown): number | null => (v === null || v === undefined || v === "" ? null : Number.isFinite(Number(v)) ? Number(v) : null);
/** Tope diario efectivo (USD y llamadas) y el motivo que da la base al rechazar: el de pi_supply_daily_refusal. */
export function dailyLimits(p: Policy, global = false): { usd: number; calls: number | null; usdReason: string; callsReason: string } {
  const fUsd = num(p.fuse_daily_usd), fCalls = num(p.fuse_daily_calls);
  return {
    usd: fUsd ?? Number(p.daily_cap_usd),
    calls: fCalls ?? num(p.max_daily_calls),
    usdReason: fUsd !== null ? (global ? "global daily anomaly fuse" : "daily anomaly fuse") : (global ? "global funded spend ceiling" : "provider funded spend ceiling"),
    callsReason: fCalls !== null ? "daily anomaly fuse" : "daily request quota",
  };
}
/** Margen de saldo al lanzar (SUPPLY_LAUNCH_BALANCE_MARGIN_PCT, 0 por defecto = regla actual; máx. 100). */
export function launchBalanceMargin(env: Record<string, string | undefined> = process.env): number {
  const v = Number(env.SUPPLY_LAUNCH_BALANCE_MARGIN_PCT);
  return Number.isFinite(v) && v > 0 ? Math.min(100, v) / 100 : 0;
}
/** ¿Cuenta exenta de topes DIARIOS? (pi_quota_exempt_users). Lectura fallida o tabla ausente → no exenta. */
export async function supplyQuotaExempt(service: Pick<SupabaseClient, "from">, ownerId: string | null | undefined): Promise<boolean> {
  if (!ownerId) return false;
  try { const { data, error } = await service.from("pi_quota_exempt_users").select("user_id").eq("user_id", ownerId).maybeSingle(); return !error && !!data; }
  catch { return false; }
}
type State = { level?: string; reason?: string; free?: number | null; todayCalls?: number };

/** Local midnight / first-of-month in the policy timezone, as an absolute instant. */
export function periodStart(timeZone: string, period: "day" | "month", now: Date): Date {
  const parts = Object.fromEntries(new Intl.DateTimeFormat("en-US", { timeZone, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23" })
    .formatToParts(now).filter(p => p.type !== "literal").map(p => [p.type, Number(p.value)]));
  const offsetMs = Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute, parts.second) - Math.floor(now.getTime() / 1000) * 1000;
  return new Date(Date.UTC(parts.year, parts.month - 1, period === "day" ? parts.day : 1) - offsetMs);
}

function demandUnits(d: JobSupplyDemand, p: Policy): number | null {
  if (d.unit === "character" && p.unit === "character") return d.units;
  if (d.unit === "usd" && p.unit === "usd") return d.usd;
  if (d.unit === "usd" && p.unit === "credit" && p.unit_cost_usd > 0) return d.usd / p.unit_cost_usd;
  return null;
}

export async function ensureJobSupplyReady(service: SupabaseClient, demands: JobSupplyDemand[], opts: {
  refresh?: boolean; env?: Record<string, string | undefined>; fetchImpl?: typeof fetch; now?: () => number;
  /** Dueño del trabajo: si está exento (pi_quota_exempt_users) no se aplican topes DIARIOS; mensuales y saldo sí. */
  ownerId?: string | null;
} = {}): Promise<SupplyReadiness> {
  const now = opts.now ?? Date.now, refresh = opts.refresh ?? true;
  const providers = [...new Set(demands.map(d => d.provider))].sort();
  // select("*"): tolera que las columnas fuse_daily_* aún no existan (antes de la propuesta 20261213200000).
  const { data: policyRows, error } = await service.from("pi_supply_policies").select("*")
    .in("provider", ["__global__", ...providers]);
  if (error || !policyRows) return { ready: false, providers: [], failure: { provider: "production", reason: "supply policies unavailable" } };
  const policies = new Map((policyRows as Policy[]).map(p => [p.provider, p]));
  const state = async (provider: string): Promise<State> => {
    const { data, error: stateError } = await service.rpc("pi_supply_state", { p_provider: provider });
    return stateError || !data ? { level: "UNKNOWN", reason: "control unavailable", free: null } : data as State;
  };
  const spend = async (provider: string | null, start: Date) => {
    const { data, error: spendError } = await service.rpc("pi_supply_spend", { p_provider: provider, p_start: start.toISOString() });
    if (spendError || data === null || data === undefined) return null;
    return Number(data);
  };
  const out: ProviderReadiness[] = [];
  let totalUsd = 0;
  const exempt = opts.ownerId ? await supplyQuotaExempt(service, opts.ownerId) : false;
  const margin = launchBalanceMargin(opts.env ?? process.env);
  for (const provider of providers) {
    const d = demands.find(x => x.provider === provider)!;
    const p = policies.get(provider);
    const row: ProviderReadiness = { provider, refreshed: false, level: null, reason: null, free: null, units: null, usd: d.usd, ok: false };
    out.push(row);
    if (!p) { row.failure = "supplier unconfigured"; continue; }
    row.units = demandUnits(d, p);
    if (row.units === null || !(row.units > 0) || !(d.usd > 0)) { row.failure = "invalid demand"; continue; }
    let s = await state(provider);
    // Only an unverified/stale reading is refreshed; RED stays RED.
    if (s.level === "UNKNOWN" && refresh && p.enabled && (REFRESHABLE_PROVIDERS as readonly string[]).includes(provider)) {
      try { row.refreshed = await refreshProviderSnapshot(service, provider as RefreshableProvider, opts); }
      catch { row.refreshed = false; }
      s = await state(provider);
    }
    row.level = s.level ?? "UNKNOWN"; row.reason = s.reason ?? null; row.free = typeof s.free === "number" ? s.free : null;
    if (row.level === "RED" || row.level === "UNKNOWN" || row.free === null || row.units * (1 + margin) > row.free) { row.failure = "supplier balance unavailable"; continue; }
    const lim = dailyLimits(p);
    // Daily call quota (same rule as pi_submit_with_supply and the studio cap trigger: a call is refused once today's
    // calls reach max_daily_calls). Checked only when the job states how many new calls it makes, so a job that would
    // run out of calls halfway is refused before its first charge instead of failing after paying part of it.
    if (d.calls !== undefined && d.calls > 0 && !exempt) {
      const max = Number(lim.calls), today = Number(s.todayCalls);
      if (!Number.isFinite(max) || !Number.isFinite(today)) { row.failure = "daily request quota unavailable"; continue; }
      if (today + d.calls > max) { row.failure = lim.callsReason; continue; }
    }
    const tz = p.timezone || "America/Cancun", at = new Date(now());
    const day = await spend(provider, periodStart(tz, "day", at)), month = await spend(provider, periodStart(tz, "month", at));
    if (day === null || month === null) { row.failure = "spend unavailable"; continue; }
    if (!exempt && day + d.usd > lim.usd) { row.failure = lim.usdReason; continue; }
    if (month + d.usd > p.monthly_cap_usd) { row.failure = "provider funded spend ceiling"; continue; }
    row.ok = true;
    totalUsd += d.usd;
  }
  const failed = out.find(r => !r.ok);
  if (failed) return { ready: false, providers: out, failure: { provider: failed.provider, reason: failed.failure ?? "unavailable" } };
  const g = policies.get("__global__");
  if (!g || !g.enabled || !(g.daily_cap_usd > 0) || !(g.monthly_cap_usd > 0) || !String(g.evidence ?? "").trim())
    return { ready: false, providers: out, failure: { provider: "production", reason: "funded global budget unconfigured" } };
  const at = new Date(now()), tz = g.timezone || "America/Cancun";
  const gDay = await spend(null, periodStart(tz, "day", at)), gMonth = await spend(null, periodStart(tz, "month", at));
  const gl = dailyLimits(g, true);
  if (gDay === null || gMonth === null) return { ready: false, providers: out, failure: { provider: "production", reason: "global funded spend ceiling" } };
  if (!exempt && gDay + totalUsd > gl.usd) return { ready: false, providers: out, failure: { provider: "production", reason: gl.usdReason } };
  if (gMonth + totalUsd > g.monthly_cap_usd) return { ready: false, providers: out, failure: { provider: "production", reason: "global funded spend ceiling" } };
  return { ready: true, providers: out };
}
