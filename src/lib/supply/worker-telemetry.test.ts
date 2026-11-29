import assert from "node:assert/strict";
import test from "node:test";
import { readWorkerTelemetry, WORKER_WORKFLOWS } from "./worker-telemetry";
import { buildSentinelOverview } from "./sentinel";

const now = Date.parse("2026-11-28T23:00:00Z");
const ok = (byKey: Record<string, number[]>) => {
  const urls: string[] = [];
  return { urls, f: async (url: string) => {
    urls.push(url);
    const k = Object.keys(byKey).find(k => url.includes(k)); const ids = k ? byKey[k] : [];
    return { status: 200, json: async () => ({ total_count: ids.length, workflow_runs: ids.map(id => ({ id })) }) };
  } };
};

test("sums queued + running worker runs across the worker workflows", async () => {
  const { f, urls } = ok({ "render.yml/runs?status=in_progress": [1, 2], "podcast-video.yml/runs?status=queued": [3] });
  const t = await readWorkerTelemetry({ repo: "o/r", token: "t", limit: 4, now, fetch: f });
  assert.deepEqual(t, { resource: "workers", verified: true, checked_at: "2026-11-28T23:00:00.000Z", used: 3, limit: 4, unit: "workers" });
  assert.equal(urls.length, WORKER_WORKFLOWS.length * 2);
  assert.ok(urls.some(u => u.includes("/documentary-script.yml/")), "documentary script workers share the ceiling");
  assert.ok(!urls.some(u => u.includes("audio-podcast-studio.yml")), "CI/test pipelines are not production workers");
});
test("any failed, malformed or unconfigured read is UNKNOWN, never a guessed number", async () => {
  for (const f of [async () => ({ status: 403, json: async () => ({}) }), async () => ({ status: 200, json: async () => ({ total_count: "2" }) }), async () => ({ status: 200, json: async () => ({ total_count: 150, workflow_runs: [{ id: 1 }] }) }), async () => { throw new Error("net"); }]) {
    const t = await readWorkerTelemetry({ repo: "o/r", token: "t", limit: 4, now, fetch: f });
    assert.equal(t.verified, false); assert.equal(t.used, null);
  }
  assert.equal((await readWorkerTelemetry({ repo: "o/r", token: undefined, limit: 4, now, fetch: ok({}).f })).verified, false);
  assert.equal((await readWorkerTelemetry({ repo: "o/r", token: "t", limit: Number.NaN, now, fetch: ok({}).f })).verified, false);
});
test("the sentinel marks workers VERIFIED only with fresh verified telemetry", async () => {
  const t = await readWorkerTelemetry({ repo: "o/r", token: "t", limit: 4, now, fetch: ok({ "render.yml/runs?status=in_progress": [1] }).f });
  const base = { now, policies: [], snapshots: [], operations: [], reservations: [], ledgerComplete: true, historySince: null };
  const w = (x: ReturnType<typeof buildSentinelOverview>) => x.resources.find(r => r.resource === "workers");
  assert.deepEqual(w(buildSentinelOverview({ ...base, telemetry: [t] })), { resource: "workers", state: "VERIFIED", used: 1, limit: 4, unit: "workers" });
  assert.equal(w(buildSentinelOverview({ ...base, telemetry: [{ ...t, verified: false }] }))?.state, "UNKNOWN");
  assert.equal(w(buildSentinelOverview({ ...base, now: now + 3_600_000, telemetry: [t] }))?.state, "UNKNOWN");
});
test("a run seen as queued and then in_progress is counted once", async () => {
  const f = ok({ "render.yml/runs?status=queued": [7], "render.yml/runs?status=in_progress": [7] });
  const t = await readWorkerTelemetry({ repo: "o/r", token: "t", limit: 2, now, fetch: f.f });
  assert.equal(t.verified, true); assert.equal(t.used, 1);
});
