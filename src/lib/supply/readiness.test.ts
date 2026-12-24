import { test } from "node:test";
import assert from "node:assert/strict";
import type { SupabaseClient } from "@supabase/supabase-js";
import { ensureJobSupplyReady, periodStart } from "./readiness";
import { jobSupplyDemands } from "./job";
import { getFeatureFlags } from "@/lib/video/feature-flags";

const NOW = Date.parse("2026-10-07T14:40:00Z");
const BILLING = new Set(["https://api.elevenlabs.io/v1/user/subscription", "https://api.dev.runwayml.com/v1/organization"]);
type StoreRow = Record<string, unknown>;
type Snap = StoreRow & { provider: string; available: number | null; reliability: string; checked_at: string };

/** In-memory supply store. pi_supply_state applies the production freshness rule:
 * provider_api readings older than 5 minutes (or unverified) are UNKNOWN; manual_entry does not expire. */
function fakeSupply(snaps: Snap[], opts: { spentToday?: Record<string, number>; todayCalls?: Record<string, number>; policyPatch?: Record<string, StoreRow>; exempt?: string[] } = {}) {
  const policies = [
    { provider: "__global__", enabled: true, unit: "usd", unit_cost_usd: 0, daily_cap_usd: 40, monthly_cap_usd: 300, timezone: "America/Cancun", evidence: "owner-funded" },
    { provider: "elevenlabs", enabled: true, unit: "character", unit_cost_usd: 0.0002, daily_cap_usd: 20, monthly_cap_usd: 150, max_daily_calls: 14, timezone: "America/Cancun" },
    { provider: "openai", enabled: true, unit: "usd", unit_cost_usd: 1, daily_cap_usd: 20, monthly_cap_usd: 150, timezone: "America/Cancun" },
    { provider: "runway", enabled: true, unit: "credit", unit_cost_usd: 0.01, daily_cap_usd: 20, monthly_cap_usd: 150, timezone: "America/Cancun" },
  ].map(p => ({ ...p, ...(opts.policyPatch?.[p.provider] ?? {}) }));
  const exemptRows = (opts.exempt ?? []).map(user_id => ({ user_id }));
  const writes: string[] = [];
  const alerts: StoreRow[] = [];
  const service = {
    snaps, writes,
    from(table: string) {
      if (!["pi_supply_policies", "pi_capacity_snapshots", "pi_supply_alerts", "pi_quota_exempt_users"].includes(table)) throw new Error(`unexpected supply table ${table}`);
      let columns = "*", maximum = Infinity, ordering: { key: string; ascending: boolean } | null = null;
      const filters: ((row: StoreRow) => boolean)[] = [];
      const chain = {
        select(value = "*") { columns = value; return chain; },
        in(key: string, values: unknown[]) { filters.push(row => values.includes(row[key])); return chain; },
        eq(key: string, value: unknown) { filters.push(row => row[key] === value); return chain; },
        order(key: string, options?: { ascending?: boolean }) { ordering = { key, ascending: options?.ascending ?? true }; return chain; },
        limit(value: number) { maximum = value; return chain; },
        async insert(row: Snap) { writes.push(`${table}:${row.provider}`); if (table === "pi_capacity_snapshots") snaps.push({ ...row }); return { data: null, error: null }; },
        async upsert(row: StoreRow) { if (!alerts.some(existing => existing.id === row.id)) alerts.push({ created_at: new Date(NOW).toISOString(), ...row }); return { data: null, error: null }; },
        async maybeSingle() { return { data: exemptRows.find(row => filters.every(filter => filter(row))) ?? null, error: null }; },
        then(resolve: (value: { data: StoreRow[]; error: null }) => unknown) {
          const source: StoreRow[] = table === "pi_supply_policies" ? policies : table === "pi_capacity_snapshots" ? snaps : table === "pi_supply_alerts" ? alerts : [];
          const selected = source.filter(row => filters.every(filter => filter(row)));
          if (ordering) { const { key, ascending } = ordering; selected.sort((a, b) => String(a[key]).localeCompare(String(b[key])) * (ascending ? 1 : -1)); }
          const data = selected.slice(0, maximum).map(row => columns === "*" ? { ...row } : Object.fromEntries(columns.split(",").map(key => [key, row[key]])));
          return Promise.resolve({ data, error: null }).then(resolve);
        },
      };
      return chain;
    },
    async rpc(name: string, args: { p_provider: string | null }) {
      if (name === "pi_supply_spend") return { data: args.p_provider ? (opts.spentToday?.[args.p_provider] ?? 0) : Object.values(opts.spentToday ?? {}).reduce((a, b) => a + b, 0), error: null };
      if (name === "pi_supply_state") {
        const s = snaps.filter(x => x.provider === args.p_provider).sort((a, b) => b.checked_at.localeCompare(a.checked_at))[0];
        const fresh = s && s.available !== null && (s.reliability === "manual_entry" || (s.reliability === "provider_api" && Date.parse(s.checked_at) >= NOW - 300_000));
        if (!fresh) return { data: { level: "UNKNOWN", reason: "balance unverified or stale", free: null }, error: null };
        return { data: { level: s.available! > 0 ? "GREEN" : "RED", reason: "fresh", free: s.available, todayCalls: opts.todayCalls?.[args.p_provider!] ?? 0 }, error: null };
      }
      throw new Error(`unexpected rpc ${name}`);
    },
  };
  return service;
}
function billingFetch(responses: Record<string, unknown>, calls: string[] = [], down = false) {
  return (async (url: string, init?: RequestInit) => {
    calls.push(`${init?.method ?? "GET"} ${url}`);
    assert.ok(BILLING.has(url), `only billing endpoints may be read, got ${url}`);
    if (down) throw new Error("network down");
    return new Response(JSON.stringify(responses[url]), { status: 200, headers: { "content-type": "application/json" } });
  }) as unknown as typeof fetch;
}
const env = { ELEVENLABS_API_KEY: "k", RUNWAY_API_KEY: "k" };
const at = (minutesAgo: number) => new Date(NOW - minutesAgo * 60_000).toISOString();
const GUCCI_ROW = { mode: "long_form", script_json: { beats: [{ narration: "x".repeat(5164) }] },
  long_form_production_plan: { providers: { voice: "elevenlabs", image: "openai", aiVideo: "runway" }, allocation: { maxAiImageGenerations: 40, maxAiVideoClips: 1, maxGenerativeUsd: 2.5 }, aiImageCount: 39, aiVideoClipCount: 1, estimatedProviderCostUsd: 3.5328, estimatedVoiceCostUsd: 1.0328 } };
const gucciDemands = () => jobSupplyDemands(GUCCI_ROW as never, "elevenlabs", { musicProvider: "curated-library" } as never);
const BALANCES = { "https://api.elevenlabs.io/v1/user/subscription": { character_limit: 63002, character_count: 45546 }, "https://api.dev.runwayml.com/v1/organization": { creditBalance: 5250 } };

// Production regression: the web app enables global premium flags, but the Reel
// worker only renders stock footage (and optional images), never AI video clips.
test("stock Reel uses the same supply envelope on web and worker, without requiring unused Runway", async () => {
  const row = { mode: "visual", script_json: { segments: [{ text: "hola mundo" }] }, recorded_audio_path: null, long_form_production_plan: null };
  const flags = { ...getFeatureFlags(), imageGenerationEnabled: false, visualDirectorEnabled: false,
    musicProvider: "curated-library" as const, premiumClipsEnabled: true, videoProvider: "runway" as const };
  const demands = jobSupplyDemands(row, "elevenlabs", flags);
  assert.deepEqual(demands, jobSupplyDemands(row, "elevenlabs", { ...flags, premiumClipsEnabled: false, videoProvider: "fixture" }));
  assert.deepEqual(demands.map(d => [d.provider, d.units]), [["elevenlabs", 20]], "voice still includes its pacing correction");
  const calls: string[] = [];
  const s = fakeSupply([{ provider: "elevenlabs", available: 17456, reliability: "provider_api", checked_at: at(358) },
    { provider: "runway", available: 4800, reliability: "provider_api", checked_at: at(358) }]);
  const r = await ensureJobSupplyReady(s as unknown as SupabaseClient, demands, {
    env: { ELEVENLABS_API_KEY: "k" }, fetchImpl: billingFetch(BALANCES, calls), now: () => NOW,
  });
  assert.equal(r.ready, true, JSON.stringify(r));
  assert.deepEqual(calls, ["GET https://api.elevenlabs.io/v1/user/subscription"]);
  assert.deepEqual(s.writes, ["pi_capacity_snapshots:elevenlabs"]);

  const unavailableVoice = await ensureJobSupplyReady(fakeSupply([]) as unknown as SupabaseClient, demands, { env: {}, now: () => NOW });
  assert.equal(unavailableVoice.ready, false);
  assert.equal(unavailableVoice.failure?.provider, "elevenlabs", "a used provider remains mandatory");
});

test("confirmed long-form AI video still requires verified Runway even with fresh voice and image balances", async () => {
  const s = fakeSupply([{ provider: "elevenlabs", available: 17456, reliability: "provider_api", checked_at: at(1) },
    { provider: "openai", available: 12.97, reliability: "manual_entry", checked_at: at(1) }]);
  const r = await ensureJobSupplyReady(s as unknown as SupabaseClient, gucciDemands(), { env: {}, now: () => NOW });
  assert.equal(r.ready, false);
  assert.deepEqual(r.failure, { provider: "runway", reason: "supplier balance unavailable" });
});

test("A: fresh readings with enough capacity are ready without any refresh", async () => {
  const calls: string[] = [];
  const s = fakeSupply([{ provider: "elevenlabs", available: 17456, reliability: "provider_api", checked_at: at(1) }, { provider: "openai", available: 12.97, reliability: "manual_entry", checked_at: at(2000) },
    { provider: "runway", available: 5250, reliability: "provider_api", checked_at: at(2) }]);
  const r = await ensureJobSupplyReady(s as unknown as SupabaseClient, gucciDemands(), { env, fetchImpl: billingFetch(BALANCES, calls), now: () => NOW });
  assert.equal(r.ready, true);
  assert.deepEqual(calls, []);
});

test("B and G: stale readings (the real Gucci state) are refreshed just in time and the whole plan becomes ready, without reserving", async () => {
  const calls: string[] = [];
  const s = fakeSupply([{ provider: "elevenlabs", available: 17456, reliability: "provider_api", checked_at: at(358) }, { provider: "openai", available: 12.97, reliability: "manual_entry", checked_at: at(2000) },
    { provider: "runway", available: 5250, reliability: "provider_api", checked_at: at(358) }]);
  const r = await ensureJobSupplyReady(s as unknown as SupabaseClient, gucciDemands(), { env, fetchImpl: billingFetch(BALANCES, calls), now: () => NOW });
  assert.equal(r.ready, true, JSON.stringify(r));
  assert.deepEqual(r.providers.map(p => [p.provider, p.refreshed]), [["elevenlabs", true], ["openai", false], ["runway", true]]);
  assert.deepEqual(calls.sort(), ["GET https://api.dev.runwayml.com/v1/organization", "GET https://api.elevenlabs.io/v1/user/subscription"]);
  assert.deepEqual(s.writes.sort(), ["pi_capacity_snapshots:elevenlabs", "pi_capacity_snapshots:runway"], "only snapshots are written; no reservation, no request change");
});

test("C: stale reading refreshed but without enough capacity → blocked before any spend", async () => {
  const s = fakeSupply([{ provider: "elevenlabs", available: 17456, reliability: "provider_api", checked_at: at(358) }, { provider: "openai", available: 12.97, reliability: "manual_entry", checked_at: at(2000) },
    { provider: "runway", available: 5250, reliability: "provider_api", checked_at: at(358) }]);
  const low = { ...BALANCES, "https://api.elevenlabs.io/v1/user/subscription": { character_limit: 63002, character_count: 60000 } };
  const r = await ensureJobSupplyReady(s as unknown as SupabaseClient, gucciDemands(), { env, fetchImpl: billingFetch(low), now: () => NOW });
  assert.equal(r.ready, false);
  assert.deepEqual(r.failure, { provider: "elevenlabs", reason: "supplier balance unavailable" });
});

test("D: billing API down or no credential → fail closed, UNKNOWN never becomes ready", async () => {
  for (const variant of ["down", "no-credential"] as const) {
    const s = fakeSupply([{ provider: "elevenlabs", available: 17456, reliability: "provider_api", checked_at: at(358) }, { provider: "openai", available: 12.97, reliability: "manual_entry", checked_at: at(2000) },
      { provider: "runway", available: 5250, reliability: "provider_api", checked_at: at(358) }]);
    const r = await ensureJobSupplyReady(s as unknown as SupabaseClient, gucciDemands(), {
      env: variant === "no-credential" ? {} : env, fetchImpl: billingFetch(BALANCES, [], variant === "down"), now: () => NOW });
    assert.equal(r.ready, false, variant);
    assert.equal(r.failure?.reason, "supplier balance unavailable");
  }
});

test("E: concurrent productions coalesce billing reads, independently check readiness and never reserve", async () => {
  const s = fakeSupply([{ provider: "elevenlabs", available: 17456, reliability: "provider_api", checked_at: at(358) }, { provider: "openai", available: 12.97, reliability: "manual_entry", checked_at: at(2000) },
    { provider: "runway", available: 5250, reliability: "provider_api", checked_at: at(358) }]);
  const [a, b] = await Promise.all([1, 2].map(() => ensureJobSupplyReady(s as unknown as SupabaseClient, gucciDemands(), { env, fetchImpl: billingFetch(BALANCES), now: () => NOW })));
  assert.equal(a.ready && b.ready, true);
  assert.ok(s.writes.every(w => w.startsWith("pi_capacity_snapshots:")), "readiness only records observations; reservations stay in the atomic SQL function");
});

test("caps: a provider or global ceiling that would be exceeded blocks before reserving", async () => {
  const fresh = () => [{ provider: "elevenlabs", available: 17456, reliability: "provider_api", checked_at: at(1) }, { provider: "openai", available: 12.97, reliability: "manual_entry", checked_at: at(2000) },
    { provider: "runway", available: 5250, reliability: "provider_api", checked_at: at(1) }];
  const provider = await ensureJobSupplyReady(fakeSupply(fresh(), { spentToday: { openai: 18 } }) as unknown as SupabaseClient, gucciDemands(), { env, now: () => NOW });
  assert.deepEqual(provider.failure, { provider: "openai", reason: "provider funded spend ceiling" });
  const global = await ensureJobSupplyReady(fakeSupply(fresh(), { spentToday: { anthropic: 19, heygen: 19 } }) as unknown as SupabaseClient, gucciDemands(), { env, now: () => NOW });
  assert.deepEqual(global.failure, { provider: "production", reason: "global funded spend ceiling" });
});

test("F: refresh mode off (preflight before the click) reports stale providers without writing or calling anything", async () => {
  const calls: string[] = [];
  const s = fakeSupply([{ provider: "elevenlabs", available: 17456, reliability: "provider_api", checked_at: at(358) }, { provider: "openai", available: 12.97, reliability: "manual_entry", checked_at: at(2000) },
    { provider: "runway", available: 5250, reliability: "provider_api", checked_at: at(358) }]);
  const r = await ensureJobSupplyReady(s as unknown as SupabaseClient, gucciDemands(), { refresh: false, env, fetchImpl: billingFetch(BALANCES, calls), now: () => NOW });
  assert.equal(r.ready, false);
  assert.deepEqual(calls, []); assert.deepEqual(s.writes, []);
});

test("period starts follow the policy timezone", () => {
  assert.equal(periodStart("America/Cancun", "day", new Date("2026-10-07T03:00:00Z")).toISOString(), "2026-10-06T05:00:00.000Z");
  assert.equal(periodStart("America/Cancun", "month", new Date("2026-10-07T14:40:00Z")).toISOString(), "2026-10-01T05:00:00.000Z");
});

// P2 real 2026-10-28: 8 voice calls earlier that day + 14 turns > 14/day. The episode paid 6 turns and failed at the
// 7th (STUDIO_CAP: daily request quota). With the call count in the demand it is refused before the first charge.
test("daily call quota: a job that would run out of calls halfway is refused before its first charge", async () => {
  const fresh = [{ provider: "elevenlabs", available: 100000, reliability: "provider_api", checked_at: at(1) }];
  const demand = { provider: "elevenlabs", unit: "character" as const, units: 9000, usd: 0.9 };
  const busy = fakeSupply(structuredClone(fresh), { todayCalls: { elevenlabs: 8 } }) as unknown as SupabaseClient;
  const refused = await ensureJobSupplyReady(busy, [{ ...demand, calls: 14 }], { refresh: false, now: () => NOW });
  assert.deepEqual(refused.failure, { provider: "elevenlabs", reason: "daily request quota" });
  const fits = await ensureJobSupplyReady(busy, [{ ...demand, calls: 6 }], { refresh: false, now: () => NOW });
  assert.equal(fits.ready, true, "8 + 6 = 14 calls fit a quota of 14");
  const noCount = await ensureJobSupplyReady(busy, [demand], { refresh: false, now: () => NOW });
  assert.equal(noCount.ready, true, "jobs that do not state their calls keep the previous rule");
});

// Escala 2026-12-13 (aprobado por Hans): el tope diario pasa a ser un fusible de anomalía alto, la cuenta exenta (dueño) no
// tiene topes DIARIOS, y los topes mensuales y el saldo siguen aplicando a todos. Misma regla que pi_supply_daily_refusal.
test("escala: fusible diario reemplaza la cuota heredada; dueño exento de topes diarios pero no del mensual ni del saldo", async () => {
  const fresh = () => [{ provider: "elevenlabs", available: 100000, reliability: "provider_api", checked_at: at(1) }];
  const demand = { provider: "elevenlabs", unit: "character" as const, units: 9000, usd: 0.9, calls: 14 };
  const OWNER = "d2064950-7a95-4208-8dfb-d93b470d141d";
  const legacy = fakeSupply(fresh(), { todayCalls: { elevenlabs: 8 }, exempt: [OWNER] }) as unknown as SupabaseClient;
  assert.deepEqual((await ensureJobSupplyReady(legacy, [demand], { refresh: false, now: () => NOW })).failure, { provider: "elevenlabs", reason: "daily request quota" }, "sin fusible: regla de siempre");
  assert.equal((await ensureJobSupplyReady(legacy, [demand], { refresh: false, now: () => NOW, ownerId: "otro" })).ready, false, "otra cuenta no exenta");
  assert.equal((await ensureJobSupplyReady(legacy, [demand], { refresh: false, now: () => NOW, ownerId: OWNER })).ready, true, "dueño: sin cuota diaria de llamadas");
  const fused = fakeSupply(fresh(), { todayCalls: { elevenlabs: 8 }, spentToday: { elevenlabs: 19.5 }, policyPatch: { elevenlabs: { fuse_daily_usd: "60", fuse_daily_calls: 3000 }, __global__: { fuse_daily_usd: 150 } } }) as unknown as SupabaseClient;
  assert.equal((await ensureJobSupplyReady(fused, [demand], { refresh: false, now: () => NOW })).ready, true, "con fusible: 19.5 + 0.9 > 20 heredado ya no bloquea, ni 8 + 14 > 14 llamadas");
  const tripped = fakeSupply(fresh(), { spentToday: { elevenlabs: 59.5 }, policyPatch: { elevenlabs: { fuse_daily_usd: 60 }, __global__: { fuse_daily_usd: 150 } } }) as unknown as SupabaseClient;
  assert.deepEqual((await ensureJobSupplyReady(tripped, [demand], { refresh: false, now: () => NOW })).failure, { provider: "elevenlabs", reason: "daily anomaly fuse" });
  const gTripped = fakeSupply(fresh(), { spentToday: { elevenlabs: 1, heygen: 149.5 }, policyPatch: { elevenlabs: { fuse_daily_usd: 60, fuse_daily_calls: 3000 }, __global__: { fuse_daily_usd: 150, monthly_cap_usd: 10000 } } }) as unknown as SupabaseClient;
  assert.deepEqual((await ensureJobSupplyReady(gTripped, [demand], { refresh: false, now: () => NOW })).failure, { provider: "production", reason: "global daily anomaly fuse" });
  const monthly = fakeSupply(fresh(), { spentToday: { elevenlabs: 149.5 }, exempt: [OWNER] }) as unknown as SupabaseClient;
  assert.deepEqual((await ensureJobSupplyReady(monthly, [demand], { refresh: false, now: () => NOW, ownerId: OWNER })).failure, { provider: "elevenlabs", reason: "provider funded spend ceiling" }, "dueño: el tope MENSUAL sigue");
  const poor = fakeSupply([{ provider: "elevenlabs", available: 5000, reliability: "provider_api", checked_at: at(1) }], { exempt: [OWNER] }) as unknown as SupabaseClient;
  assert.deepEqual((await ensureJobSupplyReady(poor, [demand], { refresh: false, now: () => NOW, ownerId: OWNER })).failure, { provider: "elevenlabs", reason: "supplier balance unavailable" }, "dueño: el saldo sigue");
});

test("escala: margen de saldo al lanzar (SUPPLY_LAUNCH_BALANCE_MARGIN_PCT), 0 por defecto", async () => {
  const s = () => fakeSupply([{ provider: "elevenlabs", available: 10000, reliability: "provider_api", checked_at: at(1) }]) as unknown as SupabaseClient;
  const demand = { provider: "elevenlabs", unit: "character" as const, units: 9000, usd: 0.9 };
  assert.equal((await ensureJobSupplyReady(s(), [demand], { refresh: false, now: () => NOW, env: {} })).ready, true);
  assert.deepEqual((await ensureJobSupplyReady(s(), [demand], { refresh: false, now: () => NOW, env: { SUPPLY_LAUNCH_BALANCE_MARGIN_PCT: "20" } })).failure, { provider: "elevenlabs", reason: "supplier balance unavailable" }, "9000 × 1.2 > 10000");
});
