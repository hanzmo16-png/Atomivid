import test from "node:test";
import assert from "node:assert/strict";
import {
  REEL_PROFILES,
  buildReelPricingProposalMatrix,
  estimateReelProfileQuote,
  isReelProductionProfileId,
} from "./reel-profiles";

test("ambos perfiles comerciales están definidos y mantienen precios comerciales pendientes de aprobación", () => {
  assert.equal(isReelProductionProfileId("motion_studio"), true);
  assert.equal(isReelProductionProfileId("cinema_ultra"), true);
  assert.equal(isReelProductionProfileId("legacy_stock"), false);

  assert.equal(REEL_PROFILES.motion_studio.commercialPricingApproved, false);
  assert.equal(REEL_PROFILES.cinema_ultra.commercialPricingApproved, false);
  assert.equal(REEL_PROFILES.motion_studio.sampleUrl, "/api/reel/sample/motion_studio");
  assert.equal(REEL_PROFILES.cinema_ultra.sampleUrl, "/api/reel/sample/cinema_ultra");
});

test("estimación 30s se alinea con los costos reales observados en V4 y V7", () => {
  const motion30 = estimateReelProfileQuote("motion_studio", 30);
  assert.equal(motion30.visualAssetCount, 8);
  assert.equal(motion30.rawVideoSeconds, 0);
  assert.ok(motion30.estimatedBaseCostUsd >= 0.40 && motion30.estimatedBaseCostUsd <= 0.50,
    `motion 30s base cost esperado ~0.45, obtenido ${motion30.estimatedBaseCostUsd}`);
  assert.equal(motion30.proposedCredits, 2);
  assert.equal(motion30.pricingStatus, "proposal_pending_approval");

  const cinema30 = estimateReelProfileQuote("cinema_ultra", 30);
  assert.equal(cinema30.visualAssetCount, 14);
  assert.equal(cinema30.rawVideoSeconds, 40);
  assert.ok(cinema30.breakdown.visualsUsd === 5.4,
    `cinema 30s visuals esperado exacto $5.40 (20s Veo + 20s Gen-4.5), obtenido ${cinema30.breakdown.visualsUsd}`);
  assert.ok(cinema30.estimatedBaseCostUsd >= 5.45 && cinema30.estimatedBaseCostUsd <= 5.65,
    `cinema 30s base cost esperado ~5.53, obtenido ${cinema30.estimatedBaseCostUsd}`);
  assert.equal(cinema30.proposedCredits, 12);
  assert.equal(cinema30.pricingStatus, "proposal_pending_approval");
});

test("costos, créditos y precios sugeridos escalan monotónicamente y preservan margen >= 59% en todas las duraciones", () => {
  const matrix = buildReelPricingProposalMatrix();
  assert.equal(matrix.length, 4);

  for (let i = 0; i < matrix.length; i++) {
    const row = matrix[i];
    assert.ok(row.cinema_ultra.estimatedSafeCostUsd > row.motion_studio.estimatedSafeCostUsd);
    assert.ok(row.cinema_ultra.proposedCredits > row.motion_studio.proposedCredits);
    assert.ok(row.motion_studio.projectedNetMarginPct >= 59);
    assert.ok(row.cinema_ultra.projectedNetMarginPct >= 59);

    if (i > 0) {
      const prev = matrix[i - 1];
      assert.ok(row.motion_studio.estimatedSafeCostUsd > prev.motion_studio.estimatedSafeCostUsd);
      assert.ok(row.cinema_ultra.estimatedSafeCostUsd > prev.cinema_ultra.estimatedSafeCostUsd);
      assert.ok(row.motion_studio.suggestedMinRetailUsd > prev.motion_studio.suggestedMinRetailUsd);
      assert.ok(row.cinema_ultra.suggestedMinRetailUsd > prev.cinema_ultra.suggestedMinRetailUsd);
    }
  }
});
