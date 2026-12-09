/** Solo lectura, USD 0: cupo diario de llamadas del proveedor del guion. Solo conteos y fechas, nunca importes. */
import { createClient } from "@supabase/supabase-js";
async function main() {
  if (["ANTHROPIC_API_KEY", "OPENAI_API_KEY"].some(k => process.env[k])) throw new Error("Provider key present");
  const db = createClient(process.env.SUPABASE_URL!.trim(), process.env.SUPABASE_SERVICE_ROLE_KEY!.trim(), { auth: { persistSession: false, autoRefreshToken: false } });
  const { data: p } = await db.from("pi_supply_policies").select("max_daily_calls,max_concurrent,timezone").eq("provider", "anthropic").single();
  const tz = String(p?.timezone ?? "UTC");
  const now = new Date();
  const local = new Date(now.toLocaleString("en-US", { timeZone: tz }));
  const dayStart = new Date(now.getTime() - (local.getHours() * 3600 + local.getMinutes() * 60 + local.getSeconds()) * 1000);
  const { data: ops } = await db.from("pi_paid_operations").select("status,method,created_at,result_ref,supply_reconciled,committed_usd,provider_job_id").eq("provider", "anthropic").gte("created_at", dayStart.toISOString());
  const counted = (ops ?? []).filter(o => o.method !== "capacity_hold" && o.status !== "RESERVED" && !(o.status === "REFUNDED" && o.supply_reconciled && Number(o.committed_usd) === 0 && !o.provider_job_id && String(o.result_ref ?? "").startsWith("cancelled-before-submission:")));
  console.log("DAILY_CALLS", JSON.stringify({ timezone: tz, dayStartUtc: dayStart.toISOString(), todayCalls: counted.length, maxDailyCalls: p?.max_daily_calls, maxConcurrent: p?.max_concurrent, remainingToday: Math.max(0, Number(p?.max_daily_calls) - counted.length), nextResetUtc: new Date(dayStart.getTime() + 864e5).toISOString() }));
}
main().catch(e => { console.error("SUPPLY_DIAG_FAILED", e instanceof Error ? e.message : e); process.exit(1); });
