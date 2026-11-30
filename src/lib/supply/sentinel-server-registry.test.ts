import test from "node:test";
import assert from "node:assert/strict";
import { readResourceSentinel } from "./sentinel-server";

const now = Date.parse("2026-11-30T15:00:00Z");
const iso = (ms: number) => new Date(now + ms).toISOString();
/** Cliente simulado de solo lectura: registra las tablas consultadas y puede fallar en el registro. */
function db(opts: { registry?: Record<string, unknown>[]; registryError?: boolean; snapshots?: Record<string, unknown>[] }) {
  const tables: Record<string, Record<string, unknown>[]> = {
    pi_supply_policies: [{ provider: "__global__", max_concurrent: 2 }, { provider: "anthropic", unit: "usd", unit_cost_usd: 1, enabled: true, timezone: "UTC" }],
    pi_capacity_snapshots: opts.snapshots ?? [], pi_paid_operations: [], pi_supply_job_reservations: [], pi_balance_registry: opts.registry ?? [],
  };
  const seen: string[] = [];
  return { seen, client: { from(table: string) {
    seen.push(table); let single = false, start = 0, end = 500, provider: unknown;
    const q = { select: () => q, eq: (_c: string, v: unknown) => { provider = v; return q; }, order: () => q, limit: () => q, or: () => q,
      range: (a: number, b: number) => { start = a; end = b + 1; return q; }, maybeSingle: () => { single = true; return q; },
      then(resolve: (r: unknown) => void) {
        let data = tables[table] ?? [];
        if (provider !== undefined && (table === "pi_balance_registry" || table === "pi_capacity_snapshots")) data = data.filter(r => r.provider === provider);
        const error = table === "pi_balance_registry" && opts.registryError ? { message: "relation \"pi_balance_registry\" does not exist" } : null;
        return Promise.resolve({ data: error ? null : single ? data[0] ?? null : data.slice(start, end), count: data.length, error }).then(resolve);
      } };
    return q;
  }, async rpc(name: string) {
    assert.ok(["pi_worker_supply_slots", "pi_supply_state"].includes(name), "solo lecturas");
    return name === "pi_supply_state" ? { data: { level: "GREEN", reason: "ok" }, error: null } : { data: { configured: true, active: 0 }, error: null };
  } } };
}
const manualRow = { provider: "anthropic", amount: "28.23", currency: "USD", origin: "manual_observation", credit_kind: "prepaid", observed_at: iso(-60_000), recorded_by: "hans", expires_at: iso(3_600_000), provider_health: null, evidence_ref: null };

test("sin tabla (propuesta no aplicada): registro UNAVAILABLE y el Sentinel queda exactamente como antes", async () => {
  const before = await readResourceSentinel(db({ registry: [] }).client as never, now);
  const missing = await readResourceSentinel(db({ registryError: true }).client as never, now);
  assert.deepEqual(missing.balanceRegistry, { state: "UNAVAILABLE" });
  assert.deepEqual(missing.sentinel.accounts, before.sentinel.accounts);
  assert.equal(missing.sentinel.accounts[0]!.balanceStatus, "UNKNOWN");
});

test("con tabla: la observación manual llega como ESTIMATED (nunca REAL) y el resumen no lleva montos", async () => {
  const { client, seen } = db({ registry: [manualRow] });
  const out = await readResourceSentinel(client as never, now);
  const a = out.sentinel.accounts.find(x => x.providers.includes("anthropic"))!;
  assert.equal(a.balanceStatus, "ESTIMATED");
  assert.equal(a.available, null);
  assert.notEqual(a.operationalLevel, "GREEN");
  assert.equal(out.balanceRegistry.state, "READ");
  assert.doesNotMatch(JSON.stringify(out.balanceRegistry), /28\\.23|hans/);
  assert.equal(seen.filter(t => t === "pi_balance_registry").length, 4, "una lectura acotada por proveedor");
});

test("con tabla: una fila api_confirmed escrita a mano no convierte el saldo en REAL", async () => {
  const forged = { ...manualRow, origin: "api_confirmed", evidence_ref: "trust me", provider_health: "OK", observed_at: iso(-10_000) };
  const out = await readResourceSentinel(db({ registry: [forged] }).client as never, now);
  const a = out.sentinel.accounts.find(x => x.providers.includes("anthropic"))!;
  assert.notEqual(a.balanceStatus, "REAL");
  assert.equal(a.available, null);
});
