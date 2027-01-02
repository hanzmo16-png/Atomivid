import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  ART_DIRECTION_VERSION,
  assertNotProtectedOverwrite,
  AUDIO_POLICY_VERSION,
  buildGoldenStandardEconomicMatrix,
  buildSidechainAudioFiltergraph,
  calculateRealMotionSharePct,
  evaluateCinematicQualityRubric,
  GOLDEN_MASTER_HASH,
  isProtectedReferenceId,
  NICHE_ART_DIRECTION_BIBLE,
  PREMIUM_REELS_GOLDEN_MASTER_V1,
  PROHIBITED_VISUAL_DEFECTS,
  QUALITY_POLICY_VERSION,
  STANDARD_VERSION,
  SUBTITLE_POLICY_VERSION,
  YOUTUBE_LONG_FORM_CINEMATIC_PREMIUM_V1,
} from "./cinematic-quality-standard";

describe("ATOMIVID_PREMIUM_CINEMATIC_QUALITY_STANDARD_V1", () => {
  it("pins immutable Golden Master V1 metadata, hash, and version constants", () => {
    assert.equal(STANDARD_VERSION, "ATOMIVID_PREMIUM_CINEMATIC_QUALITY_STANDARD_V1");
    assert.equal(QUALITY_POLICY_VERSION, "1.0.0");
    assert.equal(ART_DIRECTION_VERSION, "1.0.0");
    assert.equal(AUDIO_POLICY_VERSION, "1.0.0");
    assert.equal(SUBTITLE_POLICY_VERSION, "1.0.0");
    assert.equal(GOLDEN_MASTER_HASH, "4fc2f71179027178a2a131222a09d32968e28c72f09fd7a8ac2551f592bbb6e4");
    assert.equal(PREMIUM_REELS_GOLDEN_MASTER_V1.requestId, "c1a00013-0000-4000-8000-000000002026");
    assert.equal(PREMIUM_REELS_GOLDEN_MASTER_V1.metrics.finalDurationSeconds, 57.58);
    assert.equal(PREMIUM_REELS_GOLDEN_MASTER_V1.metrics.totalCompositions, 15);
    assert.equal(PREMIUM_REELS_GOLDEN_MASTER_V1.metrics.subtitleCues, 21);
    assert.equal(PREMIUM_REELS_GOLDEN_MASTER_V1.economics.totalUsd, 1.9282);
    assert.equal(Object.isFrozen(PREMIUM_REELS_GOLDEN_MASTER_V1), true);
  });

  it("blocks overwrite or deletion of Golden Master and preserved references", () => {
    assert.equal(isProtectedReferenceId("c1a00013-0000-4000-8000-000000002026"), true);
    assert.equal(isProtectedReferenceId("c1a0000f-0000-4000-8000-000000002026"), true);
    assert.equal(isProtectedReferenceId("c1a0000c-0000-4000-8000-000000002026"), true);
    assert.equal(isProtectedReferenceId("some-new-customer-id"), false);
    assert.throws(() => assertNotProtectedOverwrite("c1a00013-0000-4000-8000-000000002026", "delete"), /GOLDEN_MASTER_PROTECTED/);
    assert.doesNotThrow(() => assertNotProtectedOverwrite("some-new-customer-id", "delete"));
  });

  it("defines differentiated art direction for all 15 niches and prohibits visual defects", () => {
    assert.equal(Object.keys(NICHE_ART_DIRECTION_BIBLE).length, 15);
    for (const entry of Object.values(NICHE_ART_DIRECTION_BIBLE)) {
      assert.ok(entry.palette.length > 0 && entry.lighting.length > 0 && entry.lenses.length > 0);
    }
    assert.ok(PROHIBITED_VISUAL_DEFECTS.includes("defective_anatomy"));
    assert.ok(PROHIBITED_VISUAL_DEFECTS.includes("watermarks"));
  });

  it("enforces YouTube Long Form Cinematic Premium V1 targets across 5-30 min", () => {
    assert.deepEqual(YOUTUBE_LONG_FORM_CINEMATIC_PREMIUM_V1.supportedDurationsMinutes, [5, 10, 15, 20, 25, 30]);
    assert.deepEqual(YOUTUBE_LONG_FORM_CINEMATIC_PREMIUM_V1.compositionTargets[5], { min: 50, max: 75 });
    assert.deepEqual(YOUTUBE_LONG_FORM_CINEMATIC_PREMIUM_V1.compositionTargets[30], { min: 300, max: 450 });
    assert.equal(YOUTUBE_LONG_FORM_CINEMATIC_PREMIUM_V1.cinemaUltraFloor.minRealMotionPct, 70);
    assert.equal(YOUTUBE_LONG_FORM_CINEMATIC_PREMIUM_V1.cinemaUltraFloor.maxSingleImageHoldSec, 7);
    assert.equal(YOUTUBE_LONG_FORM_CINEMATIC_PREMIUM_V1.cinemaUltraFloor.maxDuplicateSharePct, 5);
    assert.equal(YOUTUBE_LONG_FORM_CINEMATIC_PREMIUM_V1.cinemaUltraFloor.minMusicTracksFor10MinPlus, 3);
    assert.equal(YOUTUBE_LONG_FORM_CINEMATIC_PREMIUM_V1.cinemaUltraFloor.budgetCapUsd, 26);
  });

  it("distinguishes real video motion from Ken Burns digital zoom", () => {
    const res = calculateRealMotionSharePct([
      { kind: "ai_video", durationSec: 10 },
      { kind: "stock_video", durationSec: 60 },
      { kind: "digital_camera_motion", durationSec: 30 },
    ]);
    assert.equal(res.totalSec, 100);
    assert.equal(res.realVideoSec, 70);
    assert.equal(res.realMotionPct, 70);
  });

  it("regression: audio filtergraph always includes asplit=2[v1][v2] (fixes 53310409464 bug)", () => {
    const g = buildSidechainAudioFiltergraph({ durationSec: 57.59 });
    assert.match(g, /asplit=2\[v1\]\[v2\]/);
    assert.match(g, /\[m\]\[v1\]sidechaincompress=/);
    assert.match(g, /\[v2\]\[md\]amix=/);
    assert.match(g, /loudnorm=I=-16:TP=-1\.5:LRA=11/);
  });

  it("blocks delivery on critical defects even if rubric average score is high", () => {
    const pass = evaluateCinematicQualityRubric({
      scores: {
        narrative: 93,
        editorial: 92,
        artDirection: 94,
        visualQuality: 92,
        visualDiversity: 88,
        motionAndPacing: 91,
        audio: 92,
        subtitles: 96,
      },
      criticalDefects: [],
    });
    assert.equal(pass.passed, true);

    const blocked = evaluateCinematicQualityRubric({
      scores: {
        narrative: 98,
        editorial: 98,
        artDirection: 98,
        visualQuality: 98,
        visualDiversity: 98,
        motionAndPacing: 98,
        audio: 98,
        subtitles: 98,
      },
      criticalDefects: ["subtitle_missing_or_failed"],
    });
    assert.equal(blocked.passed, false);
    assert.equal(blocked.blockedByCriticalDefects, true);
  });

  it("builds full economic matrix for Reels (15-90s) and Long Form (5-30m) separating measured vs modeled", () => {
    const m = buildGoldenStandardEconomicMatrix();
    assert.equal(m.filter((x) => x.product === "reels_premium").length, 5);
    assert.equal(m.filter((x) => x.product === "youtube_long_form").length, 7);
    const gm = m.find((x) => x.product === "reels_premium" && x.durationLabel === "60s")!;
    assert.equal(gm.basis, "MEASURED");
    assert.equal(gm.totalCostUsd, 1.9282);
    const civ = m.find((x) => x.product === "youtube_long_form" && x.durationLabel === "22.42m (Civ V2)")!;
    assert.equal(civ.basis, "MEASURED");
    assert.equal(civ.totalCostUsd, 23.56);
    const lf25 = m.find((x) => x.product === "youtube_long_form" && x.durationLabel === "25m")!;
    assert.equal(lf25.basis, "MODELED");
    assert.equal(lf25.totalCostUsd, 24.1);
    const lf30 = m.find((x) => x.product === "youtube_long_form" && x.durationLabel === "30m")!;
    assert.equal(lf30.basis, "MODELED");
    assert.equal(lf30.totalCostUsd, 25.65);
  });
});
