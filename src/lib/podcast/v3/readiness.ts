/**
 * Podcast 3.0 — verificación previa de proveedores con la MISMA regla de producción que el resto de Atomicvid
 * (`ensureJobSupplyReady`: saldo verificado del proveedor, tope diario/mensual por proveedor y tope global).
 * Si un proveedor que el episodio necesita no está listo, no se empieza: ningún cargo.
 *
 * `pi_supply_spend` YA incluye el libro del estudio (podcast_studio_operations), así que la demanda es solo lo que este
 * episodio va a gastar. (Escala 2026-12-13, duplicado D1: sumar además «lo gastado por el estudio en 24 h» contaba dos
 * veces el gasto del día; el parámetro `_legacySpent` se ignora y queda solo por compatibilidad.)
 */
import type { JobSupplyDemand } from "@/lib/supply/job";
import type { ProviderNeeds } from "./pipeline";

export type StudioSpend24h = { elevenlabs?: number; heygen?: number; recraft?: number };
const r4 = (n: number) => Math.round(n * 1e4) / 1e4;

// eslint-disable-next-line @typescript-eslint/no-unused-vars -- firma conservada por compatibilidad (ver arriba)
export function studioSupplyDemands(needs: ProviderNeeds, _legacySpent?: StudioSpend24h): JobSupplyDemand[] {
  const out: JobSupplyDemand[] = [];
  const calls = (n: number | undefined) => (n !== undefined && n > 0 ? { calls: n } : {});
  if (needs.ttsChars > 0) out.push({ provider: "elevenlabs", unit: "character", units: needs.ttsChars, usd: r4(Math.max(needs.ttsUsd, 0.0001)), ...calls(needs.ttsCalls) });
  if (needs.avatarUsd > 0) out.push({ provider: "heygen", unit: "usd", units: r4(needs.avatarUsd), usd: r4(needs.avatarUsd), ...calls(needs.avatarCalls) });
  // Ilustraciones (Recraft vía fal.ai): saldo verificado, topes diarios/mensuales y cuota de llamadas, como el resto.
  if (needs.imagesUsd > 0) out.push({ provider: "recraft", unit: "usd", units: r4(needs.imagesUsd), usd: r4(needs.imagesUsd), ...calls(needs.imagesCalls) });
  return out;
}

/** Gasto de imágenes sin generador conectado (p. ej. la estimación pide ilustraciones y no hay adaptador): se bloquea. */
export function unsupportedSpend(needs: ProviderNeeds, hasGenerator = true): string | null {
  return needs.imagesUsd > 0 && !hasGenerator ? "Ilustraciones de pago: el generador de imágenes del estudio no está conectado." : null;
}

/** Suma lo comprometido por el estudio (liquidado al costo real; reservado/incierto al reservado) por proveedor. */
export function studioSpendByProvider(rows: { provider: string; state: string; reserved_usd: number | string; actual_usd: number | string | null }[]): StudioSpend24h {
  const out: Record<string, number> = {};
  for (const r of rows) {
    if (r.state === "released") continue;
    const usd = r.state === "settled" ? Number(r.actual_usd ?? r.reserved_usd) : Number(r.reserved_usd);
    if (Number.isFinite(usd)) out[r.provider] = r4((out[r.provider] ?? 0) + usd);
  }
  return out as StudioSpend24h;
}

/**
 * ¿Puede Recraft producir hoy? Misma regla que Long Form (recraftProductionBlocker: política configurada y activada,
 * saldo de fal.ai verificable, no en rojo). Solo lectura. Un error al consultar también bloquea (falla cerrado).
 */
export async function studioRecraftBlocker(service: Pick<import("@supabase/supabase-js").SupabaseClient, "rpc">, env: Record<string, string | undefined> = process.env): Promise<string | null> {
  const { recraftProductionBlocker } = await import("@/lib/video/long-form/recraft-readiness");
  try { return await recraftProductionBlocker(service, env); } catch { return "no se pudo comprobar el estado de Recraft"; }
}

const PROVIDER_NAME: Record<string, string> = { elevenlabs: "ElevenLabs (voz)", heygen: "HeyGen (avatar)", recraft: "Recraft (ilustraciones)", production: "Atomicvid" };
const REASON: Record<string, string> = {
  "supplier balance unavailable": "no se pudo verificar un saldo suficiente",
  "supplier unconfigured": "no tiene límites de gasto configurados",
  "daily request quota": "alcanzó su cuota diaria de llamadas",
  "daily anomaly fuse": "activó su fusible de seguridad de gasto diario (protección contra consumos anómalos)",
  "global daily anomaly fuse": "se activó el fusible de seguridad de gasto diario de la plataforma",
  "daily request quota unavailable": "no se pudo leer su cuota diaria",
  "provider funded spend ceiling": "alcanzaría su tope de gasto diario o mensual",
  "spend unavailable": "no se pudo leer el gasto acumulado",
  "global funded spend ceiling": "se alcanzaría el tope de gasto global diario o mensual",
  "funded global budget unconfigured": "el presupuesto global no está configurado",
  "supply policies unavailable": "no se pudieron leer las políticas de gasto",
};
/** Motivo de bloqueo previo legible (ProviderNotReadyError lo guarda en el episodio y se ve en «Tus episodios»). */
export function readinessMessage(failure: { provider: string; reason: string } | undefined): string {
  const who = PROVIDER_NAME[failure?.provider ?? ""] ?? failure?.provider ?? "un proveedor";
  const why = REASON[failure?.reason ?? ""] ?? failure?.reason ?? "no está disponible";
  return `${who}: ${why}.`;
}

/**
 * HeyGen hoy (solo lectura, la misma regla que el control de producción): llamadas y USD que quedan bajo la política
 * interna del día (`pi_supply_policies`: max_daily_calls y daily_cap_usd) y saldo verificado del monedero del proveedor.
 * La «cuota diaria» que bloqueaba episodios largos es esta política INTERNA, no un límite de HeyGen. No se sube.
 */
export type HeygenToday = { maxDailyCalls: number; callsUsedToday: number; callsLeft: number; dailyCapUsd: number; spentTodayUsd: number; usdLeft: number; walletUsd: number | null; timezone: string;
  /** Escala 2026-12-13: los límites del día son el fusible de anomalía (fuse_daily_*) en vez del tope heredado. */
  fuse?: boolean;
  /** Cuenta exenta de topes diarios (dueño): solo cuenta el saldo verificado del monedero. */
  exempt?: boolean };
export async function heygenToday(service: Pick<import("@supabase/supabase-js").SupabaseClient, "rpc" | "from">, opts: { exempt?: boolean } = {}): Promise<HeygenToday | null> {
  try {
    // select("*"): tolera que las columnas fuse_daily_* aún no existan (antes de la propuesta 20261213200000).
    const { data: p } = await service.from("pi_supply_policies").select("*").eq("provider", "heygen").maybeSingle();
    if (!p || !p.enabled) return null;
    const fuseUsd = p.fuse_daily_usd == null ? null : Number(p.fuse_daily_usd), fuseCalls = p.fuse_daily_calls == null ? null : Number(p.fuse_daily_calls);
    const tz = String(p.timezone || "UTC");
    const dayStart = startOfDayIn(tz, new Date());
    // Llamadas de hoy con la MISMA regla que la base (pi_supply_state.todayCalls): si la lectura está vencida se refresca
    // (GET gratuito). Respaldo si aun así no la da: libro general sin reservas ni retenciones + TODAS las filas del estudio.
    const state = async () => (await service.rpc("pi_supply_state", { p_provider: "heygen" })).data as { todayCalls?: unknown; level?: string; reason?: string } | null;
    let st = await state();
    if (st && st.todayCalls === undefined && st.level === "UNKNOWN") { const { refreshProviderSnapshot } = await import("@/lib/supply/monitor"); await refreshProviderSnapshot(service as never, "heygen").catch(() => false); st = await state(); }
    const [{ data: ops }, { data: studio }, { data: spent }, { data: snap }] = await Promise.all([
      service.from("pi_paid_operations").select("status").eq("provider", "heygen").gte("created_at", dayStart.toISOString()).neq("status", "RESERVED").neq("method", "capacity_hold"),
      service.from("podcast_studio_operations").select("state").eq("provider", "heygen").gte("created_at", dayStart.toISOString()),
      service.rpc("pi_supply_spend", { p_provider: "heygen", p_start: dayStart.toISOString() }),
      service.from("pi_capacity_snapshots").select("available,reliability").eq("provider", "heygen").order("checked_at", { ascending: false }).limit(1),
    ]);
    const fromState = Number(st?.todayCalls);
    const used = Number.isFinite(fromState) ? fromState : (ops?.length ?? 0) + (studio?.length ?? 0);
    const fuse = fuseUsd !== null && Number.isFinite(fuseUsd);
    const max = fuse ? (fuseCalls !== null && Number.isFinite(fuseCalls) ? fuseCalls : Number(p.max_daily_calls)) : Number(p.max_daily_calls);
    const cap = fuse ? fuseUsd! : Number(p.daily_cap_usd), spentUsd = Number(spent ?? 0);
    if (!Number.isFinite(max) || !Number.isFinite(cap) || !Number.isFinite(spentUsd)) return null;
    const s = (snap as { available: number | string | null; reliability: string }[] | null)?.[0];
    return { maxDailyCalls: max, callsUsedToday: used, callsLeft: Math.max(0, max - used), dailyCapUsd: cap, spentTodayUsd: r4(spentUsd), usdLeft: r4(Math.max(0, cap - spentUsd)),
      walletUsd: s && s.reliability === "provider_api" && s.available !== null ? Number(s.available) : null, timezone: tz, fuse, exempt: opts.exempt === true };
  } catch { return null; }
}
/** Inicio del día en una zona horaria IANA (para contar llamadas y gasto «de hoy» como la política). */
export function startOfDayIn(tz: string, now: Date): Date {
  const offsetAt = (t: Date) => {
    const parts = Object.fromEntries(new Intl.DateTimeFormat("en-US", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23" })
      .formatToParts(t).map((x) => [x.type, x.value]));
    return { parts, offset: Date.UTC(+parts.year, +parts.month - 1, +parts.day, +parts.hour, +parts.minute, +parts.second) - Math.floor(t.getTime() / 1000) * 1000 };
  };
  const { parts, offset } = offsetAt(now);
  const midnightLocal = Date.UTC(+parts.year, +parts.month - 1, +parts.day);
  // El desfase de la medianoche (no el de «ahora»): correcto también los días de cambio de horario.
  const guess = new Date(midnightLocal - offset);
  return new Date(midnightLocal - offsetAt(guess).offset);
}

/** ¿Cabe el avatar del plan en lo que HeyGen permite hoy? null = cabe (o no hay avatar). */
export function heygenShortfall(plan: { clips: number; usd: number }, today: HeygenToday | null): string | null {
  if (plan.clips <= 0 || !today) return null;
  // Cuenta exenta (dueño): sin límites diarios; el saldo verificado de HeyGen sí aplica (abajo).
  if (today.exempt) return today.walletUsd !== null && plan.usd > today.walletUsd ? `El saldo verificado de HeyGen (USD ${today.walletUsd.toFixed(2)}) no cubre el avatar de este plan (USD ${plan.usd.toFixed(2)}).` : null;
  if (today.fuse && plan.clips > today.callsLeft) return `HeyGen alcanzó hoy el fusible de seguridad de la plataforma (${today.callsLeft} de ${today.maxDailyCalls} llamadas libres) y este plan necesita ${plan.clips} clips de avatar. Intenta mañana o baja los minutos de avatar; no se hizo ningún cargo.`;
  if (today.fuse && plan.usd > today.usdLeft + 1e-9) return `HeyGen alcanzó hoy el fusible de seguridad de gasto de la plataforma (quedan USD ${today.usdLeft.toFixed(2)}) y el avatar de este plan cuesta USD ${plan.usd.toFixed(2)}. Intenta mañana; no se hizo ningún cargo.`;
  if (plan.clips > today.callsLeft) return `HeyGen admite hoy ${today.callsLeft} de ${today.maxDailyCalls} llamadas (política diaria de Atomicvid) y este plan necesita ${plan.clips} clips de avatar. Baja los minutos de avatar o alarga cada aparición; el resto del episodio se cubre con imágenes.`;
  if (plan.usd > today.usdLeft + 1e-9) return `HeyGen admite hoy USD ${today.usdLeft.toFixed(2)} de gasto (tope diario de USD ${today.dailyCapUsd.toFixed(2)}) y el avatar de este plan cuesta USD ${plan.usd.toFixed(2)}. Baja los minutos de avatar.`;
  if (today.walletUsd !== null && plan.usd > today.walletUsd) return `El saldo verificado de HeyGen (USD ${today.walletUsd.toFixed(2)}) no cubre el avatar de este plan (USD ${plan.usd.toFixed(2)}).`;
  return null;
}
