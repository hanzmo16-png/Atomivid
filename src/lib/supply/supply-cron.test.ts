import test from "node:test";
import assert from "node:assert/strict";
import { runSupplyCron, supplyCronEnabled } from "./supply-cron";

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

test("enabled cron observes and never resumes the queue unless SUPPLY_RESUME_ENABLED is true", async () => {
  const observed = await runSupplyCron({
    env: { SUPPLY_CRON_ENABLED: "true" },
    monitor: async () => ({ states: [{ provider: "elevenlabs" }, { provider: "heygen" }], pendingAlerts: 1 }),
    resume: async () => 9,
  });
  assert.deepEqual(observed, { outcome: "OBSERVED", providers: 2, pendingAlerts: 1, resumed: 0 });

  const resumed = await runSupplyCron({
    env: { SUPPLY_CRON_ENABLED: "true", SUPPLY_RESUME_ENABLED: "true" },
    monitor: async () => ({ states: [{ provider: "runway" }], pendingAlerts: 0 }),
    resume: async () => 2,
  });
  assert.deepEqual(resumed, { outcome: "OBSERVED", providers: 1, pendingAlerts: 0, resumed: 2 });
});

test("monitor failure is ERROR and does not resume", async () => {
  let resumed = 0;
  const result = await runSupplyCron({
    env: { SUPPLY_CRON_ENABLED: "true", SUPPLY_RESUME_ENABLED: "true" },
    monitor: async () => { throw new Error("monitor failed"); },
    resume: async () => { resumed++; return 1; },
  });
  assert.deepEqual(result, { outcome: "ERROR", stage: "monitor" });
  assert.equal(resumed, 0);
});

test("the cron route exports maxDuration as a numeric literal equal to SUPPLY_CRON_MAX_DURATION_S", async () => {
  const { readFile } = await import("node:fs/promises");
  const { SUPPLY_CRON_MAX_DURATION_S } = await import("./supply-cron");
  const src = await readFile(new URL("../../app/api/cron/supply/route.ts", import.meta.url), "utf8");
  const match = src.match(/^export const maxDuration = (\d+);/m);
  assert.ok(match, "Next segment config requires a numeric literal, not an imported constant");
  assert.equal(Number(match[1]), SUPPLY_CRON_MAX_DURATION_S);
});
