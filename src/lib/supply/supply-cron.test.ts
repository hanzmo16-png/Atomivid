import test from "node:test";
import assert from "node:assert/strict";
import { runSupplyCron, supplyCronEnabled } from "./supply-cron";
import { sumEstimatedUsd, worstCaseUsdForDuration, type CronBudgetEntry, type CronBudgetStore } from "./cron-budget";

function memoryStore(seed: CronBudgetEntry[] = []): CronBudgetStore & { rows: CronBudgetEntry[] } {
  const rows = [...seed];
  let chain: Promise<unknown> = Promise.resolve();
  const locked = <T>(fn: () => T | Promise<T>): Promise<T> => {
    const run = chain.then(fn, fn);
    chain = run.then(() => undefined, () => undefined);
    return run;
  };
  return {
    rows,
    async listMonth() { return [...rows]; },
    async append(_month, entry) { rows.push(entry); return true; },
    async tryDebit({ budgetUsd, entry }) {
      return locked(() => {
        const spent = sumEstimatedUsd(rows);
        if (spent === null) return { admit: false as const, reason: "BUDGET_UNVERIFIED" as const, spentUsd: null };
        if (!Number.isFinite(budgetUsd) || budgetUsd - spent < entry.estimatedUsd) {
          return { admit: false as const, reason: "BUDGET_STOPPED" as const, spentUsd: spent };
        }
        rows.push(entry);
        return { admit: true as const, id: rows.length - 1, spentUsd: spent + entry.estimatedUsd };
      });
    },
    async finalizeDebit(id, outcome, durationMs) {
      if (typeof id !== "number" || !rows[id]) return false;
      rows[id] = { ...rows[id], outcome, durationMs };
      return true;
    },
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

test("a failed debit never calls monitor, even if a later append would succeed", async () => {
  let monitor = 0;
  const store: CronBudgetStore = {
    async listMonth() { return []; },
    async append() { return true; },
    async tryDebit() { throw new Error("debit unavailable"); },
  };
  const result = await runSupplyCron({
    env: { SUPPLY_CRON_ENABLED: "true" },
    budget: store,
    monitor: async () => { monitor++; return { states: [{ provider: "openai" }], pendingAlerts: 0 }; },
  });
  assert.deepEqual(result, { outcome: "BUDGET_UNVERIFIED" });
  assert.equal(monitor, 0);
});

test("the worst-case debit is persisted before monitor; a later record is not what stops the next tick", async () => {
  const store = memoryStore();
  const unit = worstCaseUsdForDuration(1);
  const first = await runSupplyCron({
    env: { SUPPLY_CRON_ENABLED: "true" },
    budget: store,
    nowMs: Date.parse("2026-11-29T19:00:00Z"),
    monitor: async () => ({ states: [{ provider: "elevenlabs" }], pendingAlerts: 0 }),
  });
  assert.equal(first.outcome, "OBSERVED");
  assert.equal(store.rows.length, 1, "one debit, not a debit plus a post-monitor append");
  assert.equal(store.rows[0].estimatedUsd, unit);

  // Cap just above one tick: a second invocation must stop even if finalize never wrote OBSERVED.
  const tight = memoryStore([{ ...store.rows[0], outcome: "DEBITED" }]);
  let monitor = 0;
  const second = await runSupplyCron({
    env: { SUPPLY_CRON_ENABLED: "true", SUPPLY_CRON_MONTHLY_BUDGET_USD: String(unit * 1.1) },
    budget: tight,
    nowMs: Date.parse("2026-11-29T19:01:00Z"),
    monitor: async () => { monitor++; return { states: [], pendingAlerts: 0 }; },
  });
  assert.equal(second.outcome, "BUDGET_STOPPED");
  assert.equal(monitor, 0);
  assert.equal(tight.rows.length, 1);
});

test("two concurrent ticks against a 1.1-tick cap admit only one and call monitor once", async () => {
  const store = memoryStore();
  const unit = worstCaseUsdForDuration(1);
  let monitor = 0;
  const env = { SUPPLY_CRON_ENABLED: "true", SUPPLY_CRON_MONTHLY_BUDGET_USD: String(unit * 1.1) };
  const tick = () => runSupplyCron({
    env,
    budget: store,
    nowMs: Date.parse("2026-11-29T19:00:00Z"),
    monitor: async () => { monitor++; return { states: [{ provider: "elevenlabs" }], pendingAlerts: 0 }; },
  });
  const [a, b] = await Promise.all([tick(), tick()]);
  const outcomes = [a.outcome, b.outcome].sort();
  assert.deepEqual(outcomes, ["BUDGET_STOPPED", "OBSERVED"]);
  assert.equal(monitor, 1);
  assert.equal(store.rows.length, 1);
  assert.equal(store.rows[0].estimatedUsd, unit);
});
