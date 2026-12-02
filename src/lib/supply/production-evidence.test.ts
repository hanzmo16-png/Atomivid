import { test } from "node:test";
import assert from "node:assert/strict";
import { readProductionEvidence } from "./production-evidence";

function db(opts: { rpcError?: { code: string } | null; tables?: Record<string, { code: string } | null>; policies?: unknown[] | null; policyError?: boolean }) {
  const calls: string[] = [];
  return {
    calls,
    db: {
      rpc: async (fn: string) => { calls.push(`rpc:${fn}`); return { error: opts.rpcError ?? null }; },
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

test("contrato de Audio instalado y presupuesto con fondos → PRESENT/true, solo vocabulario cerrado", async () => {
  const { db: d, calls } = db({ policies: [
    { provider: "__global__", enabled: true, daily_cap_usd: 5, monthly_cap_usd: 50, evidence: "owner" },
    { provider: "elevenlabs", enabled: true, daily_cap_usd: 2, monthly_cap_usd: 20, evidence: "owner" },
  ] });
  const e = await readProductionEvidence(d);
  assert.deepEqual(e, { audioContract: "PRESENT", balanceRegistryTable: "PRESENT", cronBudgetTable: "PRESENT", globalPolicyFunded: true, elevenlabsPolicyFunded: true });
  assert.ok(calls.every(c => c.startsWith("rpc:pi_audio_supply_usage") || c.startsWith("select:") || c === "limit:0"), "solo lecturas");
  assert.ok(calls.includes("limit:0"), "GET con limit(0), nunca HEAD (que oculta el 404 de una tabla inexistente)");
  assert.doesNotMatch(JSON.stringify(e), /\d/, "sin importes");
});

test("función o tablas ausentes → ABSENT; política sin fondos o sin evidencia → false; error de lectura → UNKNOWN", async () => {
  const { db: d } = db({ rpcError: { code: "PGRST202" }, tables: { pi_balance_registry: { code: "PGRST205" }, pi_supply_cron_budget_events: { code: "42P01" } },
    policies: [{ provider: "__global__", enabled: true, daily_cap_usd: 0, monthly_cap_usd: 50, evidence: "x" }, { provider: "elevenlabs", enabled: true, daily_cap_usd: 1, monthly_cap_usd: 1, evidence: " " }] });
  assert.deepEqual(await readProductionEvidence(d), { audioContract: "ABSENT", balanceRegistryTable: "ABSENT", cronBudgetTable: "ABSENT", globalPolicyFunded: false, elevenlabsPolicyFunded: false });
  const { db: u } = db({ rpcError: { code: "57014" }, tables: { pi_balance_registry: { code: "500" } }, policyError: true });
  const e = await readProductionEvidence(u);
  assert.equal(e.audioContract, "UNKNOWN"); assert.equal(e.balanceRegistryTable, "UNKNOWN"); assert.equal(e.globalPolicyFunded, "UNKNOWN");
});
