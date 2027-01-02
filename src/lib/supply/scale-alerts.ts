/**
 * Alertas de escala (2026-12-13, aprobado por Hans). Complementan monitorSupply (que ya refresca cada 5 min el saldo de
 * ElevenLabs, HeyGen, Runway y fal.ai/Recraft con sus APIs de facturación y alerta YELLOW/RED por saldo):
 *  - saldo MANUAL vencido (proveedores sin API de saldo, p. ej. Anthropic/OpenAI): manual_entry con más de N días;
 *  - saldo libre bajo en USD (SUPPLY_ALERT_MIN_FREE_USD, 15 por defecto);
 *  - gasto del MES ≥ 80 % del tope mensual (por proveedor y global);
 *  - gasto del DÍA ≥ 80 % del fusible de anomalía (YELLOW) o ≥ 100 % (RED, el fusible ya está rechazando).
 * Solo lee y escribe en pi_supply_alerts (panel privado del dueño); no envía mensajes ni toca ningún proveedor de pago.
 * Un id por día y motivo: la misma alerta no se repite dentro del mismo día.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { periodStart } from "./readiness";

type Env = Record<string, string | undefined>;
export type ScalePolicy = { provider: string; enabled: boolean; unit: string; unit_cost_usd?: number | string | null; monthly_cap_usd: number | string; fuse_daily_usd?: number | string | null; timezone?: string | null };
export type ScaleSnapshot = { provider: string; available: number | string | null; reliability: string; checked_at: string };
export type ScaleInput = { policies: ScalePolicy[]; free: Record<string, number | null>; spendDay: Record<string, number | null>; spendMonth: Record<string, number | null>; snapshots: ScaleSnapshot[]; now: number; env?: Env };
export type ScaleAlert = { id: string; provider: string; level: "YELLOW" | "RED"; payload: Record<string, unknown> };

const n = (v: unknown): number | null => (v === null || v === undefined || v === "" || !Number.isFinite(Number(v)) ? null : Number(v));
const envNum = (env: Env, name: string, dflt: number) => { const v = n(env[name]); return v !== null && v > 0 ? v : dflt; };

export function evaluateScaleAlerts(input: ScaleInput): ScaleAlert[] {
  const env = input.env ?? process.env;
  const minFreeUsd = envNum(env, "SUPPLY_ALERT_MIN_FREE_USD", 15), manualDays = envNum(env, "SUPPLY_ALERT_MANUAL_MAX_DAYS", 7);
  const day = new Date(input.now).toISOString().slice(0, 10);
  const out: ScaleAlert[] = [];
  const push = (provider: string, level: "YELLOW" | "RED", reason: string, detail: Record<string, unknown>) =>
    out.push({ id: `scale:${reason}:${provider}:${day}`, provider, level, payload: { provider, level, reason, source: "scale-alerts", ...detail } });
  for (const p of input.policies) {
    if (!p.enabled) continue;
    const global = p.provider === "__global__";
    if (!global) {
      const snap = input.snapshots.filter((s) => s.provider === p.provider).sort((a, b) => b.checked_at.localeCompare(a.checked_at))[0];
      if (snap?.reliability === "manual_entry") {
        const ageDays = (input.now - Date.parse(snap.checked_at)) / 86_400_000;
        if (Number.isFinite(ageDays) && ageDays > manualDays) push(p.provider, "YELLOW", "manual_balance_stale", { ageDays: Math.floor(ageDays), maxDays: manualDays, checkedAt: snap.checked_at });
      }
      const free = input.free[p.provider];
      const unitUsd = p.unit === "usd" ? 1 : p.unit === "credit" ? n(p.unit_cost_usd) : null;
      if (free !== null && free !== undefined && unitUsd !== null && unitUsd > 0) {
        const freeUsd = Math.round(free * unitUsd * 100) / 100;
        if (freeUsd < minFreeUsd) push(p.provider, freeUsd <= 0 ? "RED" : "YELLOW", "low_free_balance", { freeUsd, minFreeUsd });
      }
    }
    const cap = n(p.monthly_cap_usd), month = input.spendMonth[p.provider];
    if (cap !== null && cap > 0 && month !== null && month !== undefined && month >= 0.8 * cap)
      push(p.provider, month >= cap ? "RED" : "YELLOW", "monthly_cap_80", { spentUsd: Math.round(month * 100) / 100, capUsd: cap, pct: Math.round((month / cap) * 100) });
    const fuse = n(p.fuse_daily_usd), today = input.spendDay[p.provider];
    if (fuse !== null && fuse > 0 && today !== null && today !== undefined && today >= 0.8 * fuse)
      push(p.provider, today >= fuse ? "RED" : "YELLOW", today >= fuse ? "daily_fuse_tripped" : "daily_fuse_80", { spentUsd: Math.round(today * 100) / 100, fuseUsd: fuse, pct: Math.round((today / fuse) * 100) });
  }
  return out;
}

/** Lee políticas, saldos y gasto (solo lectura) y guarda las alertas nuevas. Devuelve cuántas evaluó. */
export async function runScaleAlerts(service: SupabaseClient, opts: { env?: Env; now?: () => number } = {}): Promise<{ alerts: number }> {
  const now = (opts.now ?? Date.now)();
  // select("*"): tolera que fuse_daily_usd aún no exista (antes de la propuesta 20261213200000).
  const { data: policies, error } = await service.from("pi_supply_policies").select("*");
  if (error || !Array.isArray(policies)) throw new Error("SCALE_ALERTS_POLICIES_UNAVAILABLE");
  const active = (policies as ScalePolicy[]).filter((p) => p.enabled);
  const providers = active.filter((p) => p.provider !== "__global__").map((p) => p.provider);
  const { data: snaps, error: snapError } = await service.from("pi_capacity_snapshots").select("provider,available,reliability,checked_at")
    .in("provider", providers.length ? providers : ["-"]).order("checked_at", { ascending: false }).limit(500);
  if (snapError) throw new Error("SCALE_ALERTS_SNAPSHOTS_UNAVAILABLE");
  const free: Record<string, number | null> = {}, spendDay: Record<string, number | null> = {}, spendMonth: Record<string, number | null> = {};
  for (const p of active) {
    const tz = p.timezone || "America/Cancun", at = new Date(now), key = p.provider === "__global__" ? null : p.provider;
    const spend = async (start: Date) => { const r = await service.rpc("pi_supply_spend", { p_provider: key, p_start: start.toISOString() }); return r.error || r.data == null ? null : Number(r.data); };
    spendDay[p.provider] = await spend(periodStart(tz, "day", at));
    spendMonth[p.provider] = await spend(periodStart(tz, "month", at));
    if (key) { const r = await service.rpc("pi_supply_state", { p_provider: key }); const f = (r.data as { free?: unknown } | null)?.free; free[key] = r.error ? null : n(f); }
  }
  const alerts = evaluateScaleAlerts({ policies: active, free, spendDay, spendMonth, snapshots: (snaps ?? []) as ScaleSnapshot[], now, env: opts.env });
  for (const a of alerts) {
    const { error: e } = await service.from("pi_supply_alerts").upsert(a, { onConflict: "id", ignoreDuplicates: true });
    if (e) throw new Error("SCALE_ALERTS_WRITE_UNAVAILABLE");
  }
  return { alerts: alerts.length };
}
