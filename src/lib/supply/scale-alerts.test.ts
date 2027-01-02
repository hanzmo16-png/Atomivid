import { test } from "node:test";
import assert from "node:assert/strict";
import { evaluateScaleAlerts, runScaleAlerts, type ScalePolicy } from "./scale-alerts";

const NOW = Date.parse("2026-12-13T22:00:00Z");
const P = (o: Partial<ScalePolicy> & { provider: string }): ScalePolicy => ({ enabled: true, unit: "usd", monthly_cap_usd: 150, timezone: "America/Cancun", ...o });

test("alertas de escala: saldo manual vencido, saldo libre bajo, 80 % del mes y del fusible", () => {
  const a = evaluateScaleAlerts({ now: NOW, env: {},
    policies: [P({ provider: "anthropic" }), P({ provider: "heygen", fuse_daily_usd: 100 }), P({ provider: "recraft", monthly_cap_usd: 50, fuse_daily_usd: 40 }), P({ provider: "__global__", monthly_cap_usd: 300 }), P({ provider: "luma", enabled: false })],
    free: { anthropic: 40, heygen: 12.5, recraft: 30 }, spendDay: { anthropic: 1, heygen: 85, recraft: 40.2, __global__: 130 }, spendMonth: { anthropic: 10, heygen: 90, recraft: 41, __global__: 250 },
    snapshots: [{ provider: "anthropic", available: 40, reliability: "manual_entry", checked_at: "2026-12-01T00:00:00Z" }, { provider: "heygen", available: 12.5, reliability: "provider_api", checked_at: "2026-12-13T21:59:00Z" }] });
  const got = a.map((x) => `${x.provider}:${x.payload.reason}:${x.level}`).sort();
  assert.deepEqual(got, ["__global__:monthly_cap_80:YELLOW", "anthropic:manual_balance_stale:YELLOW", "heygen:daily_fuse_80:YELLOW", "heygen:low_free_balance:YELLOW", "recraft:daily_fuse_tripped:RED", "recraft:monthly_cap_80:YELLOW"]);
  assert.ok(a.every((x) => x.id.endsWith(":2026-12-13")), "un id por día: no se repite en el mismo día");
});

test("alertas de escala: sin datos no inventa; umbrales configurables; créditos convertidos a USD", () => {
  assert.deepEqual(evaluateScaleAlerts({ now: NOW, env: {}, policies: [P({ provider: "openai" })], free: { openai: null }, spendDay: {}, spendMonth: { openai: null }, snapshots: [] }), []);
  const env = { SUPPLY_ALERT_MIN_FREE_USD: "60" };
  const r = evaluateScaleAlerts({ now: NOW, env, policies: [P({ provider: "runway", unit: "credit", unit_cost_usd: 0.01 })], free: { runway: 5000 }, spendDay: {}, spendMonth: {}, snapshots: [] });
  assert.deepEqual(r.map((x) => x.payload.freeUsd), [50]);
  assert.deepEqual(evaluateScaleAlerts({ now: NOW, env: {}, policies: [P({ provider: "elevenlabs", unit: "character" })], free: { elevenlabs: 10 }, spendDay: {}, spendMonth: {}, snapshots: [] }), [], "caracteres: sin conversión a USD no se alerta por saldo (ya lo hace monitorSupply)");
});

test("runScaleAlerts: solo lee y guarda en pi_supply_alerts (idempotente por id)", async () => {
  const writes: { table: string; row: { id: string } }[] = [];
  const chain = (table: string, data: unknown) => { const c: Record<string, unknown> = { select: () => c, in: () => c, order: () => c, limit: () => c,
    upsert: async (row: { id: string }, o: { ignoreDuplicates: boolean }) => { assert.equal(o.ignoreDuplicates, true); writes.push({ table, row }); return { error: null }; },
    then: (res: (v: unknown) => unknown) => Promise.resolve({ data, error: null }).then(res) }; return c; };
  const service = {
    from: (t: string) => chain(t, t === "pi_supply_policies" ? [P({ provider: "recraft", monthly_cap_usd: 50, fuse_daily_usd: 40 })] : []),
    rpc: async (fn: string) => ({ data: fn === "pi_supply_spend" ? 41 : { free: 100 }, error: null }),
  } as never;
  assert.deepEqual(await runScaleAlerts(service, { env: {}, now: () => NOW }), { alerts: 2 });
  assert.deepEqual(writes.map((w) => w.table + ":" + w.row.id).sort(), ["pi_supply_alerts:scale:daily_fuse_tripped:recraft:2026-12-13", "pi_supply_alerts:scale:monthly_cap_80:recraft:2026-12-13"]);
});
