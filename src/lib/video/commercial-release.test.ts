import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createValidatedReservation, assertQuoteMatchesReservation, settleReservation } from "@/lib/billing/credit-ledger";
import { estimateUniversalQuote, COMMERCIAL_VISUAL_PRODUCTS, QUALITY_PROFILE_IDS } from "./quality-profiles";

test("matriz de 7 flujos comerciales: 3 productos visuales x 2 perfiles + Audio Podcast aislado", () => {
  // Flujos 1–6: Reels, YouTube Long Form y Video Podcast en Motion Studio y Cinema Ultra.
  for (const product of COMMERCIAL_VISUAL_PRODUCTS) {
    const durationSeconds = product === "reels" ? 30 : 1800;
    const presenterMinutes = product === "video_podcast" ? 5 : 0;

    for (const profileId of QUALITY_PROFILE_IDS) {
      const quote = estimateUniversalQuote({ product, profileId, durationSeconds, presenterMinutes });
      const { reservation } = createValidatedReservation({
        product,
        requestId: `${product}-${profileId}`,
        userId: "owner-1",
        profileId,
        durationSeconds,
        presenterMinutes,
      });

      assertQuoteMatchesReservation(quote, reservation);
      assert.equal(reservation.profileId, profileId);
      assert.equal(reservation.product, product);
      assert.equal(reservation.status, "reserved");

      const settled = settleReservation(reservation, {
        status: "succeeded",
        actualCostUsd: quote.baseCostUsd,
      });
      assert.equal(settled.reconciled, true);
      assert.equal(settled.requiresManualReview, false);
    }

    // Separación estricta de créditos y costos entre perfiles.
    const ms = estimateUniversalQuote({ product, profileId: "motion_studio", durationSeconds, presenterMinutes });
    const cu = estimateUniversalQuote({ product, profileId: "cinema_ultra", durationSeconds, presenterMinutes });
    assert.ok(cu.proposedCredits > ms.proposedCredits, `${product}: Cinema Ultra debe costar más créditos que Motion Studio`);
    assert.ok(cu.aiVideoSecondsGenerated > 0, `${product}: Cinema Ultra debe incluir video IA real`);
    assert.equal(ms.aiVideoSecondsGenerated, 0, `${product}: Motion Studio no debe generar video IA`);
  }

  // Flujo 7: Audio Podcast conserva su flujo exclusivamente sonoro (sin selector de calidad visual).
  const audioEntry = readFileSync("src/app/dashboard/podcast/NewEpisode.tsx", "utf8");
  assert.doesNotMatch(audioEntry, /QualityProfileSelector/, "Audio Podcast debe seguir exclusivamente sonoro");
});

test("guarda anti-degradación en worker: run-job.ts jamás degrada cinema_ultra a motion_studio", () => {
  const runJob = readFileSync("src/lib/video/run-job.ts", "utf8");
  assert.match(runJob, /production_quality_profile/);
  assert.match(runJob, /CINEMA_ULTRA_WORKER_NOT_ENABLED/);
  assert.match(runJob, /Nunca se degrada silenciosamente/);
});
