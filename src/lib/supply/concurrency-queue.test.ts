import { test } from "node:test";
import assert from "node:assert/strict";
import { submitWithSupply, supplyConcurrencyWaitMs } from "./server";
import { SupplyUnavailableError } from "./policy";

// Escala 2026-12-13 (aprobado por Hans): la concurrencia hace COLA en vez de fallar. Nada llega al proveedor mientras
// espera (pi_submit_with_supply no admite), y al agotarse la espera la respuesta es la de siempre.
const op = { idempotencyKey: "k", projectId: "p", shotId: "s", provider: "anthropic", model: "m", method: "generate_script", attemptKind: "initial",
  reservedUsd: 0.2, status: "RESERVED" as const, providerJobId: null, resultRef: null, committedUsd: null, updatedAt: "" };
function service(answers: { submitted: boolean; reason: string }[]) {
  let i = 0; const calls: string[] = [];
  return { calls, service: { rpc: async (fn: string) => { calls.push(fn); return { data: answers[Math.min(i++, answers.length - 1)], error: null }; } } as never };
}

test("concurrencia: espera turno y entra cuando se libera", async () => {
  const s = service([{ submitted: false, reason: "concurrency" }, { submitted: false, reason: "concurrency" }, { submitted: true, reason: "admitted" }]);
  const slept: number[] = [];
  assert.equal(await submitWithSupply(s.service, op, { sleep: async (ms) => { slept.push(ms); }, concurrencyWaitMs: 30_000 }), true);
  assert.deepEqual(slept, [2000, 4000]);
  assert.equal(s.calls.length, 3);
});

test("concurrencia: la espera está acotada y termina con el error de siempre", async () => {
  const s = service([{ submitted: false, reason: "concurrency" }]);
  const slept: number[] = [];
  await assert.rejects(submitWithSupply(s.service, op, { sleep: async (ms) => { slept.push(ms); }, concurrencyWaitMs: 30_000 }), (e: unknown) => e instanceof SupplyUnavailableError && /concurrency/.test(String((e as Error).message)));
  assert.equal(slept.reduce((a, b) => a + b, 0), 30_000);
  assert.deepEqual(slept, [2000, 4000, 8000, 10000, 6000]);
});

test("otros rechazos no esperan; 0 conserva el fallo inmediato", async () => {
  const slept: number[] = [];
  await assert.rejects(submitWithSupply(service([{ submitted: false, reason: "daily anomaly fuse" }]).service, op, { sleep: async (ms) => { slept.push(ms); } }), SupplyUnavailableError);
  await assert.rejects(submitWithSupply(service([{ submitted: false, reason: "concurrency" }]).service, op, { sleep: async (ms) => { slept.push(ms); }, concurrencyWaitMs: 0 }), SupplyUnavailableError);
  assert.deepEqual(slept, []);
});

test("SUPPLY_CONCURRENCY_WAIT_MS: 30 s por defecto, 0 permitido, tope 240 s", () => {
  assert.equal(supplyConcurrencyWaitMs({}), 30_000);
  assert.equal(supplyConcurrencyWaitMs({ SUPPLY_CONCURRENCY_WAIT_MS: "0" }), 0);
  assert.equal(supplyConcurrencyWaitMs({ SUPPLY_CONCURRENCY_WAIT_MS: "999999" }), 240_000);
  assert.equal(supplyConcurrencyWaitMs({ SUPPLY_CONCURRENCY_WAIT_MS: "x" }), 30_000);
});
