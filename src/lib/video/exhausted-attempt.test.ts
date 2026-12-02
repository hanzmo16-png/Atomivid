import { test } from "node:test";
import assert from "node:assert/strict";
import { closeExhaustedStaleAttempt, closeStaleAttempt, closeStaleLongFormAttempt, isStaleLongFormAttempt } from "./exhausted-attempt";
import { decodeStoredFailure } from "./failure-action";
import { LONG_FORM_HEARTBEAT_STALE_MS, MAX_RENDER_ATTEMPTS } from "./limits";
import { EXHAUSTED_ATTEMPT_CLOSED, STALE_LONG_FORM_ATTEMPT_CLOSED } from "./start-outcome";

const NOW = Date.parse("2026-10-22T20:00:00Z");
const started = new Date(NOW - LONG_FORM_HEARTBEAT_STALE_MS - 60_000).toISOString();
const stuck = { id: "r1", status: "processing", mode: "long_form", render_attempts: MAX_RENDER_ATTEMPTS, render_started_at: started, long_form_progress: { updatedAt: started } };

/** Cliente mínimo que registra el UPDATE condicional y responde las filas afectadas. */
function fakeService(affected: number) {
  const calls: { update?: Record<string, unknown>; filters: string[] } = { filters: [] };
  const chain = {
    update(v: Record<string, unknown>) { calls.update = v; return chain; },
    eq(c: string, v: unknown) { calls.filters.push(`${c}=${v}`); return chain; },
    is(c: string, v: unknown) { calls.filters.push(`${c} is ${v}`); return chain; },
    async select() { return { data: Array.from({ length: affected }, () => ({ id: "r1" })), error: null }; },
  };
  const service = { from: () => chain, rpc: async () => ({ data: null, error: null }) };
  return { service: service as never, calls };
}

test("cierra como fallo terminal el intento colgado sin intentos restantes, con compare-and-set sobre el mismo intento", async () => {
  const { service, calls } = fakeService(1);
  assert.equal(await closeExhaustedStaleAttempt(service, stuck, NOW), "closed");
  assert.equal(calls.update?.status, "failed");
  assert.equal(calls.update?.error_message, EXHAUSTED_ATTEMPT_CLOSED);
  assert.deepEqual(calls.filters, ["id=r1", "status=processing", `render_attempts=${MAX_RENDER_ATTEMPTS}`, `render_started_at=${started}`]);
});

test("si el worker volvió a latir o la fila cambió, no se marca nada", async () => {
  const { service } = fakeService(0);
  assert.equal(await closeExhaustedStaleAttempt(service, stuck, NOW), "changed");
  const alive = { ...stuck, long_form_progress: { updatedAt: new Date(NOW - 60_000).toISOString() } };
  const { service: s2, calls } = fakeService(1);
  assert.equal(await closeExhaustedStaleAttempt(s2, alive, NOW), "not_applicable");
  assert.equal(calls.update, undefined, "sin UPDATE para un intento vivo");
  assert.equal(await closeExhaustedStaleAttempt(s2, { ...stuck, render_attempts: 1 }, NOW), "not_applicable", "con intentos restantes decide el reintento normal");
});

// --- END GAME B: Long Form «en cola sin salida» con intentos restantes ---

test("Long Form colgado CON intentos: se cierra como fallo recuperable («Reintentar»), CAS sobre el mismo intento y latido", async () => {
  const row = { ...stuck, render_attempts: 1 };
  const { service, calls } = fakeService(1);
  assert.ok(isStaleLongFormAttempt(row, NOW));
  const result = await closeStaleAttempt(service, row, NOW);
  assert.deepEqual(result, { outcome: "closed", errorMessage: STALE_LONG_FORM_ATTEMPT_CLOSED });
  assert.equal(calls.update?.status, "failed");
  assert.equal(calls.update?.long_form_progress, null);
  assert.equal(calls.update?.error_message, STALE_LONG_FORM_ATTEMPT_CLOSED, "acción «retry»: sin etiqueta de soporte");
  assert.equal(decodeStoredFailure(String(calls.update?.error_message)).action, null);
  assert.deepEqual(calls.filters, ["id=r1", "status=processing", "mode=long_form", "render_attempts=1", "supply_wait_started_at is null",
    `render_started_at=${started}`, `long_form_progress->>updatedAt=${started}`]);
  assert.match(STALE_LONG_FORM_ATTEMPT_CLOSED, /Reintentar/);
  assert.match(STALE_LONG_FORM_ATTEMPT_CLOSED, /25 minutos/);
});

test("Long Form: en cola sin ningún latido (dispatch perdido) también se cierra; sin latido el CAS exige progreso nulo", async () => {
  const row = { ...stuck, render_attempts: 1, long_form_progress: null };
  const { service, calls } = fakeService(1);
  assert.equal(await closeStaleLongFormAttempt(service, row, NOW), "closed");
  assert.ok(calls.filters.includes("long_form_progress is null"));
});

test("Long Form: vivo, en espera de capacidad, de otro modo o ya terminado → no se toca", async () => {
  const { service, calls } = fakeService(1);
  const base = { ...stuck, render_attempts: 1 };
  assert.equal(await closeStaleLongFormAttempt(service, { ...base, long_form_progress: { updatedAt: new Date(NOW - 60_000).toISOString() } }, NOW), "not_applicable");
  assert.equal(await closeStaleLongFormAttempt(service, { ...base, supply_wait_started_at: started }, NOW), "not_applicable");
  assert.equal(await closeStaleLongFormAttempt(service, { ...base, mode: "visual" }, NOW), "not_applicable");
  assert.equal(await closeStaleLongFormAttempt(service, { ...base, status: "completed" }, NOW), "not_applicable");
  assert.equal(calls.update, undefined);
  const { service: raced } = fakeService(0);
  assert.equal(await closeStaleLongFormAttempt(raced, base, NOW), "changed", "el worker volvió a latir entre la lectura y el UPDATE");
});

test("sin intentos restantes sigue siendo el cierre terminal de siempre", async () => {
  const { service, calls } = fakeService(1);
  assert.deepEqual(await closeStaleAttempt(service, stuck, NOW), { outcome: "closed", errorMessage: EXHAUSTED_ATTEMPT_CLOSED });
  assert.equal(calls.update?.error_message, EXHAUSTED_ATTEMPT_CLOSED);
});

// --- Espera de capacidad sin salida (supply_wait_started_at sin caducidad) ---
import { closeExpiredSupplyWait, isExpiredSupplyWait } from "./exhausted-attempt";
import { SUPPLY_WAIT_MAX_MS } from "./limits";
import { SUPPLY_WAIT_EXPIRED } from "./start-outcome";
import { readFileSync } from "node:fs";

const waitedSince = new Date(NOW - SUPPLY_WAIT_MAX_MS - 60_000).toISOString();
const parked = { id: "r1", status: "processing", mode: "visual", progress_stage: "queued", render_attempts: 1, render_started_at: started, supply_wait_started_at: waitedSince };

/** Cliente con ledger: pi_paid_operations responde `ops`; video_requests registra el UPDATE condicional. */
function waitService(affected: number, ops: { idempotency_key: string; status: string }[] | "error" = []) {
  const base = fakeService(affected);
  const ledger = { select: () => ledger, eq: async () => (ops === "error" ? { data: null, error: { code: "x" } } : { data: ops, error: null }) };
  const real = base.service as unknown as { from: (t: string) => unknown };
  const service = { ...real, from: (t: string) => (t === "pi_paid_operations" ? ledger : real.from(t)) };
  return { service: service as never, calls: base.calls };
}

test("espera de capacidad vencida: fallo recuperable, limpia la espera y CAS sobre el mismo intento y la misma espera", async () => {
  const { service, calls } = waitService(1, [{ idempotency_key: "k", status: "SETTLED" }]);
  assert.equal(await closeExpiredSupplyWait(service, parked, NOW), "closed");
  assert.equal(calls.update?.status, "failed");
  assert.equal(calls.update?.supply_wait_started_at, null);
  assert.equal(calls.update?.supply_not_before, null);
  assert.equal(calls.update?.long_form_progress, null);
  assert.equal(decodeStoredFailure(String(calls.update?.error_message)).action, null, "«retry»: sin etiqueta de soporte");
  assert.equal(calls.update?.error_message, SUPPLY_WAIT_EXPIRED);
  assert.deepEqual(calls.filters, ["id=r1", "status=processing", "progress_stage=queued", "render_attempts=1", `supply_wait_started_at=${waitedSince}`]);
  const viaPages = waitService(1);
  assert.deepEqual(await closeStaleAttempt(viaPages.service, parked, NOW), { outcome: "closed", errorMessage: SUPPLY_WAIT_EXPIRED });
});

test("espera de capacidad: dentro del plazo, reanudada, fuera de la cola o sin intentos no se toca", async () => {
  const recent = { ...parked, supply_wait_started_at: new Date(NOW - SUPPLY_WAIT_MAX_MS + 60_000).toISOString() };
  assert.equal(isExpiredSupplyWait(recent, NOW), false);
  assert.equal(isExpiredSupplyWait({ ...parked, progress_stage: "voice" }, NOW), false, "un worker ya la retomó");
  assert.equal(isExpiredSupplyWait({ ...parked, supply_wait_started_at: null }, NOW), false);
  assert.equal(isExpiredSupplyWait({ ...parked, status: "completed" }, NOW), false);
  assert.equal(isExpiredSupplyWait({ ...parked, render_attempts: MAX_RENDER_ATTEMPTS }, NOW), false, "sin intentos, «Reintentar» no existe: conserva «Reanudar»");
  const { service, calls } = waitService(1);
  assert.equal(await closeExpiredSupplyWait(service, recent, NOW), "not_applicable");
  assert.equal(calls.update, undefined);
  const raced = waitService(0);
  assert.equal(await closeExpiredSupplyWait(raced.service, parked, NOW), "changed", "la cola la reanudó entre la lectura y el cierre");
  assert.match(SUPPLY_WAIT_EXPIRED, /Reintentar/);
  assert.doesNotMatch(SUPPLY_WAIT_EXPIRED, /sin cobr|ningún cargo/i, "no promete cero cargos");
});

test("espera de capacidad: con llamada de pago incierta, concesión congelada o ledger ilegible no se cierra", async () => {
  for (const status of ["SUBMITTED", "PROVIDER_JOB_RECORDED", "RECONCILIATION_REQUIRED"]) {
    const { service, calls } = waitService(1, [{ idempotency_key: "k", status }]);
    assert.equal(await closeExpiredSupplyWait(service, parked, NOW), "not_applicable", status);
    assert.equal(calls.update, undefined);
  }
  const frozen = waitService(1, [{ idempotency_key: "owner_pilot_grant:r1", status: "SETTLED" }]);
  assert.equal(await closeExpiredSupplyWait(frozen.service, parked, NOW), "not_applicable");
  const unreadable = waitService(1, "error");
  assert.equal(await closeExpiredSupplyWait(unreadable.service, parked, NOW), "changed");
  assert.equal(unreadable.calls.update, undefined);
});

test("el Historial también aplica el cierre de esperas vencidas", () => {
  const src = readFileSync("src/app/dashboard/page.tsx", "utf8");
  assert.match(src, /!isExpiredSupplyWait\(r\)\) continue;/);
});
