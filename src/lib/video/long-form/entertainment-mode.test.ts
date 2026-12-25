import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  BRIAN_VOICE_REFERENCE,
  buildEntertainmentNarrativeGuidance,
  ENTERTAINMENT_MODE_TARGETS,
  estimateEntertainmentProductionCost,
  evaluateCreativeCommercialGate,
  resolveDocumentaryVoiceId,
  selectSceneEditingIntent,
  THERMOPYLAE_VOICE_REFERENCE,
} from "./entertainment-mode";
import { allocateWithImagePriority, prioritizeOriginalImages } from "./image-priority";
import {
  buildEntertainmentSoundScore,
  CINEMA_MIX_LEVELS,
  evaluateFinalMp4AudioAudibility,
  parseSilenceDetectTotalSeconds,
  parseVolumeDetectMeanDb,
  selectEntertainmentSoundtrackPalette,
} from "./sound-design";
import { buildVisualReport } from "./visual-report";
import { memoryShotAssetStore } from "./durable-shot-assets";
import { DocumentAssetRegistry } from "./asset-identity";
import { memoryBudgetStore, ProductionBudget } from "./production-budget";
import { emptyAiVideoLedgerState, getAiVideoCostConfig } from "./ai-video-cost-guard";
import { executeShot } from "./shot-executor";
import type { AllocatedShot } from "./production-plan";
import type { FootageProvider, ImageProvider } from "@/lib/providers/types";
import type { BeatType, Shot } from "./types";

const THIS_DIR = path.dirname(fileURLToPath(import.meta.url));

test("Brian (nPczCjzI2devNBz1zQrb) is default voice, NOT David and NOT cloned owner voice", () => {
  assert.equal(BRIAN_VOICE_REFERENCE.voiceId, "nPczCjzI2devNBz1zQrb");
  assert.equal(BRIAN_VOICE_REFERENCE.label, "Brian");
  assert.equal(BRIAN_VOICE_REFERENCE.clonedVoiceForbiddenAsDefault, "CeFSZuaHs4SxcBxb9nCr");
  assert.notEqual(BRIAN_VOICE_REFERENCE.voiceId, THERMOPYLAE_VOICE_REFERENCE.voiceId);

  const def = resolveDocumentaryVoiceId();
  assert.equal(def.voiceId, "nPczCjzI2devNBz1zQrb");
  assert.equal(def.source, "brian_reference");
  assert.equal(def.isClonedOwnerVoice, false);

  const cloned = resolveDocumentaryVoiceId("CeFSZuaHs4SxcBxb9nCr");
  assert.equal(cloned.isClonedOwnerVoice, true);
  assert.equal(cloned.source, "explicit_override");

  assert.throws(
    () => resolveDocumentaryVoiceId("CeFSZuaHs4SxcBxb9nCr", { forbidClonedOwnerVoice: true }),
    /voz clonada del propietario/i,
  );
});

test("evaluateCreativeCommercialGate REJECTS the real 2039d475 static slideshow profile even with technicalPass=true", () => {
  const res = evaluateCreativeCommercialGate({
    technicalPass: true,
    durationSeconds: 1891.56,
    trueMotionSeconds: 0, // 0 real video clips!
    presentationMotionSeconds: 1879.6, // 214 Recraft stills + 74 ken_burns_image (DOES NOT count!)
    staticSeconds: 11.25,
    cardSeconds: 11.25,
    openingTrueMotionSeconds: 0,
    openingDurationSeconds: 30,
    uniqueAssetCount: 288,
    totalVisualSceneCount: 288,
    openingNarration: "En este video vamos a hablar sobre la astronomía y la expansión del universo.",
    title: "Los grandes misterios del universo",
    titleThumbnailHookAligned: false,
    curiosityEventCount: 6,
    scenesWithIntentCount: 120,
    totalSceneCount: 289,
    voiceId: "CeFSZuaHs4SxcBxb9nCr", // cloned owner voice
    integratedLufs: -16.02,
    truePeakDbtp: -2.07,
    effectCueCount: 0,
    dramaticSilenceCount: 0,
  });

  assert.equal(res.technicalPass, true);
  assert.equal(res.creativeCommercialPass, false);
  assert.equal(res.approvedForCommercialRelease, false);
  assert.equal(res.verdict, "REJECTED_CREATIVE");
  assert.equal(res.metrics.trueMotionShare, 0);
  assert.ok(res.blockers.some((b) => b.includes("TRUE_MOTION=0.0%")));
  assert.ok(res.blockers.some((b) => b.includes("Voz clonada del propietario")));
  assert.ok(res.blockers.some((b) => b.includes("Diseño sonoro plano")));
  assert.ok(res.blockers.some((b) => b.includes("académico")));
});

test("evaluateCreativeCommercialGate APPROVES a high-retention entertainment production meeting all 7 criteria", () => {
  const res = evaluateCreativeCommercialGate({
    technicalPass: true,
    durationSeconds: 180,
    trueMotionSeconds: 126, // 70% real moving video!
    presentationMotionSeconds: 48,
    staticSeconds: 4,
    cardSeconds: 2,
    openingTrueMotionSeconds: 25, // 83.3% in first 30 s!
    openingDurationSeconds: 30,
    uniqueAssetCount: 34,
    totalVisualSceneCount: 36,
    openingNarration: "¿Y si la primera señal de una civilización extraterrestre ya hubiera pasado frente a nosotros y nadie hubiera sabido reconocerla?",
    title: "¿Ya Nos Contactaron? La Señal Que Nadie Supo Leer",
    titleThumbnailHookAligned: true,
    curiosityEventCount: 5, // ~1.67 loops/min (every ~36 s!)
    scenesWithIntentCount: 35,
    totalSceneCount: 36,
    voiceId: BRIAN_VOICE_REFERENCE.voiceId,
    integratedLufs: -16.0,
    truePeakDbtp: -1.6,
    effectCueCount: 6,
    dramaticSilenceCount: 3,
    distinctMusicTrackCount: 4,
    ambienceCoverageShare: 0.96,
    effectiveMusicDbUnderVoice: -12.6,
    crescendoArcCount: 3,
    measuredMusicGapDb: -24.5,
    unintendedSilenceSeconds: 0,
  });

  assert.equal(res.approvedForCommercialRelease, true);
  assert.equal(res.verdict, "APPROVED");
  assert.equal(res.blockers.length, 0);
  assert.ok(res.metrics.trueMotionShare >= ENTERTAINMENT_MODE_TARGETS.minTrueMotionShare);
  assert.ok(res.metrics.openingTrueMotionShare >= ENTERTAINMENT_MODE_TARGETS.openingMinTrueMotionShare);
});

test("prioritizeOriginalImages preserves stock_video shots when preserveMovingVideo=true", () => {
  const shots: Shot[] = [
    { id: "s1", beatId: "b1", startSec: 0, endSec: 6, durationSec: 6, type: "stock_video", source: "stock", assetId: "a1", visualIntent: "moving nebula", motion: "cut", captionText: "", license: "", attribution: "", dedupKey: "k1", status: "planned", validationStatus: "pending", anchoredVisual: { description: "moving deep space nebula", motion: false, beatClass: "PLACE" } },
    { id: "s2", beatId: "b2", startSec: 40, endSec: 46, durationSec: 6, type: "ken_burns_image", source: "stock", assetId: "a2", visualIntent: "radio telescope", motion: "ken_burns", captionText: "", license: "", attribution: "", dedupKey: "k2", status: "planned", validationStatus: "pending", anchoredVisual: { description: "radio telescope dish under stars", motion: false, beatClass: "PLACE" } },
  ];
  const beatTypes = new Map<string, BeatType>([["b1", "hook"], ["b2", "setup"]]);

  const legacy = prioritizeOriginalImages(shots, beatTypes, 1);
  assert.equal(legacy.shots[0].type, "generated_placeholder", "legacy behavior unchanged");

  const videoFirst = prioritizeOriginalImages(shots, beatTypes, 1, new Set(), { preserveMovingVideo: true });
  assert.equal(videoFirst.shots[0].type, "stock_video", "moving video MUST remain stock_video");
  assert.equal(videoFirst.shots[1].type, "generated_placeholder", "non-video slot gets the AI illustration");
});

test("executeShot with preferVideoForStock=true requests real moving video first on non-archival scenes", async () => {
  let videoSearched = 0;
  let imageSearched = 0;
  const fakeFootage: FootageProvider = {
    name: "pexels-video-first",
    async fetchFootage() {
      throw new Error("unexpected fetchFootage");
    },
    async searchVideoCandidates() {
      videoSearched += 1;
      return [{
        url: "https://example.test/space.mp4",
        sourceId: "vid-1",
        width: 1920,
        height: 1080,
        durationSeconds: 12,
        description: "deep space nebula moving cosmic clouds",
        mediaType: "video",
        mimeType: "video/mp4",
        extension: "mp4",
      }];
    },
    async searchImageCandidates() {
      imageSearched += 1;
      return [];
    },
    async downloadFootage() {
      return Buffer.from("00000018ftypmp42" + "x".repeat(2048));
    },
  };
  const noopImage: ImageProvider = {
    name: "fixture",
    capabilities: { id: "fixture", models: ["fixture"], formats: ["image/png"], aspectRatios: ["16:9"], timeoutMs: 1000, maxRetries: 0 },
    isAvailable: () => false,
    async generateImage() {
      throw new Error("unused");
    },
  };

  const shot: AllocatedShot = {
    id: "v-shot-1",
    beatId: "b1",
    startSec: 0,
    endSec: 5,
    durationSec: 5,
    type: "ken_burns_image",
    plannedType: "ken_burns_image",
    source: "stock",
    assetId: "a1",
    visualIntent: "deep space nebula moving cosmic clouds",
    motion: "ken_burns",
    captionText: "¿Y si ya nos observaron?",
    license: "resolved-at-execution",
    attribution: "",
    dedupKey: "dk1",
    status: "planned",
    validationStatus: "pending",
    anchoredVisual: { description: "deep space nebula moving cosmic clouds", motion: true, beatClass: "PLACE" },
  };

  const { store } = memoryShotAssetStore();
  const budget = await ProductionBudget.open(memoryBudgetStore(), { maxAiImageGenerations: 0, maxAiVideoClips: 0, maxGenerativeUsd: 0 });
  const res = await executeShot(
    shot,
    {
      topic: "Señal extraterrestre",
      footageProvider: fakeFootage,
      imageProvider: noopImage,
      store,
      budget,
      units: { imageUsd: 0.04, veoClipUsd: 0, veoBilledSeconds: 0 },
      aiVideoCostConfig: getAiVideoCostConfig(),
      totalDurationSec: 180,
      requireReal: false,
      visualPipeline: "anchored_v1",
      registry: new DocumentAssetRegistry(),
      preferVideoForStock: true,
      identify: async () => ({ sha256: "a".repeat(64) }),
      uploadAsset: async (path: string) => ({ url: `https://storage.test/${path}`, objectPath: path }),
      checkVisual: async () => ({ valid: true }),
    } as never,
    emptyAiVideoLedgerState(),
  );

  assert.ok(videoSearched >= 1, "must query video catalog first when preferVideoForStock=true");
  assert.equal(res.executedType, "stock_video");
  assert.equal(imageSearched >= 0, true);
});

test("buildEntertainmentSoundScore inserts dramatic silence dips before twists/payoffs and emits valid SFX cues", () => {
  const score = buildEntertainmentSoundScore({
    musicUrl: "https://example.test/score.mp3",
    durationSeconds: 180,
    sourceDurationSeconds: 82.035063,
    topic: "¿Ya nos enviaron una señal?",
    niche: "mystery",
    beats: [
      { id: "b1", startSeconds: 0, endSeconds: 30, type: "hook", emotionalTone: "tense", tension: "rise" },
      { id: "b2", startSeconds: 30, endSeconds: 75, type: "context", emotionalTone: "mysterious" },
      { id: "b3", startSeconds: 75, endSeconds: 120, type: "twist", emotionalTone: "dramatic", tension: "rise" },
      { id: "b4", startSeconds: 120, endSeconds: 155, type: "insight", emotionalTone: "wonder", tension: "reflection" },
      { id: "b5", startSeconds: 155, endSeconds: 180, type: "payoff", emotionalTone: "dramatic", tension: "rise" },
    ],
    sfxUrls: {
      sub_drop: "https://example.test/sfx/sub-drop.mp3",
      riser: "https://example.test/sfx/riser.mp3",
      impact: "https://example.test/sfx/impact.mp3",
      whoosh: "https://example.test/sfx/whoosh.mp3",
      mystery_pulse: "https://example.test/sfx/pulse.mp3",
    },
  });

  assert.ok(score.diagnostics.dramaticSilenceCount >= 2);
  assert.ok(score.diagnostics.effectCueCount >= 4);
  for (const cue of score.cues) {
    assert.ok(cue.startSeconds >= 0 && cue.endSeconds > cue.startSeconds && cue.endSeconds <= 180);
    if (cue.role === "music") {
      assert.ok((cue.sourceStartSeconds ?? 0) < 72.1, "music offset stays safely inside 82s track");
    }
  }
});

test("selectSceneEditingIntent, narrative guidance, and cost estimator reflect entertainment targets", () => {
  const guidance = buildEntertainmentNarrativeGuidance("El enigma de la señal Wow!", 3);
  assert.ok(guidance.includes("0–5 s"));
  assert.ok(guidance.includes("30–60 s"));
  assert.ok(guidance.includes("hipótesis"));

  const opening = selectSceneEditingIntent(
    { id: "o1", beatId: "b1", startSec: 2, endSec: 6, type: "stock_video", anchoredVisual: { description: "radar dish", motion: true, beatClass: "PLACE" } },
    "hook",
    0,
  );
  assert.equal(opening.intent, "accelerate");
  assert.equal(opening.preferVideo, true);

  const evidence = selectSceneEditingIntent(
    { id: "e1", beatId: "b2", startSec: 50, endSec: 56, type: "ken_burns_image", anchoredVisual: { description: "original printout", motion: false, beatClass: "EVIDENCE" } },
    "setup",
    5,
  );
  assert.equal(evidence.intent, "detail");
  assert.equal(evidence.preferVideo, false);

  const pilot3mRunway = estimateEntertainmentProductionCost({
    durationMinutes: 3,
    label: "Muestra 3 min (stock video + Brian + 2 clips Runway)",
    includeScript: true,
    aiVideoClipsCount: 2,
    aiVideoClipUsd: 0.5,
    recraftHeroStillsCount: 4,
  });
  assert.ok(pilot3mRunway.renderInfraUsd > 0, "must include real render compute cost");
  assert.ok(pilot3mRunway.renderTimeoutCeilingUsd >= pilot3mRunway.renderInfraUsd);
  assert.ok(pilot3mRunway.contingencyUsd > 0);
  assert.equal(pilot3mRunway.totalWithContingencyUsd, Math.round((pilot3mRunway.totalEstimatedUsd + pilot3mRunway.contingencyUsd) * 10000) / 10000);
  assert.ok(pilot3mRunway.totalEstimatedUsd > 1.75 && pilot3mRunway.totalEstimatedUsd < 2.15);
  assert.equal(pilot3mRunway.stockVideoPexelsUsd, 0);

  const pilot3mVeo = estimateEntertainmentProductionCost({
    durationMinutes: 3,
    label: "Muestra 3 min (stock video + Brian + 2 clips Veo)",
    includeScript: true,
    aiVideoClipsCount: 2,
    aiVideoClipUsd: 0.96,
    recraftHeroStillsCount: 4,
  });
  assert.ok(pilot3mVeo.totalEstimatedUsd > pilot3mRunway.totalEstimatedUsd + 0.8);
});

test("allocateWithImagePriority forwards preserveMovingVideo across rounds", () => {
  const shots: Shot[] = [
    { id: "v1", beatId: "b1", startSec: 0, endSec: 6, durationSec: 6, type: "stock_video", source: "stock", assetId: "a1", visualIntent: "moving nebula", motion: "cut", captionText: "", license: "", attribution: "", dedupKey: "k1", status: "planned", validationStatus: "pending", anchoredVisual: { description: "moving deep space nebula", motion: true, beatClass: "PLACE" } },
    { id: "i1", beatId: "b2", startSec: 40, endSec: 46, durationSec: 6, type: "ken_burns_image", source: "stock", assetId: "a2", visualIntent: "radio dish", motion: "ken_burns", captionText: "", license: "", attribution: "", dedupKey: "k2", status: "planned", validationStatus: "pending", anchoredVisual: { description: "radio telescope dish", motion: false, beatClass: "PLACE" } },
  ];
  const beatTypes = new Map<string, BeatType>([["b1", "hook"], ["b2", "setup"]]);

  const legacy = allocateWithImagePriority(shots, beatTypes, 1, (s) => ({ shots: s }));
  assert.equal(legacy.allocation.shots[0].type, "generated_placeholder");

  const videoFirst = allocateWithImagePriority(shots, beatTypes, 1, (s) => ({ shots: s }), { preserveMovingVideo: true });
  assert.equal(videoFirst.allocation.shots[0].type, "stock_video");
  assert.equal(videoFirst.allocation.shots[1].type, "generated_placeholder");
});

test("buildVisualReport persists creativeGate separately from technical summary", () => {
  const gate = evaluateCreativeCommercialGate({
    technicalPass: true,
    durationSeconds: 180,
    trueMotionSeconds: 0,
    presentationMotionSeconds: 180,
    staticSeconds: 0,
    cardSeconds: 0,
    openingTrueMotionSeconds: 0,
    openingDurationSeconds: 30,
    uniqueAssetCount: 1,
    totalVisualSceneCount: 1,
    openingNarration: "En este video vamos a explicar la señal.",
    title: "Señal misteriosa",
    titleThumbnailHookAligned: false,
    curiosityEventCount: 0,
    scenesWithIntentCount: 0,
    totalSceneCount: 1,
    voiceId: BRIAN_VOICE_REFERENCE.voiceId,
    integratedLufs: null,
    truePeakDbtp: null,
    effectCueCount: 0,
    dramaticSilenceCount: 0,
  });

  const report = buildVisualReport({
    requestId: "req-test",
    planVersion: 4,
    topic: "Señal misteriosa",
    shots: [],
    executions: [],
    creativeGate: gate,
  });
  assert.equal(report.creativeGate?.verdict, "REJECTED_CREATIVE");
  assert.equal(report.creativeGate?.approvedForCommercialRelease, false);
});

test("V6 entertainment mode is ACTUALLY wired end-to-end across produce.ts, image-priority.ts, documentary-script.ts, and script-jobs.ts", () => {
  const produceSrc = fs.readFileSync(path.join(THIS_DIR, "produce.ts"), "utf8");
  const scriptSrc = fs.readFileSync(path.join(THIS_DIR, "documentary-script.ts"), "utf8");
  const scriptJobsSrc = fs.readFileSync(path.join(THIS_DIR, "script-jobs.ts"), "utf8");
  const imgPrioritySrc = fs.readFileSync(path.join(THIS_DIR, "image-priority.ts"), "utf8");

  // produce.ts wiring
  assert.ok(produceSrc.includes("resolveDocumentaryVoiceId(runtime.voiceId, { forbidClonedOwnerVoice: true })"));
  assert.ok(produceSrc.includes("withChosenVoice(providers ?? resolveLongFormProviders(\"real\"), effectiveVoiceId"));
  assert.ok(produceSrc.includes("getVoiceIdentity(lang === \"en\" ? \"en\" : \"es\", effectiveVoiceId)"));
  assert.ok(produceSrc.includes("{ preserveMovingVideo: entertainmentMode }"));
  assert.ok(produceSrc.includes("selectSceneEditingIntent(s, beatTypeById.get(s.beatId), idx)"));
  assert.ok(produceSrc.includes("preferVideoForStock: true"));
  assert.ok(produceSrc.includes("selectEntertainmentSoundtrackPalette("));
  assert.ok(produceSrc.includes("buildEntertainmentSoundScore({"));
  assert.ok(produceSrc.includes("musicTracks: soundtrackTracks"));
  assert.ok(produceSrc.includes("verifyFinalMp4Soundtrack("));
  assert.ok(produceSrc.includes("measuredMusicGapDb: audioAudit.gapMeanDb"));
  assert.ok(produceSrc.includes("evaluateCreativeCommercialGate({"));
  assert.ok(produceSrc.includes("integratedLufs: mastering.after.integratedLufs"));
  assert.ok(produceSrc.includes("visualReport.creativeGate = creativeGate"));

  // image-priority.ts forwarding
  assert.ok(imgPrioritySrc.includes("prioritizeOriginalImages(shots, beatTypes, maxImages, excluded, opts)"));

  // script generator + script jobs wiring
  assert.ok(scriptSrc.includes("buildEntertainmentNarrativeGuidance("));
  assert.ok(scriptSrc.includes("ENTERTAINMENT_REVIEWER_DIRECTIVES"));
  assert.ok(scriptJobsSrc.includes("styleMode"));
});

test("cinema mixProfile uses dynamic ducking under speech (cap 0.28) and restores emotional swell in pauses (cap 0.55), in exact parity with remotion/long-form-direction.ts", () => {
  const dirSrc = fs.readFileSync(path.join(THIS_DIR, "../../../../remotion/long-form-direction.ts"), "utf8");
  assert.ok(dirSrc.includes(`musicBase: ${CINEMA_MIX_LEVELS.musicBase}`), "musicBase must match Remotion");
  assert.ok(dirSrc.includes(`speechMusicGainCap: ${CINEMA_MIX_LEVELS.speechMusicGainCap}`), "speechMusicGainCap must match Remotion");
  assert.ok(dirSrc.includes(`ambienceBase: ${CINEMA_MIX_LEVELS.ambienceBase}`), "ambienceBase must match Remotion");
  assert.ok(dirSrc.includes(`effectBase: ${CINEMA_MIX_LEVELS.effectBase}`), "effectBase must match Remotion");
  assert.ok(dirSrc.includes(`effectSpeechDuck: ${CINEMA_MIX_LEVELS.effectSpeechDuck}`), "effectSpeechDuck must match Remotion");
  assert.ok(dirSrc.includes(`gapLift: ${CINEMA_MIX_LEVELS.gapLift}`), "gapLift must match Remotion");
  assert.ok(dirSrc.includes(`ambienceGapLift: ${CINEMA_MIX_LEVELS.ambienceGapLift}`), "ambienceGapLift must match Remotion");
  assert.ok(dirSrc.includes(`duckAttackSeconds: ${CINEMA_MIX_LEVELS.duckAttackSeconds}`), "duckAttackSeconds must match Remotion");
  assert.ok(dirSrc.includes(`duckReleaseSeconds: ${CINEMA_MIX_LEVELS.duckReleaseSeconds}`), "duckReleaseSeconds must match Remotion");
  assert.ok(dirSrc.includes(`speechBusCap: ${CINEMA_MIX_LEVELS.speechBusCap}`), "speechBusCap must match Remotion");
  assert.ok(dirSrc.includes(`busCap: ${CINEMA_MIX_LEVELS.busCap}`), "busCap must match Remotion");
  assert.ok(dirSrc.includes("const base = c.role === \"music\" ? 0.10"), "legacy documentary music base 0.10 must remain intact");
  // Under speech: music stays perceptible (> -17 dB) yet strictly lower than previous overpowering 0.22 mix; pauses swell up cleanly.
  assert.ok(CINEMA_MIX_LEVELS.musicBase > 0.1 && CINEMA_MIX_LEVELS.musicBase < 0.22, "musicBase balances presence and clarity under Brian");
  assert.ok(CINEMA_MIX_LEVELS.speechBusCap === 0.28, "speechBusCap guarantees >=10.5 dB clarity margin while Brian speaks");
  assert.ok(CINEMA_MIX_LEVELS.busCap > CINEMA_MIX_LEVELS.speechBusCap, "pause ceiling unlocks full emotional swell");
  assert.ok(CINEMA_MIX_LEVELS.effectSpeechDuck < 1, "SFX dynamically ducks during speech");
});

test("buildEntertainmentSoundScore rotates distinct licensed tracks, adds ambience bed + crescendos + crossfades, and satisfies all Remotion SoundCue invariants", () => {
  const palette = selectEntertainmentSoundtrackPalette("science_universe", "¿Ya nos contactaron?");
  assert.ok(palette.length >= 5);
  assert.ok(palette.some((p) => p.mood === "ambience"));
  assert.ok(palette.some((p) => p.mood === "tension"));
  assert.ok(palette.some((p) => p.mood === "cinematic"));

  const score = buildEntertainmentSoundScore({
    musicUrl: "https://example.test/fallback.mp3",
    durationSeconds: 180,
    topic: "¿Ya nos contactaron? La señal que nadie supo interpretar",
    niche: "science_universe",
    beats: [
      { id: "b1", startSeconds: 0, endSeconds: 30, type: "hook", emotionalTone: "tense", tension: "rise" },
      { id: "b2", startSeconds: 30, endSeconds: 70, type: "context", emotionalTone: "reflective", tension: "reflection" },
      { id: "b3", startSeconds: 70, endSeconds: 115, type: "twist", emotionalTone: "dramatic", tension: "rise" },
      { id: "b4", startSeconds: 115, endSeconds: 150, type: "insight", emotionalTone: "wonder", tension: "release" },
      { id: "b5", startSeconds: 150, endSeconds: 180, type: "payoff", emotionalTone: "dramatic", tension: "rise" },
    ],
    musicTracks: [
      { id: "elevenlabs-tension-1", url: "https://example.test/t1.mp3", sourceDurationSeconds: 90, mood: "tension" },
      { id: "elevenlabs-tension-2", url: "https://example.test/t2.mp3", sourceDurationSeconds: 85, mood: "tension" },
      { id: "elevenlabs-cinematic-1", url: "https://example.test/c1.mp3", sourceDurationSeconds: 95, mood: "cinematic" },
      { id: "elevenlabs-reflective-1", url: "https://example.test/r1.mp3", sourceDurationSeconds: 88, mood: "reflective" },
      { id: "elevenlabs-cinematic-2", url: "https://example.test/c2.mp3", sourceDurationSeconds: 82, mood: "wonder" },
      { id: "elevenlabs-minimal-1", url: "https://example.test/a1.mp3", sourceDurationSeconds: 100, mood: "ambience" },
    ],
    sfxUrls: { sub_drop: "https://example.test/sub.mp3", riser: "https://example.test/riser.mp3", impact: "https://example.test/impact.mp3" },
  });

  // Exact same invariants checked by remotion/long-form-direction.ts validateDirection()
  const ids = new Set<string>();
  for (const c of score.cues) {
    assert.ok(c.id && !ids.has(c.id) && c.src.trim(), `duplicate/empty cue: ${c.id}`);
    ids.add(c.id);
    assert.ok(["music", "ambience", "effect"].includes(c.role));
    assert.equal(c.mixProfile, "cinema");
    assert.ok(c.startSeconds >= 0 && c.endSeconds > c.startSeconds && c.endSeconds <= 180);
    assert.ok((c.gain ?? 1) >= 0 && (c.gain ?? 1) <= 2);
    assert.ok((c.fadeInSeconds ?? 0) >= 0 && (c.fadeOutSeconds ?? 0) >= 0 && (c.sourceStartSeconds ?? 0) >= 0);
  }
  assert.equal(score.diagnostics.mixProfile, "cinema");
  assert.ok(score.diagnostics.distinctMusicTrackCount >= 4, `expected >=4 distinct tracks, got ${score.diagnostics.distinctMusicTrackCount}`);
  assert.ok(score.diagnostics.ambienceCoverageShare >= 0.9, `expected ambience >=90%, got ${score.diagnostics.ambienceCoverageShare}`);
  assert.ok(score.diagnostics.crescendoArcCount >= 2, "expected crescendo sub-arcs on hook/twist/payoff");
  assert.ok(score.diagnostics.crossfadeTransitionCount >= 3, "expected fluid crossfades across track changes");
  assert.ok(
    score.diagnostics.effectiveMusicDbUnderVoice >= -17.5 && score.diagnostics.effectiveMusicDbUnderVoice <= -14.0,
    `under-voice ducked level must sit in broadcast window (-17.5..-14.0 dB), got ${score.diagnostics.effectiveMusicDbUnderVoice} dB`,
  );
});

test("direct final-MP4 audio audibility parsers and gate REJECT imperceptible music even when manifest has tracks", () => {
  assert.equal(parseVolumeDetectMeanDb("[Parsed_volumedetect_0] mean_volume: -24.8 dB"), -24.8);
  assert.equal(parseVolumeDetectMeanDb("[Parsed_volumedetect_0] mean_volume: -inf dB"), -96);
  assert.equal(parseSilenceDetectTotalSeconds("silence_duration: 2.35\nsilence_duration: 1.15"), 3.5);

  const silent = evaluateFinalMp4AudioAudibility({ overallMeanDb: -16.1, gapMeanDb: -51.4, sampledGapCount: 4, unintendedSilenceSeconds: 0 });
  assert.equal(silent.audible, false);
  assert.equal(silent.status, "imperceptible_music");

  const dead = evaluateFinalMp4AudioAudibility({ overallMeanDb: -16.1, gapMeanDb: -24.0, sampledGapCount: 4, unintendedSilenceSeconds: 3.2 });
  assert.equal(dead.audible, false);
  assert.equal(dead.status, "dead_silence_detected");

  const ok = evaluateFinalMp4AudioAudibility({ overallMeanDb: -16.0, gapMeanDb: -24.5, sampledGapCount: 4, unintendedSilenceSeconds: 0 });
  assert.equal(ok.audible, true);
  assert.equal(ok.status, "verified_audible");

  const rejected = evaluateCreativeCommercialGate({
    technicalPass: true,
    durationSeconds: 180,
    trueMotionSeconds: 126,
    presentationMotionSeconds: 48,
    staticSeconds: 4,
    cardSeconds: 2,
    openingTrueMotionSeconds: 25,
    openingDurationSeconds: 30,
    uniqueAssetCount: 34,
    totalVisualSceneCount: 36,
    openingNarration: "¿Y si la señal ya llegó y nadie supo escucharla?",
    title: "¿Ya Nos Contactaron? La Señal Que Nadie Supo Leer",
    titleThumbnailHookAligned: true,
    curiosityEventCount: 5,
    scenesWithIntentCount: 35,
    totalSceneCount: 36,
    voiceId: BRIAN_VOICE_REFERENCE.voiceId,
    integratedLufs: -16.0,
    truePeakDbtp: -1.6,
    effectCueCount: 4,
    dramaticSilenceCount: 2,
    distinctMusicTrackCount: 4,
    ambienceCoverageShare: 0.95,
    effectiveMusicDbUnderVoice: -12.6,
    measuredMusicGapDb: -49.2, // REAL MP4 had buried/missing music!
    unintendedSilenceSeconds: 0,
  });
  assert.equal(rejected.verdict, "REJECTED_CREATIVE");
  assert.ok(rejected.blockers.some((b) => b.includes("MP4 final")));
});
