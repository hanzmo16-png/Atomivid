import test from "node:test";
import assert from "node:assert/strict";
import { estimateTypical30sReelCostUsd, evaluateReelEconomics } from "./reel-economics";

test("evaluateReelEconomics exposes Starter margin loss at default USD 1.50 spend cap", () => {
  const report = evaluateReelEconomics({
    env: {},
    observedElevenLabsUsdPer1kChars: 0.2,
  });
  assert.equal(report.configuredCapPerReelUsd, 1.5);
  const starter = report.plans.find((p) => p.planId === "starter")!;
  const pro = report.plans.find((p) => p.planId === "pro")!;
  const business = report.plans.find((p) => p.planId === "business")!;

  assert.equal(starter.profitableAtFullCap, false);
  assert.ok(starter.worstCasePerReelMarginUsd < 0);
  assert.equal(pro.profitableAtFullCap, true);
  assert.equal(business.profitableAtFullCap, true);
  assert.ok(report.warnings.some((w) => w.includes("Plan Starter")));
  assert.ok(report.warnings.some((w) => w.includes("ElevenLabs")));
});

test("lower spend cap restores full-cap profitability across all plans", () => {
  const report = evaluateReelEconomics({
    env: { REEL_MAX_PROVIDER_SPEND_USD: "0.75", PRICING_ELEVENLABS_USD_PER_1K_CHARS: "0.2" },
  });
  assert.ok(report.plans.every((p) => p.profitableAtFullCap));
  assert.equal(report.warnings.length, 0);
});

test("estimateTypical30sReelCostUsd doubles ElevenLabs portion when tariff goes from 0.10 to 0.20", () => {
  const low = estimateTypical30sReelCostUsd({
    scriptInputUsdPer1MTokens: 2,
    scriptOutputUsdPer1MTokens: 10,
    elevenLabsUsdPer1kChars: 0.1,
    renderUsdPerMinute: 0.006,
    musicUsdPerTrack: 0,
  });
  const high = estimateTypical30sReelCostUsd({
    scriptInputUsdPer1MTokens: 2,
    scriptOutputUsdPer1MTokens: 10,
    elevenLabsUsdPer1kChars: 0.2,
    renderUsdPerMinute: 0.006,
    musicUsdPerTrack: 0,
  });
  assert.ok(high - low > 0.05);
  assert.ok(high < 0.2);
});
