import test from "node:test";
import assert from "node:assert/strict";
import { declaredPrepaidFreeCapacity } from "./declared-budget";

test("free capacity is declared prepaid minus consumption, commitments and reservations, and is never REAL or GREEN", () => {
  const result = declaredPrepaidFreeCapacity({
    provider: "openai",
    declaredPrepaidUsd: 100,
    consumptionUsd: 20,
    commitmentsUsd: 10,
    reservationsUsd: 5,
  });
  assert.equal(result.freeUsd, 65);
  assert.equal(result.balanceApi, false);
  assert.equal(result.method, "owner_declared_prepaid_minus_ledger");
  assert.equal(result.reliability, "manual_entry");
  assert.equal(result.balanceStatus, "ESTIMATED");
  assert.equal(result.operationalLevel, "GRAY");
  assert.notEqual(result.balanceStatus, "REAL");
  assert.notEqual(result.operationalLevel, "GREEN");
});

test("negative free is reported as a number (no funds), still ESTIMATED and GRAY", () => {
  const result = declaredPrepaidFreeCapacity({
    provider: "anthropic",
    declaredPrepaidUsd: 10,
    consumptionUsd: 8,
    commitmentsUsd: 3,
    reservationsUsd: 0,
  });
  assert.equal(result.freeUsd, -1);
  assert.equal(result.balanceStatus, "ESTIMATED");
  assert.equal(result.operationalLevel, "GRAY");
});

test("missing or invalid declared amount never invents a balance", () => {
  for (const declaredPrepaidUsd of [NaN, Infinity, -1, Number.MAX_SAFE_INTEGER + 1, undefined as unknown as number]) {
    const result = declaredPrepaidFreeCapacity({
      provider: "openai",
      declaredPrepaidUsd,
      consumptionUsd: 0,
      commitmentsUsd: 0,
      reservationsUsd: 0,
    });
    assert.equal(result.freeUsd, null);
    assert.equal(result.reason, "DECLARED_BUDGET_INPUT_INVALID");
    assert.equal(result.balanceStatus, "ESTIMATED");
    assert.equal(result.operationalLevel, "GRAY");
  }
});

test("invalid ledger inputs fail closed", () => {
  const result = declaredPrepaidFreeCapacity({
    provider: "anthropic",
    declaredPrepaidUsd: 50,
    consumptionUsd: Number.NaN,
    commitmentsUsd: 0,
    reservationsUsd: 0,
  });
  assert.equal(result.freeUsd, null);
  assert.equal(result.reason, "DECLARED_BUDGET_INPUT_INVALID");
});
