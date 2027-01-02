import { test } from "node:test";
import assert from "node:assert/strict";
import { studioConcurrencyWaitMs, supabaseStudioLedger } from "./store";

// Escala 2026-12-13 (aprobado por Hans): «STUDIO_CAP: concurrency» al reservar hace cola en vez de fallar el episodio.
function fake(errors: ({ message: string; code?: string } | null)[]) {
  let i = 0; const writes: unknown[] = [];
  const service = { from: () => ({ upsert: async (row: unknown) => { writes.push(row); return { error: errors[Math.min(i++, errors.length - 1)] }; } }) } as never;
  return { service, writes };
}
const row = (state: "reserved" | "settled") => ({ key: "a".repeat(64), owner: "u1", episode: "e1", provider: "heygen", op: "clip", state, reserved_usd: 0.5, actual_usd: null });
const CAP = { message: "STUDIO_CAP: concurrency (heygen)", code: "P0001" };

test("estudio: espera turno cuando la concurrencia está llena y reserva al liberarse", async () => {
  const f = fake([CAP, CAP, null]); const slept: number[] = [];
  await supabaseStudioLedger(f.service, "u1", { sleep: async (ms) => { slept.push(ms); }, waitMs: 1_200_000 }).put(row("reserved") as never);
  assert.deepEqual(slept, [5000, 10000]); assert.equal(f.writes.length, 3);
});

test("estudio: la espera está acotada y termina como antes (LEDGER_WRITE); otros errores no esperan", async () => {
  const f = fake([CAP]); const slept: number[] = [];
  await assert.rejects(supabaseStudioLedger(f.service, "u1", { sleep: async (ms) => { slept.push(ms); }, waitMs: 60_000 }).put(row("reserved") as never), /LEDGER_WRITE/);
  assert.equal(slept.reduce((a, b) => a + b, 0), 60_000);
  const g = fake([{ message: "STUDIO_CAP: daily anomaly fuse (heygen)" }]); const none: number[] = [];
  await assert.rejects(supabaseStudioLedger(g.service, "u1", { sleep: async (ms) => { none.push(ms); }, waitMs: 60_000 }).put(row("reserved") as never), /LEDGER_WRITE/);
  const h = fake([CAP]);
  await assert.rejects(supabaseStudioLedger(h.service, "u1", { sleep: async (ms) => { none.push(ms); }, waitMs: 60_000 }).put(row("settled") as never), /LEDGER_WRITE/);
  assert.deepEqual(none, []);
});

test("PODCAST_STUDIO_CONCURRENCY_WAIT_MS: 20 min por defecto, 0 permitido, tope 60 min", () => {
  assert.equal(studioConcurrencyWaitMs({}), 1_200_000);
  assert.equal(studioConcurrencyWaitMs({ PODCAST_STUDIO_CONCURRENCY_WAIT_MS: "0" }), 0);
  assert.equal(studioConcurrencyWaitMs({ PODCAST_STUDIO_CONCURRENCY_WAIT_MS: "99999999" }), 3_600_000);
});
