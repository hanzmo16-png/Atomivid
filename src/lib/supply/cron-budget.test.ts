import test from "node:test";
import assert from "node:assert/strict";
import {
  admitCronBudget,
  conservativeEstimateUsd,
  INVOCATION_USD,
  monthlyBudgetUsd,
  recordCronBudget,
  debitCronBudget,
  sumEstimatedUsd,
  SUPPLY_CRON_MONTHLY_BUDGET_USD,
  utcMonth,
  worstCaseUsdForDuration,
  type CronBudgetEntry,
  type CronBudgetStore,
} from "./cron-budget";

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
  };
}

test("env may only lower the USD 1 monthly cap", () => {
  assert.equal(monthlyBudgetUsd({}), 1);
  assert.equal(monthlyBudgetUsd({ SUPPLY_CRON_MONTHLY_BUDGET_USD: "0.5" }), 0.5);
  assert.equal(monthlyBudgetUsd({ SUPPLY_CRON_MONTHLY_BUDGET_USD: "2" }), 1);
  assert.equal(monthlyBudgetUsd({ SUPPLY_CRON_MONTHLY_BUDGET_USD: "0" }), 1);
  assert.equal(monthlyBudgetUsd({ SUPPLY_CRON_MONTHLY_BUDGET_USD: "nope" }), 1);
  assert.equal(SUPPLY_CRON_MONTHLY_BUDGET_USD, 1);
});

test("worst-case 1 s at gru1 4 GB is about 0.000082 USD and 8928 such ticks stay under USD 1", () => {
  const one = worstCaseUsdForDuration(1);
  assert.ok(one > INVOCATION_USD);
  assert.ok(Math.abs(one - 0.000082322) < 1e-9, `got ${one}`);
  const month = 8928 * one;
  assert.ok(month < 1, `8928 ticks would be ${month}`);
  assert.ok(month > 0.7 && month < 0.74, `expected ≈ 0.73, got ${month}`);
  const two = worstCaseUsdForDuration(2);
  assert.ok(8928 * two > 1, "2 s worst case must exceed USD 1");
});

test("estimates never under-count: 1 ms still bills 1 s; 1001 ms bills 2 s, capped at maxDuration", () => {
  assert.equal(conservativeEstimateUsd(1, 1), worstCaseUsdForDuration(1));
  assert.equal(conservativeEstimateUsd(1000, 2), worstCaseUsdForDuration(1));
  assert.equal(conservativeEstimateUsd(1001, 2), worstCaseUsdForDuration(2));
  assert.equal(conservativeEstimateUsd(8000, 1), worstCaseUsdForDuration(1));
});

test("admits while a conservative next tick still fits, then stops, and never calls the store a third way", async () => {
  const now = Date.parse("2026-11-29T19:00:00Z");
  const unit = worstCaseUsdForDuration(1);
  const almost = memoryStore(Array.from({ length: 10 }, () => ({
    at: "2026-11-29T00:00:00.000Z", outcome: "OBSERVED", durationMs: 800, estimatedUsd: unit,
  })));
  const open = await admitCronBudget({ nowMs: now, store: almost, maxDurationS: 1 });
  assert.equal(open.admit, true);
  if (open.admit) assert.ok(open.remainingUsd > unit || Math.abs(open.remainingUsd - (1 - 10 * unit)) < 1e-12);

  const full = memoryStore(Array.from({ length: 12147 }, () => ({
    at: "2026-11-29T00:00:00.000Z", outcome: "OBSERVED", durationMs: 1000, estimatedUsd: unit,
  })));
  const stopped = await admitCronBudget({ nowMs: now, store: full, maxDurationS: 1 });
  assert.deepEqual({ admit: stopped.admit, reason: stopped.admit ? null : stopped.reason }, { admit: false, reason: "BUDGET_STOPPED" });
});

test("a missing or corrupt store fails closed and does not admit", async () => {
  const now = Date.parse("2026-11-29T19:00:00Z");
  const unverified = await admitCronBudget({
    nowMs: now,
    store: { async listMonth() { return null; }, async append() { return true; }, async tryDebit() { return { admit: false as const, reason: "BUDGET_UNVERIFIED" as const, spentUsd: null }; } },
  });
  assert.equal(unverified.admit, false);
  if (!unverified.admit) assert.equal(unverified.reason, "BUDGET_UNVERIFIED");

  const thrown = await admitCronBudget({
    nowMs: now,
    store: { async listMonth() { throw new Error("db"); }, async append() { return true; }, async tryDebit() { return { admit: false as const, reason: "BUDGET_UNVERIFIED" as const, spentUsd: null }; } },
  });
  assert.equal(thrown.admit, false);
  if (!thrown.admit) assert.equal(thrown.reason, "BUDGET_UNVERIFIED");

  const bad = await admitCronBudget({
    nowMs: now,
    store: memoryStore([{ at: "x", outcome: "OBSERVED", durationMs: 1, estimatedUsd: Number.NaN }]),
  });
  assert.equal(bad.admit, false);
  if (!bad.admit) assert.equal(bad.reason, "BUDGET_UNVERIFIED");
});

test("month keys are UTC and recording a tick is append-only", async () => {
  assert.equal(utcMonth(Date.parse("2026-12-01T00:00:00Z")), "2026-12");
  assert.equal(utcMonth(Date.parse("2026-11-30T23:59:59Z")), "2026-11");
  const store = memoryStore();
  const ok = await recordCronBudget({ nowMs: Date.parse("2026-11-29T19:00:00Z"), store, outcome: "OBSERVED", durationMs: 40, maxDurationS: 1 });
  assert.equal(ok, true);
  assert.equal(store.rows.length, 1);
  assert.equal(store.rows[0].estimatedUsd, worstCaseUsdForDuration(1));
  assert.equal(store.rows[0].outcome, "OBSERVED");
});

test("debitCronBudget persists the worst-case charge atomically and refuses a second tick against a 1.1 cap", async () => {
  const now = Date.parse("2026-11-29T19:00:00Z");
  const unit = worstCaseUsdForDuration(1);
  const store = memoryStore();
  const env = { SUPPLY_CRON_MONTHLY_BUDGET_USD: String(unit * 1.1) };
  const first = await debitCronBudget({ nowMs: now, store, env, maxDurationS: 1 });
  assert.equal(first.admit, true);
  assert.equal(store.rows.length, 1);
  assert.equal(store.rows[0].estimatedUsd, unit);
  const second = await debitCronBudget({ nowMs: now, store, env, maxDurationS: 1 });
  assert.equal(second.admit, false);
  if (!second.admit) assert.equal(second.reason, "BUDGET_STOPPED");
  assert.equal(store.rows.length, 1);
});

test("concurrent debitCronBudget calls against a 1.1-tick cap persist only one debit", async () => {
  const now = Date.parse("2026-11-29T19:00:00Z");
  const unit = worstCaseUsdForDuration(1);
  const store = memoryStore();
  const env = { SUPPLY_CRON_MONTHLY_BUDGET_USD: String(unit * 1.1) };
  const results = await Promise.all([
    debitCronBudget({ nowMs: now, store, env, maxDurationS: 1 }),
    debitCronBudget({ nowMs: now, store, env, maxDurationS: 1 }),
  ]);
  assert.equal(results.filter((r) => r.admit).length, 1);
  assert.equal(results.filter((r) => !r.admit && r.reason === "BUDGET_STOPPED").length, 1);
  assert.equal(store.rows.length, 1);
});
