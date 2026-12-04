/**
 * Diagnóstico de SOLO LECTURA de Podcast Video (incidente 4-dic-2026): episodio «The Nightmare Hall», cuota de HeyGen
 * (política interna vs proveedor) y desglose del presupuesto. USD 0: solo SELECT y GET gratuitos. Sin guion ni claves.
 */
import { createClient } from "@supabase/supabase-js";
import { Client } from "pg";
import { resolveConnection } from "../lib/supabase-db";
const out = (k: string, v: unknown) => console.log(`DIAG ${k} ${typeof v === "string" ? v : JSON.stringify(v)}`);
async function main() {
  const service = createClient(process.env.SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!, { auth: { persistSession: false } });
  const conn = resolveConnection(); if (!conn) throw Error("sin conexión");
  const db = new Client({ connectionString: conn.connectionString, ssl: { rejectUnauthorized: false } }); await db.connect();
  const q = async (sql: string, a: unknown[] = []) => (await db.query(sql, a)).rows;
  try {
    const eps = await q(`select id, user_id, title, mode, status, estimated_usd, authorized_usd, authorized_at, run_started_at, progress, error, cost_usd, created_at, updated_at,
      jsonb_object_keys_list from (select *, (select array_agg(k) from jsonb_object_keys(coalesce(spec,'{}'::jsonb)) k) jsonb_object_keys_list from public.podcast_studio_episodes
      where title ilike '%nightmare%' or title ilike '%pesadilla%' or spec->>'topic' ilike '%nightmare%' or spec->>'script' ilike '%nightmare hall%' order by updated_at desc limit 10) x`);
    out("recentStudio", await q(`select id, user_id, left(title,60) title, mode, status, estimated_usd, authorized_usd, left(coalesce(error,''),300) error, (spec->>'target_minutes') minutes, jsonb_array_length(coalesce(spec->'participants','[]'::jsonb)) people, (select string_agg(p->>'name', ' + ') from jsonb_array_elements(coalesce(spec->'participants','[]'::jsonb)) p) names, created_at, updated_at, archived_at from public.podcast_studio_episodes order by updated_at desc limit 12`));
    out("recentV2", await q(`select id, left(title,60) title, status, estimated_usd, created_at from public.podcast_episodes where title ilike '%nightmare%' order by created_at desc limit 5`));
    out("episodes", eps.map(e => ({ ...e, error: e.error ? String(e.error).slice(0, 400) : null })));
    for (const e of eps.slice(0, 3)) {
      const r = (await q(`select spec, estimate from public.podcast_studio_episodes where id=$1`, [e.id]))[0];
      const spec = r.spec ?? {}; const est = r.estimate ?? {};
      const scrub = (o: Record<string, unknown>) => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, typeof v === "string" && v.length > 120 ? `<${v.length} chars>` : Array.isArray(v) ? `<array ${v.length}>` : v]));
      out(`spec:${e.id}`, scrub(spec));
      out(`estimate:${e.id}`, est);
      out(`ops:${e.id}`, await q(`select provider, op, state, count(*)::int n, sum(reserved_usd)::numeric(10,4) reserved, sum(actual_usd)::numeric(10,4) actual from public.podcast_studio_operations where episode_id=$1 group by 1,2,3 order by 1,2,3`, [e.id]));
    }
    out("heygenPolicy", await q(`select provider, enabled, unit, unit_cost_usd, baseline, max_concurrent, max_daily_calls, daily_cap_usd, monthly_cap_usd, timezone from public.pi_supply_policies where provider in ('heygen','__global__','elevenlabs','recraft')`));
    for (const p of ["heygen", "elevenlabs", "recraft"]) out(`state:${p}`, (await q(`select public.pi_supply_state($1) s`, [p]))[0].s);
    out("heygenSnapshots", await q(`select unit, available, reliability, health, status, checked_at from public.pi_capacity_snapshots where provider='heygen' order by checked_at desc limit 3`));
    out("heygenCallsLast7d", await q(`select date_trunc('day', created_at at time zone 'America/Cancun')::date d, status, count(*)::int n from public.pi_paid_operations where provider='heygen' and created_at>now()-interval '7 days' group by 1,2 order by 1,2`));
    out("studioHeygenLast7d", await q(`select date_trunc('day', created_at at time zone 'America/Cancun')::date d, state, count(*)::int n, sum(reserved_usd)::numeric(10,2) usd from public.podcast_studio_operations where provider='heygen' and created_at>now()-interval '7 days' group by 1,2 order by 1,2`));
  } finally { await db.end(); }
  try {
    const r = await fetch("https://api.heygen.com/v3/users/me", { headers: { "X-Api-Key": process.env.HEYGEN_API_KEY ?? "", accept: "application/json" }, signal: AbortSignal.timeout(10000) });
    const j = r.ok ? await r.json() as { data?: { billing_type?: string; wallet?: { remaining_balance?: number; auto_reload?: { enabled?: boolean } } } } : null;
    // Solo saldo y tipo de facturación: la respuesta trae datos personales de la cuenta que nunca se imprimen.
    out("heygenWallet", { http: r.status, billingType: j?.data?.billing_type ?? null, remainingUsd: j?.data?.wallet?.remaining_balance ?? null, autoReload: j?.data?.wallet?.auto_reload?.enabled ?? null });
  } catch (e) { out("heygenRemainingQuota", { error: (e as Error).message }); }
  void service;
}
main().catch(e => { console.log("DIAG ERROR", e instanceof Error ? e.message : String(e)); process.exit(1); });
