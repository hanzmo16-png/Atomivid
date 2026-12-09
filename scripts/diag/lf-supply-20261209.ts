/** Solo lectura, USD 0: estado del proveedor del guion (Anthropic) y acceso de la cuenta de los trabajos fallidos.
 * Imprime estados, booleanos y porcentajes; nunca importes ni datos personales. */
import { createClient } from "@supabase/supabase-js";
import { canAccessLongFormBeta } from "../../src/lib/video/long-form/private-access";
import { isInternalProductionOwner } from "../../src/lib/billing/internal-production";
async function main() {
  if (["ANTHROPIC_API_KEY", "OPENAI_API_KEY"].some(k => process.env[k])) throw new Error("Provider key present");
  const db = createClient(process.env.SUPABASE_URL!.trim(), process.env.SUPABASE_SERVICE_ROLE_KEY!.trim(), { auth: { persistSession: false, autoRefreshToken: false } });
  const { data: pol } = await db.from("pi_supply_policies").select("*").in("provider", ["anthropic", "__global__"]);
  for (const p of pol ?? []) console.log("POLICY", JSON.stringify({ provider: p.provider, enabled: p.enabled, dailyCapSet: Number(p.daily_cap_usd) > 0, monthlyCapSet: Number(p.monthly_cap_usd) > 0, maxConcurrent: p.max_concurrent, maxDailyCalls: p.max_daily_calls, updatedAt: p.updated_at }));
  const { data: snaps } = await db.from("pi_capacity_snapshots").select("provider,unit,status,health,reliability,derived_estimate,checked_at,available,reserved,pending").eq("provider", "anthropic").order("checked_at", { ascending: false }).limit(1);
  for (const s of snaps ?? []) console.log("CAPACITY", JSON.stringify({ unit: s.unit, status: s.status, health: s.health, reliability: s.reliability, derived: s.derived_estimate, checkedAt: s.checked_at, ageHours: Math.round((Date.now() - Date.parse(s.checked_at)) / 36e5), availablePositive: Number(s.available) > 0, reservedPct: Number(s.available) > 0 ? Math.round(100 * (Number(s.reserved) + Number(s.pending)) / Number(s.available)) : null }));
  const pa = (pol ?? []).find(p => p.provider === "anthropic");
  const day = new Date(); day.setUTCHours(0, 0, 0, 0); const month = new Date(Date.UTC(day.getUTCFullYear(), day.getUTCMonth(), 1));
  const { data: ops } = await db.from("pi_paid_operations").select("status,committed_usd,reserved_usd,created_at").eq("provider", "anthropic").gte("created_at", month.toISOString());
  const sum = (since: Date) => (ops ?? []).filter(o => Date.parse(o.created_at) >= since.getTime()).reduce((s, o) => s + Number(o.committed_usd ?? 0), 0);
  const open = (ops ?? []).filter(o => ["RESERVED", "SUBMITTED", "PROVIDER_JOB_RECORDED", "RECONCILIATION_REQUIRED"].includes(o.status)).length;
  if (pa) console.log("HEADROOM", JSON.stringify({ dailyUsedPct: Number(pa.daily_cap_usd) > 0 ? Math.round(100 * sum(day) / Number(pa.daily_cap_usd)) : null, monthlyUsedPct: Number(pa.monthly_cap_usd) > 0 ? Math.round(100 * sum(month) / Number(pa.monthly_cap_usd)) : null,
    dailyRoomCoversCeiling: Number(pa.daily_cap_usd) - sum(day) >= 6.91, monthlyRoomCoversCeiling: Number(pa.monthly_cap_usd) - sum(month) >= 6.91, openOperations: open }));
  const { data: jobs } = await db.from("documentary_script_jobs").select("user_id").eq("status", "failed").gte("updated_at", "2026-12-08T00:00:00Z").limit(1);
  if (jobs?.[0]) { const { data: u } = await db.auth.admin.getUserById(jobs[0].user_id); console.log("OWNER", JSON.stringify({ longFormBeta: canAccessLongFormBeta(u?.user), internalOwner: isInternalProductionOwner(u?.user), emailConfirmed: Boolean(u?.user?.email_confirmed_at) })); }
}
main().catch(e => { console.error("SUPPLY_DIAG_FAILED", e instanceof Error ? e.message : e); process.exit(1); });
