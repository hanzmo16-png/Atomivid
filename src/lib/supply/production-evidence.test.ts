import { test } from "node:test";
import assert from "node:assert/strict";
import { readProductionEvidence } from "./production-evidence";

type Err = { code: string } | null;
function db(opts: { rpcErrors?: Record<string, Err>; state?: unknown; tables?: Record<string, Err>; policies?: unknown[] | null; policyError?: boolean }) {
  const calls: string[] = [];
  return {
    calls,
    db: {
      rpc: async (fn: string) => {
        calls.push(`rpc:${fn}`);
        const error = opts.rpcErrors?.[fn] ?? null;
        return { data: error ? null : fn === "pi_supply_state" ? (opts.state ?? null) : fn === "pi_studio_call_counts" ? { active: 0, today: 0 } : [], error };
      },
      from: (table: string) => ({
        select: () => {
          calls.push(`select:${table}`);
          return {
            limit: async (n: number) => { calls.push(`limit:${n}`); return { data: [], error: opts.tables?.[table] ?? null }; },
            in: async () => ({ data: opts.policyError ? null : (opts.policies ?? []), error: opts.policyError ? { code: "x" } : null }),
          };
        },
      }),
    } as never,
  };
}

const READ_ONLY_RPCS = new Set(["rpc:pi_audio_supply_usage", "rpc:pi_studio_call_counts", "rpc:pi_supply_state"]);
const funded = (provider: string) => ({ provider, enabled: true, daily_cap_usd: 2, monthly_cap_usd: 20, evidence: "owner" });

test("contratos instalados y presupuestos con fondos → PRESENT/true, solo vocabulario cerrado", async () => {
  const { db: d, calls } = db({ policies: [funded("__global__"), funded("elevenlabs"), funded("heygen")],
    state: { level: "OK", activeCalls: 0, todayCalls: 3, studioActiveCalls: 0, studioTodayCalls: 1 } });
  const e = await readProductionEvidence(d);
  assert.deepEqual(e, { audioContract: "PRESENT", balanceRegistryTable: "PRESENT", cronBudgetTable: "PRESENT", globalPolicyFunded: true,
    elevenlabsPolicyFunded: true, heygenPolicyFunded: true, studioContract: "PRESENT", studioInSharedState: "PRESENT" });
  assert.ok(calls.every(c => READ_ONLY_RPCS.has(c) || c.startsWith("select:") || c === "limit:0"), "solo lecturas");
  assert.ok(calls.includes("limit:0"), "GET con limit(0), nunca HEAD (que oculta el 404 de una tabla inexistente)");
  assert.doesNotMatch(JSON.stringify(e), /\d/, "sin importes ni contadores");
});

test("función o tablas ausentes → ABSENT; política sin fondos o sin evidencia → false; error de lectura → UNKNOWN", async () => {
  const { db: d } = db({ rpcErrors: { pi_audio_supply_usage: { code: "PGRST202" }, pi_studio_call_counts: { code: "42883" } },
    state: { level: "OK", activeCalls: 0, todayCalls: 0 },
    tables: { pi_balance_registry: { code: "PGRST205" }, pi_supply_cron_budget_events: { code: "42P01" } },
    policies: [{ provider: "__global__", enabled: true, daily_cap_usd: 0, monthly_cap_usd: 50, evidence: "x" }, { provider: "elevenlabs", enabled: true, daily_cap_usd: 1, monthly_cap_usd: 1, evidence: " " }] });
  assert.deepEqual(await readProductionEvidence(d), { audioContract: "ABSENT", balanceRegistryTable: "ABSENT", cronBudgetTable: "ABSENT", globalPolicyFunded: false,
    elevenlabsPolicyFunded: false, heygenPolicyFunded: false, studioContract: "ABSENT", studioInSharedState: "ABSENT" });
  const { db: u } = db({ rpcErrors: { pi_audio_supply_usage: { code: "57014" }, pi_studio_call_counts: { code: "57014" }, pi_supply_state: { code: "500" } },
    tables: { pi_balance_registry: { code: "500" } }, policyError: true });
  const e = await readProductionEvidence(u);
  assert.equal(e.audioContract, "UNKNOWN"); assert.equal(e.balanceRegistryTable, "UNKNOWN"); assert.equal(e.globalPolicyFunded, "UNKNOWN");
  assert.equal(e.studioContract, "UNKNOWN"); assert.equal(e.studioInSharedState, "UNKNOWN"); assert.equal(e.heygenPolicyFunded, "UNKNOWN");
});

test("estado sin política (sin activeCalls) no se interpreta como contrato ausente", async () => {
  const { db: d } = db({ state: { level: "UNKNOWN", reason: "no_policy" } });
  assert.equal((await readProductionEvidence(d)).studioInSharedState, "UNKNOWN");
});
