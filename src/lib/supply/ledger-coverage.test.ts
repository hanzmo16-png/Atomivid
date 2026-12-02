import test from "node:test";
import assert from "node:assert/strict";
import { CROSS_PRODUCT_UNCOVERED_PROVIDERS, PROVIDER_LEDGER_COVERAGE, uncoveredProviders } from "./ledger-coverage";

const REQUIRED = ["elevenlabs", "heygen", "anthropic", "openai", "recraft", "flux"] as const;

test("all six certification providers are registered; only HeyGen is covered (paid-paths test + production contract)", () => {
  const names = PROVIDER_LEDGER_COVERAGE.map((row) => row.provider);
  assert.deepEqual(names, [...REQUIRED]);
  const gaps = REQUIRED.filter((p) => p !== "heygen");
  assert.deepEqual([...CROSS_PRODUCT_UNCOVERED_PROVIDERS], gaps);
  assert.deepEqual(uncoveredProviders(), gaps);
  assert.equal(PROVIDER_LEDGER_COVERAGE.find((row) => row.provider === "heygen")?.status, "covered");
});

test("HeyGen covered only with its evidence in the repository: the paid-path enumeration and no unguarded HeyGen script", async () => {
  const { readFileSync } = await import("node:fs");
  const paths = readFileSync("src/lib/supply/paid-paths.test.ts", "utf8");
  assert.match(paths, /"src\/lib\/video\/avatar\/pipeline\.ts": \{ cls: "pi_ledger"/);
  assert.match(paths, /"scripts\/podcast-3-0\/studio-worker\.ts": \{ cls: "studio_ledger"/);
  const unguarded = [...paths.matchAll(/"([^"]+)": \{ cls: "owner_unguarded"/g)].map((m) => m[1]);
  assert.ok(unguarded.every((f) => !/heygen|avatar/i.test(f)), "ningún script sin ledger paga a HeyGen");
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
