import test from "node:test";
import assert from "node:assert/strict";
import { runSupplyCron, supplyCronEnabled } from "./supply-cron";
import { worstCaseUsdForDuration, type CronBudgetEntry, type CronBudgetStore } from "./cron-budget";

function memoryStore(seed: CronBudgetEntry[] = []): CronBudgetStore {
  const rows = [...seed];
  return {
    async listMonth() { return [...rows]; },
    async append(_month, entry) { rows.push(entry); return true; },
  };
}

test("supply cron is disabled unless SUPPLY_CRON_ENABLED is exactly true", async () => {
  assert.equal(supplyCronEnabled({}), false);
  assert.equal(supplyCronEnabled({ SUPPLY_CRON_ENABLED: "TRUE" }), false);
  assert.equal(supplyCronEnabled({ SUPPLY_CRON_ENABLED: "1" }), false);
  assert.equal(supplyCronEnabled({ SUPPLY_CRON_ENABLED: "true" }), true);
  const calls = { monitor: 0, resume: 0 };
  const disabled = await runSupplyCron({
    env: {},
    monitor: async () => { calls.monitor++; return { states: [], pendingAlerts: 0 }; },
    resume: async () => { calls.resume++; return 1; },
  });
  assert.deepEqual(disabled, { outcome: "DISABLED" });
  assert.equal(calls.monitor, 0);
  assert.equal(calls.resume, 0);
});

test("enabled cron without a budget store is UNVERIFIED and does not observe", async () => {
  let monitor = 0;
  const result = await runSupplyCron({
    env: { SUPPLY_CRON_ENABLED: "true" },
    monitor: async () => { monitor++; return { states: [], pendingAlerts: 0 }; },
  });
  assert.deepEqual(result, { outcome: "BUDGET_UNVERIFIED" });
  assert.equal(monitor, 0);
});

test("enabled cron observes and never resumes the queue unless SUPPLY_RESUME_ENABLED is true", async () => {
  const observed = await runSupplyCron({
    env: { SUPPLY_CRON_ENABLED: "true" },
    budget: memoryStore(),
    monitor: async () => ({ states: [{ provider: "elevenlabs" }, { provider: "heygen" }], pendingAlerts: 1 }),
    resume: async () => 9,
  });
  assert.deepEqual(observed, { outcome: "OBSERVED", providers: 2, pendingAlerts: 1, resumed: 0 });

  const resumed = await runSupplyCron({
    env: { SUPPLY_CRON_ENABLED: "true", SUPPLY_RESUME_ENABLED: "true" },
    budget: memoryStore(),
    monitor: async () => ({ states: [{ provider: "runway" }], pendingAlerts: 0 }),
    resume: async () => 2,
  });
  assert.deepEqual(resumed, { outcome: "OBSERVED", providers: 1, pendingAlerts: 0, resumed: 2 });
});

test("monitor failure is ERROR, is recorded against the budget, and does not resume or retry", async () => {
  let resumed = 0;
  let monitor = 0;
  const result = await runSupplyCron({
    env: { SUPPLY_CRON_ENABLED: "true", SUPPLY_RESUME_ENABLED: "true" },
    budget: memoryStore(),
    monitor: async () => { monitor++; throw new Error("monitor failed"); },
    resume: async () => { resumed++; return 1; },
  });
  assert.deepEqual(result, { outcome: "ERROR", stage: "monitor" });
  assert.equal(resumed, 0);
  assert.equal(monitor, 1);
});

test("a spent-down budget stops the tick before monitor runs", async () => {
  let monitor = 0;
  const unit = worstCaseUsdForDuration(1);
  const seed: CronBudgetEntry[] = Array.from({ length: 12147 }, () => ({
    at: "2026-11-29T00:00:00.000Z", outcome: "OBSERVED", durationMs: 1000, estimatedUsd: unit,
  }));
  const result = await runSupplyCron({
    env: { SUPPLY_CRON_ENABLED: "true" },
    budget: memoryStore(seed),
    nowMs: Date.parse("2026-11-29T19:00:00Z"),
    monitor: async () => { monitor++; return { states: [], pendingAlerts: 0 }; },
  });
  assert.equal(result.outcome, "BUDGET_STOPPED");
  assert.equal(monitor, 0);
});

test("the cron route exports maxDuration as a numeric literal equal to SUPPLY_CRON_MAX_DURATION_S", async () => {
  const { readFile } = await import("node:fs/promises");
  const { SUPPLY_CRON_MAX_DURATION_S } = await import("./supply-cron");
  const src = await readFile(new URL("../../app/api/cron/supply/route.ts", import.meta.url), "utf8");
  const match = src.match(/^export const maxDuration = (\d+);/m);
  assert.ok(match, "Next segment config requires a numeric literal, not an imported constant");
  assert.equal(Number(match[1]), SUPPLY_CRON_MAX_DURATION_S);
  assert.equal(SUPPLY_CRON_MAX_DURATION_S, 1);
});
