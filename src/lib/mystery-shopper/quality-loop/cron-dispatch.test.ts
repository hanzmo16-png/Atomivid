import assert from "node:assert/strict";
import test from "node:test";
import { dispatchAqlTick, slotStart } from "./cron-dispatch";

const env = { AQL_CRON_ENABLED: "true", AQL_DISPATCH_TOKEN: "tok-secret-value", AQL_DISPATCH_REPO: "o/r" };
function fake(runs: object[], active: number | object[] = 0, dispatchStatus = 204) {
  const activeRuns = typeof active === "number" ? Array.from({ length: active }, () => ({ event: "deployment_status" })) : active;
  const calls: { url: string; method: string; body?: string; auth?: string }[] = [];
  const f = async (url: string, init: { method: string; headers: Record<string, string>; body?: string }) => {
    calls.push({ url, method: init.method, body: init.body, auth: init.headers.authorization });
    if (init.method === "POST") return { status: dispatchStatus, json: async () => ({}) };
    if (url.includes("?status=")) return { status: 200, json: async () => ({ total_count: activeRuns.length, workflow_runs: activeRuns }) };
    return { status: 200, json: async () => ({ workflow_runs: runs }) };
  };
  return { f, calls };
}
const now = new Date("2026-11-28T21:24:10Z");

test("slot is the half-hour boundary", () => assert.equal(slotStart(now).toISOString(), "2026-11-28T21:00:00.000Z"));
test("disabled by default; no network", async () => {
  const { f, calls } = fake([]);
  assert.deepEqual(await dispatchAqlTick({ env: { ...env, AQL_CRON_ENABLED: undefined }, now, fetch: f }), { outcome: "DISABLED" });
  assert.equal(calls.length, 0);
});
test("dispatches once per slot with the aql-tick event", async () => {
  const { f, calls } = fake([]);
  const r = await dispatchAqlTick({ env, now, fetch: f });
  assert.deepEqual(r, { outcome: "DISPATCHED", slot: "2026-11-28T21:00:00.000Z" });
  const post = calls.find(c => c.method === "POST")!;
  assert.equal(post.url, "https://api.github.com/repos/o/r/dispatches");
  assert.deepEqual(JSON.parse(post.body!), { event_type: "aql-tick", client_payload: { slot: "2026-11-28T21:00:00.000Z", source: "vercel-cron" } });
});
test("second invocation in the same slot is a duplicate", async () => {
  const { f, calls } = fake([{ event: "repository_dispatch", created_at: "2026-11-28T21:23:05Z" }]);
  assert.equal((await dispatchAqlTick({ env, now, fetch: f })).outcome, "SKIPPED_DUPLICATE");
  assert.equal(calls.some(c => c.method === "POST"), false);
});
test("a run from the previous slot does not block; an active run does", async () => {
  const prev = fake([{ event: "repository_dispatch", created_at: "2026-11-28T20:53:05Z" }]);
  assert.equal((await dispatchAqlTick({ env, now, fetch: prev.f })).outcome, "DISPATCHED");
  const busy = fake([], 1); // e.g. a deployment_status or workflow_dispatch run, invisible to the repository_dispatch filter
  assert.equal((await dispatchAqlTick({ env, now, fetch: busy.f })).outcome, "SKIPPED_IN_PROGRESS");
});
test("errors never echo the token", async () => {
  const { f } = fake([], 0, 403);
  const r = await dispatchAqlTick({ env, now, fetch: f });
  assert.deepEqual(r, { outcome: "ERROR", slot: "2026-11-28T21:00:00.000Z", stage: "dispatch", status: 403 });
  assert.equal(JSON.stringify(r).includes("tok-secret-value"), false);
});
test("daily hard cap: 48 dispatches in 24 h stop further ticks; env can only lower it", async () => {
  // 48 completed dispatches between 21:05 the previous day and 20:58 today (all before this slot).
  const full = Array.from({ length: 48 }, (_, i) => ({ event: "repository_dispatch", status: "completed", created_at: new Date(Date.parse("2026-11-27T21:05:00Z") + i * 29 * 60_000).toISOString() }));
  assert.ok(full.every(r => Date.parse(r.created_at) < Date.parse("2026-11-28T21:00:00Z")));
  const a = fake(full);
  assert.equal((await dispatchAqlTick({ env, now, fetch: a.f })).outcome, "SKIPPED_DAILY_CAP");
  const two = fake([{ event: "repository_dispatch", status: "completed", created_at: "2026-11-28T20:00:00Z" }, { event: "repository_dispatch", status: "completed", created_at: "2026-11-28T20:30:00Z" }]);
  assert.equal((await dispatchAqlTick({ env: { ...env, AQL_CRON_MAX_PER_DAY: "2" }, now, fetch: two.f })).outcome, "SKIPPED_DAILY_CAP");
  const big = fake([{ event: "repository_dispatch", status: "completed", created_at: "2026-11-28T20:00:00Z" }]);
  assert.equal((await dispatchAqlTick({ env: { ...env, AQL_CRON_MAX_PER_DAY: "9999" }, now, fetch: big.f })).outcome, "DISPATCHED");
  assert.equal(two.calls.some(c => c.method === "POST"), false);
});
test("AQL_CRON_MAX_PER_DAY=0 stops dispatching; invalid values fall back to 48", async () => {
  const z = fake([]);
  assert.equal((await dispatchAqlTick({ env: { ...env, AQL_CRON_MAX_PER_DAY: "0" }, now, fetch: z.f })).outcome, "SKIPPED_DAILY_CAP");
  assert.equal(z.calls.some(c => c.method === "POST"), false);
  for (const v of ["abc", "-1", "1.5", ""]) assert.equal((await dispatchAqlTick({ env: { ...env, AQL_CRON_MAX_PER_DAY: v }, now, fetch: fake([]).f })).outcome, "DISPATCHED", v);
});

test("pull_request/push CI runs of the same workflow do not skip a slot; loop-capable runs do", async () => {
  const ci = fake([], [{ event: "pull_request" }, { event: "push" }]);
  assert.equal((await dispatchAqlTick({ env, now, fetch: ci.f })).outcome, "DISPATCHED");
  for (const event of ["repository_dispatch", "schedule", "workflow_dispatch", "deployment_status"]) {
    const busy = fake([], [{ event: "pull_request" }, { event }]);
    assert.equal((await dispatchAqlTick({ env, now, fetch: busy.f })).outcome, "SKIPPED_IN_PROGRESS", event);
    assert.equal(busy.calls.some(c => c.method === "POST"), false);
  }
});
test("unknown event, malformed body or more active runs than one page stay conservative", async () => {
  const noEvent = fake([], [{}]);
  assert.equal((await dispatchAqlTick({ env, now, fetch: noEvent.f })).outcome, "SKIPPED_IN_PROGRESS");
  const paged = async (url: string, init: { method: string; headers: Record<string, string> }) => {
    if (init.method === "POST") return { status: 204, json: async () => ({}) };
    if (url.includes("?status=")) return { status: 200, json: async () => ({ total_count: 101, workflow_runs: [{ event: "pull_request" }] }) };
    return { status: 200, json: async () => ({ workflow_runs: [] }) };
  };
  assert.equal((await dispatchAqlTick({ env, now, fetch: paged })).outcome, "SKIPPED_IN_PROGRESS");
  const bad = async (url: string, init: { method: string }) => url.includes("?status=")
    ? { status: 200, json: async () => ({ total_count: 0 }) } : { status: init.method === "POST" ? 204 : 200, json: async () => ({ workflow_runs: [] }) };
  assert.equal((await dispatchAqlTick({ env, now, fetch: bad })).outcome, "SKIPPED_IN_PROGRESS");
});
