/**
 * Cuota mensual de MINUTOS de podcast (estudio) por cliente según su plan — escala 2026-12-13 (aprobado por Hans).
 * Reemplaza, para el cliente, a las cuotas DIARIAS globales compartidas: cada cliente tiene su propio límite mensual y
 * la plataforma solo conserva un fusible diario de anomalía alto (pi_supply_policies.fuse_daily_*).
 *
 * Las cifras son PROVISIONALES (decisión de Hans) y se cambian sin desplegar código con variables de entorno:
 *   PODCAST_QUOTA_MINUTES_STARTER (30) · _PRO (120) · _BUSINESS (400) · _NO_PLAN (0) · _QA (60, piloto QA del estudio).
 * La cuenta exenta (pi_quota_exempt_users o INTERNAL_PRODUCTION_OWNER_USER_ID) no tiene cuotas ni topes DIARIOS/mensuales
 * de cliente; SÍ mantiene el tope por episodio (USD 50), los topes mensuales por proveedor y el chequeo de saldo.
 * El respaldo atómico vive en la base (disparador podcast_studio_quota, propuesta 20261213200100).
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { getPlanByPriceId, PLAN_CONFIGS, type PlanId } from "./plans";
import { isSubscriptionActive } from "./subscription";
import { isInternalProductionOwner } from "./internal-production";

type Env = Record<string, string | undefined>;
type QuotaUser = { id?: string; email_confirmed_at?: string | null } | null | undefined;

export const PODCAST_QUOTA_DEFAULTS: Record<PlanId | "no_plan" | "qa", number> = { starter: 30, pro: 120, business: 400, no_plan: 0, qa: 60 };
const ENV_NAME: Record<keyof typeof PODCAST_QUOTA_DEFAULTS, string> = {
  starter: "PODCAST_QUOTA_MINUTES_STARTER", pro: "PODCAST_QUOTA_MINUTES_PRO", business: "PODCAST_QUOTA_MINUTES_BUSINESS",
  no_plan: "PODCAST_QUOTA_MINUTES_NO_PLAN", qa: "PODCAST_QUOTA_MINUTES_QA",
};

/** Minutos al mes para una categoría (entero ≥ 0; un valor inválido en el entorno cae al predeterminado). */
export function monthlyPodcastMinutes(kind: keyof typeof PODCAST_QUOTA_DEFAULTS, env: Env = process.env): number {
  const raw = env[ENV_NAME[kind]]?.trim();
  const v = raw === undefined || raw === "" ? NaN : Number(raw);
  return Number.isInteger(v) && v >= 0 && v <= 100_000 ? v : PODCAST_QUOTA_DEFAULTS[kind];
}

/** ¿Cuenta exenta de cuotas/topes diarios? Dueño por variable de entorno o fila en pi_quota_exempt_users.
 *  Si la tabla aún no existe o la lectura falla → NO exenta (lo más estricto). */
export async function isQuotaExempt(service: Pick<SupabaseClient, "from">, user: QuotaUser, env: Env = process.env): Promise<boolean> {
  if (!user?.id) return false;
  if (isInternalProductionOwner({ id: user.id, email_confirmed_at: user.email_confirmed_at ?? undefined }, env)) return true;
  try {
    const { data, error } = await service.from("pi_quota_exempt_users").select("user_id").eq("user_id", user.id).maybeSingle();
    return !error && !!data;
  } catch { return false; }
}

/** Minutos que factura un episodio: lo prometido (target_minutes), redondeado hacia arriba a 1 decimal. */
export function billableMinutes(spec: unknown): number | null {
  const m = Number((spec as { target_minutes?: unknown } | null)?.target_minutes);
  return Number.isFinite(m) && m > 0 ? Math.ceil(m * 10) / 10 : null;
}

export function quotaMonthStartUtc(now = new Date()): string {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1)).toISOString();
}

export type PodcastQuota =
  | { exempt: true }
  | { exempt: false; limitMinutes: number; usedMinutes: number; plan: string };

/** Límite y consumo del mes (natural UTC, igual que el disparador). Lanza si no se puede leer (falla cerrado). */
export async function podcastQuotaFor(service: Pick<SupabaseClient, "from">, user: QuotaUser, opts: { qaPilot?: boolean; env?: Env; now?: Date } = {}): Promise<PodcastQuota> {
  const env = opts.env ?? process.env;
  if (!user?.id) throw new Error("QUOTA_USER");
  if (await isQuotaExempt(service, user, env)) return { exempt: true };
  const sub = await service.from("subscriptions").select("status, price_id").eq("user_id", user.id).maybeSingle();
  if (sub.error) throw new Error("QUOTA_SUBSCRIPTION");
  const row = sub.data as { status: string; price_id: string | null } | null;
  let plan: string, limit: number;
  if (row && isSubscriptionActive(row.status)) {
    const p = getPlanByPriceId(row.price_id) ?? PLAN_CONFIGS.starter;
    plan = p.name; limit = monthlyPodcastMinutes(p.id, env);
  } else if (opts.qaPilot) { plan = "Piloto QA"; limit = monthlyPodcastMinutes("qa", env); }
  else { plan = "Sin plan"; limit = monthlyPodcastMinutes("no_plan", env); }
  const since = quotaMonthStartUtc(opts.now);
  const q = (cols: string) => service.from("podcast_studio_episodes").select(cols).eq("user_id", user.id!).gte("authorized_at", since).in("status", ["authorized", "generating", "ready"]);
  let res = await q("id,spec,billable_minutes");
  // Antes de aplicar la propuesta 20261213200100 la columna no existe: se cuenta por target_minutes (misma regla).
  if (res.error && /billable_minutes|42703|PGRST204/.test(`${res.error.code ?? ""} ${res.error.message ?? ""}`)) res = await q("id,spec");
  if (res.error || !Array.isArray(res.data)) throw new Error("QUOTA_USAGE");
  const used = (res.data as unknown as { spec: unknown; billable_minutes?: number | string | null }[])
    .reduce((n, r) => n + (r.billable_minutes != null && Number.isFinite(Number(r.billable_minutes)) ? Number(r.billable_minutes) : billableMinutes(r.spec) ?? 0), 0);
  return { exempt: false, limitMinutes: limit, usedMinutes: Math.round(used * 10) / 10, plan };
}

/** Mensaje para el cliente cuando su plan no alcanza (sin prometer nada que no exista). */
export function quotaExceededMessage(q: { limitMinutes: number; usedMinutes: number; plan: string }, minutes: number): string {
  const left = Math.max(0, Math.round((q.limitMinutes - q.usedMinutes) * 10) / 10);
  return q.limitMinutes <= 0
    ? `Tu plan (${q.plan}) no incluye minutos de podcast del estudio. No se hizo ningún cargo.`
    : `Este episodio usa ${minutes} min y a tu plan (${q.plan}) le quedan ${left} de ${q.limitMinutes} min este mes. Acórtalo o espera al próximo mes; no se hizo ningún cargo.`;
}
