/**
 * Decisión C (autorizada por el propietario el 2-dic-2026): verificación de límite y consumo CONFIRMADO para
 * OpenAI y Anthropic, que no tienen API de saldo.
 *
 * Qué es y qué no es:
 * - El LÍMITE lo fija el propietario en la consola del proveedor y lo declara aquí (variable no secreta). Ninguna API
 *   pública general lo expone, así que nunca se inventa: sin declaración → UNVERIFIED.
 * - El CONSUMO CONFIRMADO lo informa la API de costos del proveedor con una clave de administración de solo lectura.
 *   Llega con retraso, así que se suma TODO el gasto del mes del ledger propio (pi_supply_spend desde el inicio del
 *   mes, que ya cuenta reservas abiertas e inciertas). Acotar el ledger al corte del proveedor no es seguro: sus filas
 *   se fechan por created_at y una operación creada antes del corte y cobrada después saldría de ambos lados (revisión
 *   independiente). Contar el mes entero cuenta dos veces lo ya confirmado: conservador, nunca optimista.
 * - Lo que el ledger no ve (scripts manuales, otras claves de la organización) solo entra con el consumo confirmado:
 *   el resultado lo declara con postCutoff = "own_ledger_only".
 * - El resultado es un MARGEN BAJO EL LÍMITE («límite − consumo confirmado − ledger posterior»), clase
 *   LIMIT_MINUS_CONFIRMED_COST. No es un saldo de monedero: nunca REAL, nunca GREEN por sí solo.
 *
 * USD 0: solo lecturas GET de facturación. Sin generación ni escritura.
 */

export type CostProvider = "openai" | "anthropic";
export type ConfirmedCost =
  | { provider: CostProvider; status: "CONFIRMED"; source: "openai_organization_costs" | "anthropic_cost_analytics"; usd: number; completeThrough: Date }
  | { provider: CostProvider; status: "UNAVAILABLE"; reason: "NO_ADMIN_KEY" | "HTTP_ERROR" | "SHAPE_UNVERIFIED" | "NETWORK" | "TOO_MANY_PAGES" };

export type CostVerification = {
  provider: CostProvider;
  kind: "LIMIT_MINUS_CONFIRMED_COST";
  /** El gasto posterior al corte del proveedor solo se conoce por el ledger propio. */
  postCutoff: "own_ledger_only";
  /** VERIFIED_HEADROOM: margen > 0 con límite declarado y consumo confirmado. EXHAUSTED: margen ≤ 0. */
  status: "VERIFIED_HEADROOM" | "EXHAUSTED" | "UNVERIFIED";
  reason?: "LIMIT_NOT_DECLARED" | "LIMIT_INVALID" | "LEDGER_UNAVAILABLE" | Extract<ConfirmedCost, { status: "UNAVAILABLE" }>["reason"];
  /** Solo para almacenamiento privado; nunca se imprime en un log público. */
  private?: { limitUsd: number; confirmedUsd: number; ledgerMonthUsd: number; headroomUsd: number; completeThrough: string };
};

const MAX_PAGES = 20;
const finite = (n: unknown): n is number => typeof n === "number" && Number.isFinite(n);

export function monthStartUtc(now: Date): Date {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
}

/** Anthropic Usage and Cost Analytics (beta `analytics-usage-cost-2026-08-24`), GET /v1/organizations/analytics/cost.
 * `amount` es una cadena decimal en CENTAVOS (coste tras descuentos, antes de créditos); `data_refreshed_at` marca
 * hasta dónde los datos están completos (null si aún no llegó nada del rango). Sin `time_bucket_width`, cada fila
 * cubre el rango entero; se suman todas las filas de todas las páginas. */
export async function anthropicConfirmedCost(request: typeof fetch, adminKey: string | undefined, now: Date): Promise<ConfirmedCost> {
  const provider = "anthropic" as const;
  if (!adminKey?.trim()) return { provider, status: "UNAVAILABLE", reason: "NO_ADMIN_KEY" };
  const start = monthStartUtc(now);
  let cents = 0, page: string | null = null;
  let refreshed = null as Date | null;
  try {
    for (let i = 0; i < MAX_PAGES; i++) {
      const q = new URLSearchParams({ starting_at: start.toISOString(), limit: "1000" });
      if (page) q.set("page", page);
      const r = await request(`https://api.anthropic.com/v1/organizations/analytics/cost?${q}`, {
        method: "GET", redirect: "error", cache: "no-store", signal: AbortSignal.timeout(15_000),
        headers: { "x-api-key": adminKey.trim(), "anthropic-version": "2023-06-01", "anthropic-beta": "analytics-usage-cost-2026-08-24" },
      });
      if (!r.ok) return { provider, status: "UNAVAILABLE", reason: "HTTP_ERROR" };
      const body = await r.json() as { data?: unknown; has_more?: unknown; next_page?: unknown; data_refreshed_at?: unknown };
      if (!Array.isArray(body.data) || typeof body.has_more !== "boolean") return { provider, status: "UNAVAILABLE", reason: "SHAPE_UNVERIFIED" };
      for (const row of body.data as { amount?: unknown }[]) {
        const c = typeof row?.amount === "string" ? Number(row.amount) : NaN;
        if (!Number.isFinite(c) || c < 0) return { provider, status: "UNAVAILABLE", reason: "SHAPE_UNVERIFIED" };
        cents += c;
      }
      if (body.data_refreshed_at !== null && body.data_refreshed_at !== undefined) {
        const d = typeof body.data_refreshed_at === "string" ? new Date(body.data_refreshed_at) : new Date(NaN);
        if (Number.isNaN(d.getTime())) return { provider, status: "UNAVAILABLE", reason: "SHAPE_UNVERIFIED" };
        refreshed = refreshed && refreshed < d ? refreshed : d;
      }
      if (!body.has_more) {
        // Sin datos aún (refreshed null): consumo confirmado 0 hasta el inicio del mes; el ledger cubre todo el mes.
        const through = refreshed && refreshed > start ? (refreshed > now ? now : refreshed) : start;
        return { provider, status: "CONFIRMED", source: "anthropic_cost_analytics", usd: cents / 100, completeThrough: through };
      }
      if (typeof body.next_page !== "string" || !body.next_page) return { provider, status: "UNAVAILABLE", reason: "SHAPE_UNVERIFIED" };
      page = body.next_page;
    }
    return { provider, status: "UNAVAILABLE", reason: "TOO_MANY_PAGES" };
  } catch { return { provider, status: "UNAVAILABLE", reason: "NETWORK" }; }
}

/** OpenAI GET /v1/organization/costs (clave de administración), cubos diarios con `results[].amount.value` en USD.
 * El contrato no pudo contrastarse con la documentación oficial desde la sesión que escribió esto: cualquier forma
 * inesperada (moneda distinta de usd, importes no numéricos, paginación incoherente) da SHAPE_UNVERIFIED, nunca un
 * número. El último cubo puede estar incompleto: «completo hasta» = inicio del último cubo con datos, y el ledger
 * cuenta desde ahí (el solapamiento con ese cubo se cuenta dos veces: conservador). */
export async function openaiConfirmedCost(request: typeof fetch, adminKey: string | undefined, now: Date): Promise<ConfirmedCost> {
  const provider = "openai" as const;
  if (!adminKey?.trim()) return { provider, status: "UNAVAILABLE", reason: "NO_ADMIN_KEY" };
  const start = monthStartUtc(now);
  let usd = 0, lastBucketStart = start, page: string | null = null;
  try {
    for (let i = 0; i < MAX_PAGES; i++) {
      const q = new URLSearchParams({ start_time: String(Math.floor(start.getTime() / 1000)), bucket_width: "1d", limit: "31" });
      if (page) q.set("page", page);
      const r = await request(`https://api.openai.com/v1/organization/costs?${q}`, {
        method: "GET", redirect: "error", cache: "no-store", signal: AbortSignal.timeout(15_000),
        headers: { Authorization: `Bearer ${adminKey.trim()}` },
      });
      if (!r.ok) return { provider, status: "UNAVAILABLE", reason: "HTTP_ERROR" };
      const body = await r.json() as { data?: unknown; has_more?: unknown; next_page?: unknown };
      if (!Array.isArray(body.data) || typeof body.has_more !== "boolean") return { provider, status: "UNAVAILABLE", reason: "SHAPE_UNVERIFIED" };
      for (const bucket of body.data as { start_time?: unknown; results?: unknown }[]) {
        if (!finite(bucket?.start_time) || !Array.isArray(bucket.results)) return { provider, status: "UNAVAILABLE", reason: "SHAPE_UNVERIFIED" };
        for (const res of bucket.results as { amount?: { value?: unknown; currency?: unknown } }[]) {
          const v = res?.amount?.value, cur = res?.amount?.currency;
          if (!finite(v) || v < 0 || typeof cur !== "string" || cur.toLowerCase() !== "usd") return { provider, status: "UNAVAILABLE", reason: "SHAPE_UNVERIFIED" };
          usd += v;
        }
        const bs = new Date((bucket.start_time as number) * 1000);
        if (bucket.results.length > 0 && bs > lastBucketStart) lastBucketStart = bs;
      }
      if (!body.has_more) return { provider, status: "CONFIRMED", source: "openai_organization_costs", usd, completeThrough: lastBucketStart > now ? now : lastBucketStart };
      if (typeof body.next_page !== "string" || !body.next_page) return { provider, status: "UNAVAILABLE", reason: "SHAPE_UNVERIFIED" };
      page = body.next_page;
    }
    return { provider, status: "UNAVAILABLE", reason: "TOO_MANY_PAGES" };
  } catch { return { provider, status: "UNAVAILABLE", reason: "NETWORK" }; }
}

/** Límite declarado por el propietario (USD/mes), igual al configurado en la consola del proveedor. */
export function declaredMonthlyLimit(raw: string | undefined): { ok: true; usd: number } | { ok: false; reason: "LIMIT_NOT_DECLARED" | "LIMIT_INVALID" } {
  if (raw === undefined || raw.trim() === "") return { ok: false, reason: "LIMIT_NOT_DECLARED" };
  if (!/^\d+(\.\d{1,2})?$/.test(raw.trim())) return { ok: false, reason: "LIMIT_INVALID" };
  const usd = Number(raw.trim());
  return usd > 0 && usd <= 1_000_000 ? { ok: true, usd } : { ok: false, reason: "LIMIT_INVALID" };
}

/** Combina límite declarado, consumo confirmado y TODO el gasto del mes en el ledger propio (ver cabecera). */
export function verifyAgainstLimit(provider: CostProvider, limitRaw: string | undefined, cost: ConfirmedCost, ledgerMonthUsd: number | null): CostVerification {
  const base = { provider, kind: "LIMIT_MINUS_CONFIRMED_COST" as const, postCutoff: "own_ledger_only" as const };
  const limit = declaredMonthlyLimit(limitRaw);
  if (!limit.ok) return { ...base, status: "UNVERIFIED", reason: limit.reason };
  if (cost.status !== "CONFIRMED") return { ...base, status: "UNVERIFIED", reason: cost.reason };
  if (ledgerMonthUsd === null || !finite(ledgerMonthUsd) || ledgerMonthUsd < 0) return { ...base, status: "UNVERIFIED", reason: "LEDGER_UNAVAILABLE" };
  const headroomUsd = limit.usd - cost.usd - ledgerMonthUsd;
  return { ...base, status: headroomUsd > 0 ? "VERIFIED_HEADROOM" : "EXHAUSTED",
    private: { limitUsd: limit.usd, confirmedUsd: cost.usd, ledgerMonthUsd, headroomUsd, completeThrough: cost.completeThrough.toISOString() } };
}

/** Versión publicable (log público de Actions): solo vocabulario cerrado, sin importes ni fechas. */
export function publicCostVerification(v: CostVerification): { status: CostVerification["status"]; reason?: string; postCutoff: "own_ledger_only" } {
  return v.reason ? { status: v.status, reason: v.reason, postCutoff: v.postCutoff } : { status: v.status, postCutoff: v.postCutoff };
}
