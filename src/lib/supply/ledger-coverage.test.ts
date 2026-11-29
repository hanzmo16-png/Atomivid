import test from "node:test";
import assert from "node:assert/strict";
import { CROSS_PRODUCT_UNCOVERED_PROVIDERS, PROVIDER_LEDGER_COVERAGE, uncoveredProviders } from "./ledger-coverage";

const REQUIRED = ["elevenlabs", "heygen", "anthropic", "openai", "recraft", "flux"] as const;

test("all six certification providers are registered and currently uncovered", () => {
  const names = PROVIDER_LEDGER_COVERAGE.map((row) => row.provider);
  assert.deepEqual(names, [...REQUIRED]);
  assert.deepEqual([...CROSS_PRODUCT_UNCOVERED_PROVIDERS], [...REQUIRED]);
  assert.deepEqual(uncoveredProviders(), [...REQUIRED]);
  assert.ok(PROVIDER_LEDGER_COVERAGE.every((row) => row.status === "gap"));
});

test("providers without a balance API are marked as such and never implied to be live wallets", () => {
  const anthropic = PROVIDER_LEDGER_COVERAGE.find((row) => row.provider === "anthropic");
  const openai = PROVIDER_LEDGER_COVERAGE.find((row) => row.provider === "openai");
  assert.equal(anthropic?.balanceApi, "no");
  assert.equal(openai?.balanceApi, "no");
  assert.match(anthropic?.balanceMethod ?? "", /ESTIMATED|declared prepaid/i);
  assert.match(openai?.balanceMethod ?? "", /ESTIMATED|declared prepaid/i);
});

test("recraft and flux share one fal.ai wallet in the registry", () => {
  const recraft = PROVIDER_LEDGER_COVERAGE.find((row) => row.provider === "recraft");
  const flux = PROVIDER_LEDGER_COVERAGE.find((row) => row.provider === "flux");
  assert.equal(recraft?.balanceApi, "yes");
  assert.equal(flux?.balanceApi, "yes");
  assert.match(recraft?.balanceMethod ?? "", /fal\.ai/);
  assert.match(flux?.balanceMethod ?? "", /fal\.ai/);
  assert.match(recraft?.balanceMethod ?? "", /Do not double-count|do not double-count/);
});

test("a covered status requires an explicit gap-free record — the registry does not invent coverage", () => {
  // If a future change marks a provider covered while leaving a gap field,
  // this test fails. Coverage is a deliberate, documented promotion.
  for (const row of PROVIDER_LEDGER_COVERAGE) {
    if (row.status === "covered") {
      assert.equal(row.gap, undefined, `${row.provider} cannot be covered while a gap remains`);
    }
  }
});
