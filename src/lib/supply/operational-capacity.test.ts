import assert from "node:assert/strict";
import test from "node:test";
import { immediateCapacity, type ImmediateCapacityInput } from "./operational-capacity";
import { SUPPLY_REFRESH_INTERVAL_MS } from "./billing-account";

const NOW = Date.parse("2026-11-28T15:00:00Z");
const forecast = { confidence: "NONE" as const, samples: 0, activeDays: 0, coveredDays: 0, dailyActualUsd: null, coverageDays: null, target7Units: null, target14Units: null, topUp7Units: null, topUp14Units: null, unitTargetsAreEstimates: true as const };
const base = (over: Partial<ImmediateCapacityInput> = {}, acc: Partial<ImmediateCapacityInput["account"]> = {}): ImmediateCapacityInput => ({
  now: NOW, health: "OK", maxJobUnits: 2, guards: [{ provider: "openai", enabled: true, level: "GREEN" }],
  account: { account: "openai", providers: ["openai"], level: "GRAY", balanceStatus: "REAL", checkedAt: new Date(NOW - 60_000).toISOString(), free: 10, auditStatus: "VERIFIED_LEDGER_ADJUSTMENT", forecast, ...acc },
  ...over,
});

test("historial de 7 días insuficiente (pronóstico GRAY/NONE) NO bloquea la capacidad inmediata real", () => {
  const r = immediateCapacity(base());
  assert.equal(r.immediate.state, "VERIFIED_READY");
  assert.deepEqual(r.immediate.blockers, []);
  assert.equal(r.forecast7d.confidence, "NONE");
  assert.equal(r.forecast7d.level, "GRAY");
  assert.equal(r.forecast7d.independent, true);
});
test("el pronóstico se conserva tal cual como indicador independiente (AMBER no bloquea, no se inventa cobertura)", () => {
  const r = immediateCapacity(base({}, { level: "AMBER", forecast: { ...forecast, confidence: "HIGH", samples: 9, activeDays: 7, coverageDays: 2.5 } }));
  assert.equal(r.immediate.state, "VERIFIED_READY");
  assert.deepEqual(r.forecast7d, { level: "AMBER", confidence: "HIGH", coverageDays: 2.5, samples: 9, activeDays: 7, independent: true });
});
test("control financiero RED se mantiene", () => {
  assert.deepEqual(immediateCapacity(base({}, { level: "RED" })).immediate.blockers, ["FINANCIAL_CONTROL_RED"]);
});
test("sin saldo REAL y fresco no hay acreditación", () => {
  assert.ok(immediateCapacity(base({}, { balanceStatus: "ESTIMATED" })).immediate.blockers.includes("BALANCE_NOT_REAL"));
  assert.ok(immediateCapacity(base({}, { balanceStatus: "STALE" })).immediate.blockers.includes("BALANCE_NOT_REAL"));
  assert.ok(immediateCapacity(base({}, { checkedAt: new Date(NOW - SUPPLY_REFRESH_INTERVAL_MS - 1).toISOString() })).immediate.blockers.includes("BALANCE_NOT_FRESH"));
  assert.ok(immediateCapacity(base({}, { checkedAt: new Date(NOW + 1000).toISOString() })).immediate.blockers.includes("BALANCE_NOT_FRESH"));
  assert.ok(immediateCapacity(base({}, { checkedAt: null })).immediate.blockers.includes("BALANCE_NOT_FRESH"));
});
test("salud desconocida o DOWN bloquea", () => {
  assert.deepEqual(immediateCapacity(base({ health: null })).immediate.blockers, ["HEALTH_UNVERIFIED"]);
  assert.deepEqual(immediateCapacity(base({ health: "DOWN" })).immediate.blockers, ["PROVIDER_DOWN"]);
  assert.equal(immediateCapacity(base({ health: "DEGRADED" })).immediate.state, "VERIFIED_READY");
});
test("ledger/auditoría no verificados (incl. cobertura cruzada) siguen bloqueando", () => {
  for (const s of ["CROSS_PRODUCT_LEDGER_COVERAGE_UNVERIFIED", "LEDGER_OR_POLICY_UNVERIFIED", "UNRESOLVED_CHARGES", "BALANCE_UNVERIFIED_OR_STALE", "POLICY_DISABLED_OR_UNVERIFIED", "INVALID_SNAPSHOT_TIME", "SIMULTANEOUS_SNAPSHOT_CONFLICT"])
    assert.ok(immediateCapacity(base({}, { auditStatus: s })).immediate.blockers.includes("LEDGER_OR_AUDIT_UNVERIFIED"), s);
});
test("capacidad libre debe cubrir el costo máximo de un trabajo (con margen si el consumo es estimado)", () => {
  assert.deepEqual(immediateCapacity(base({ maxJobUnits: 11 })).immediate.blockers, ["FREE_BELOW_MAX_JOB_COST"]);
  assert.equal(immediateCapacity(base({ maxJobUnits: 10 })).immediate.state, "VERIFIED_READY");
  assert.deepEqual(immediateCapacity(base({ maxJobUnits: 10 }, { auditStatus: "UNIT_CONSUMPTION_ESTIMATED" })).immediate.blockers, ["FREE_BELOW_MAX_JOB_COST"]);
  assert.deepEqual(immediateCapacity(base({ maxJobUnits: null })).immediate.blockers, ["MAX_JOB_COST_UNKNOWN"]);
  assert.deepEqual(immediateCapacity(base({ maxJobUnits: 0 })).immediate.blockers, ["MAX_JOB_COST_UNKNOWN"]);
  assert.ok(immediateCapacity(base({}, { free: null })).immediate.blockers.includes("FREE_CAPACITY_UNKNOWN"));
});
test("guardas de admisión: faltantes o no GREEN bloquean; las de otras cuentas o deshabilitadas no cuentan", () => {
  assert.deepEqual(immediateCapacity(base({ guards: [] })).immediate.blockers, ["ADMISSION_GUARD_MISSING"]);
  assert.deepEqual(immediateCapacity(base({ guards: [{ provider: "openai", enabled: false, level: "GREEN" }] })).immediate.blockers, ["ADMISSION_GUARD_MISSING"]);
  assert.deepEqual(immediateCapacity(base({ guards: [{ provider: "heygen", enabled: true, level: "GREEN" }] })).immediate.blockers, ["ADMISSION_GUARD_MISSING"]);
  assert.deepEqual(immediateCapacity(base({ guards: [{ provider: "openai", enabled: true, level: "YELLOW" }] })).immediate.blockers, ["ADMISSION_GUARD_NOT_GREEN"]);
  assert.deepEqual(immediateCapacity(base({ guards: [{ provider: "openai", enabled: true, level: "UNKNOWN" }] })).immediate.blockers, ["ADMISSION_GUARD_NOT_GREEN"]);
});
test("configuración inválida falla cerrada; salida sin montos de saldo", () => {
  assert.throws(() => immediateCapacity(base({ now: NaN })), /INVALID_CAPACITY_CLOCK/);
  assert.throws(() => immediateCapacity(base({ bufferRatio: 2 })), /INVALID_CAPACITY_BUFFER/);
  const json = JSON.stringify(immediateCapacity(base()));
  assert.ok(!/"free"|"available"|"held"/.test(json));
});
