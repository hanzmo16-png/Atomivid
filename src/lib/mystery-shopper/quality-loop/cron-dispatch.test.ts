import assert from "node:assert/strict";
import test from "node:test";
import { dispatchAqlTick, slotStart } from "./cron-dispatch";

const env = { AQL_CRON_ENABLED: "true", AQL_DISPATCH_TOKEN: "tok-secret-value", AQL_DISPATCH_REPO: "o/r" };
function fake(runs: object[], inProgress = 0, dispatchStatus = 204) {
  const calls: { url: string; method: string; body?: string; auth?: string }[] = [];
  const f = async (url: string, init: { method: string; headers: Record<string, string>; body?: string }) => {
    calls.push({ url, method: init.method, body: init.body, auth: init.headers.authorization });
    if (init.method === "POST") return { status: dispatchStatus, json: async () => ({}) };
    if (url.includes("status=in_progress")) return { status: 200, json: async () => ({ total_count: inProgress }) };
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
  const busy = fake([], 1);
  assert.equal((await dispatchAqlTick({ env, now, fetch: busy.f })).outcome, "SKIPPED_IN_PROGRESS");
});
test("errors never echo the token", async () => {
  const { f } = fake([], 0, 403);
  const r = await dispatchAqlTick({ env, now, fetch: f });
  assert.deepEqual(r, { outcome: "ERROR", slot: "2026-11-28T21:00:00.000Z", stage: "dispatch", status: 403 });
  assert.equal(JSON.stringify(r).includes("tok-secret-value"), false);
});
