import test from "node:test";
import assert from "node:assert/strict";
import {
  buildFullCommercialPricingMatrix,
  estimateUniversalQuote,
  isQualityProfileId,
  plannedCinemaUltraVideoSeconds,
} from "./quality-profiles";

test("todos los productos visuales admiten exactamente los dos perfiles y mantienen precios pendientes", () => {
  assert.equal(isQualityProfileId("motion_studio"), true);
  assert.equal(isQualityProfileId("cinema_ultra"), true);
  assert.equal(isQualityProfileId("standard"), false);

  const matrix = buildFullCommercialPricingMatrix();
  for (const product of ["reels", "long_form", "video_podcast"] as const) {
    assert.equal(matrix[product].length, 4);
    for (const row of matrix[product]) {
      assert.equal(row.motion_studio.commercialPricingApproved, false);
      assert.equal(row.cinema_ultra.commercialPricingApproved, false);
      assert.ok(
        row.cinema_ultra.proposedCredits > row.motion_studio.proposedCredits,
        `${product} ${row.label}: Cinema Ultra debe consumir más créditos que Motion Studio`,
      );
      assert.ok(
        row.cinema_ultra.safeCostUsd > row.motion_studio.safeCostUsd,
        `${product} ${row.label}: Cinema Ultra debe reflejar mayor COGS que Motion Studio`,
      );
      assert.ok(row.motion_studio.projectedNetMarginPct >= 59);
      assert.ok(row.cinema_ultra.projectedNetMarginPct >= 59);
    }
  }
});

test("Long Form 30 min NO extrapola ingenuamente el costo de un Reel y conserva rentabilidad", () => {
  const heroSeconds = plannedCinemaUltraVideoSeconds("long_form", 1800);
  assert.equal(heroSeconds, 120, "30 min documental debe asignar ~120s de video IA estratégico (no 2,400s)");

  const motion30m = estimateUniversalQuote({ product: "long_form", profileId: "motion_studio", durationSeconds: 1800 });
  const cinema30m = estimateUniversalQuote({ product: "long_form", profileId: "cinema_ultra", durationSeconds: 1800 });

  assert.ok(cinema30m.aiVideoSharePct < 10, `share esperado <10%, obtenido ${cinema30m.aiVideoSharePct}%`);
  assert.ok(cinema30m.baseCostUsd < 40, `COGS estratégico esperado <$40, obtenido $${cinema30m.baseCostUsd}`);
  assert.ok(cinema30m.breakdown.voiceUsd > 5, "incluye voz ElevenLabs de 30 min");
  assert.ok(cinema30m.breakdown.renderInfraUsd > 0, "incluye renderizado");
  assert.ok(cinema30m.breakdown.storageAndEgressUsd > 0, "incluye almacenamiento/egreso");
  assert.ok(cinema30m.breakdown.stripeFeeAtSuggestedPriceUsd > 0, "incluye comisión financiera Stripe");
  assert.ok(cinema30m.proposedCredits > motion30m.proposedCredits);
});

test("Video Podcast preserva minutos de presentador/avatar y diferencia Motion Studio vs Cinema Ultra", () => {
  const motionPod = estimateUniversalQuote({
    product: "video_podcast",
    profileId: "motion_studio",
    durationSeconds: 1200,
    presenterMinutes: 4,
  });
  const cinemaPod = estimateUniversalQuote({
    product: "video_podcast",
    profileId: "cinema_ultra",
    durationSeconds: 1200,
    presenterMinutes: 4,
  });

  assert.equal(motionPod.presenterMinutes, 4);
  assert.equal(cinemaPod.presenterMinutes, 4);
  assert.ok(motionPod.breakdown.avatarUsd > 0);
  assert.equal(motionPod.breakdown.avatarUsd, cinemaPod.breakdown.avatarUsd);
  assert.equal(motionPod.aiVideoSecondsGenerated, 0);
  assert.ok(cinemaPod.aiVideoSecondsGenerated >= 30);
});
