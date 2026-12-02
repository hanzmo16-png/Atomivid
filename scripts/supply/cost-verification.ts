/** Decisión C: verificación de límite declarado y consumo confirmado de OpenAI/Anthropic (ver
 * src/lib/supply/confirmed-cost.ts). Solo lecturas. Imprime vocabulario cerrado, sin importes ni fechas. */
import { createClient } from "@supabase/supabase-js";
import { anthropicConfirmedCost, monthStartUtc, openaiConfirmedCost, publicCostVerification, verifyAgainstLimit, type ConfirmedCost, type CostProvider } from "../../src/lib/supply/confirmed-cost";

async function ledgerMonth(rpc: (fn: string, a: Record<string, unknown>) => PromiseLike<{ data: unknown; error: unknown }>, provider: CostProvider, cost: ConfirmedCost, now: Date): Promise<number | null> {
  if (cost.status !== "CONFIRMED") return null;
  // pi_supply_spend es SQL SECURITY INVOKER de solo lectura: reservas abiertas/inciertas siempre, liquidadas desde p_start.
  // Desde el INICIO DEL MES, no desde el corte del proveedor (ver confirmed-cost.ts: conservador, nunca optimista).
  const r = await rpc("pi_supply_spend", { p_provider: provider, p_start: monthStartUtc(now).toISOString() });
  const n = Number(r.data);
  return r.error || !Number.isFinite(n) || n < 0 ? null : n;
}

async function main() {
  const now = new Date();
  const url = process.env.SUPABASE_URL, key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  const service = url?.startsWith("https://") && key ? createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } }) : null;
  const rpc = service ? (fn: string, a: Record<string, unknown>) => service.rpc(fn, a) as unknown as PromiseLike<{ data: unknown; error: unknown }> : null;
  const out: Record<string, unknown> = {};
  for (const [provider, read, keyName, limitName] of [
    ["openai", openaiConfirmedCost, "OPENAI_ADMIN_KEY", "OPENAI_MONTHLY_LIMIT_USD"],
    ["anthropic", anthropicConfirmedCost, "ANTHROPIC_ADMIN_KEY", "ANTHROPIC_MONTHLY_LIMIT_USD"],
  ] as const) {
    const cost = await read(fetch, process.env[keyName], now);
    const month = rpc ? await ledgerMonth(rpc, provider, cost, now) : null;
    out[provider] = publicCostVerification(verifyAgainstLimit(provider, process.env[limitName], cost, month));
  }
  console.log(`SENTINEL_COST_VERIFICATION ${JSON.stringify(out)}`);
}
main().catch(() => { console.error("SENTINEL_COST_VERIFICATION unavailable"); });
