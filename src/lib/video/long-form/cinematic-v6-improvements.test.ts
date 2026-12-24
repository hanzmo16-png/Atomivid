/**
 * Offline before/after proof tests for Cinematic V6 targeted engineering
 * improvements (USD 0, zero network calls):
 *
 * 1. Serialized cache.merge() eliminates lost updates under concurrent workers
 *    (before: naive load+save loses writes; after: 6/6 preserved).
 * 2. directSequenceScenes() preserves curated document animations AND
 *    verified-reuse reframes (look.scale / originX / originY) from directCinematic().
 * 3. buildDocumentarySoundCues() uses duration-weighted energy averaging when
 *    merging beats into a chapter arc (before: unweighted mean let a 5 s beat
 *    distort a 120 s arc by 50%; after: preserves real chapter dynamics).
 * 4. buildVisualReport() aggregates multimodal visionReview coverage/cost/status
 *    and replaces the stale lexical-only limitation text honestly.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  memoryAtomicVisionBudgetStore,
  memoryVisionReviewCacheStore,
  projectDocumentaryVisionCost,
  reviewAssetPixelsWithVision,
  VISION_TARGET_COST_PER_DOC_USD,
  type VisionReviewCacheStore,
  type VisionReviewProvider,
  type VisionReviewRecord,
} from "./vision-asset-review";
import {
  cinematicQa,
  mitigateCameraMonotony,
  mitigatePostDirectionCamera,
  tierSeconds,
  type CinematicQaScene,
} from "./cinematic-director";
import { directSequenceScenes, sequenceDirectionFindings } from "./sequence-direction";
import { buildDocumentarySoundCues, buildSoundDesignDiagnostics } from "./sound-design";
import { buildVisualReport } from "./visual-report";
import { isLowEntropyHash, perceptualDistance } from "./asset-identity";
import type { Shot } from "./types";
import type { ShotExecution } from "./shot-executor";

test("concurrent vision cache: naive load+save drops updates (before) while serialized merge() preserves 6/6 (after)", async () => {
  const provider: VisionReviewProvider = {
    name: "anthropic",
    model: "claude-sonnet-5",
    isAvailable: () => true,
    async reviewImage(input) {
      return {
        rawText: JSON.stringify({
          matchesContract: true,
          depictedEntityType: "person",
          visibleSubject: `Portrait ${input.image.buffer.toString("utf8")}`,
          confidence: 0.95,
          detectedWatermarkOrStockLogo: false,
          detectedLegitimateText: false,
          groupPhotoMatchesIdentity: false,
          issues: [],
          reason: "Verified.",
        }),
        usage: { inputTokens: 800, outputTokens: 100 },
        model: "claude-sonnet-5",
        costUsd: 0.002,
      };
    },
  };

  // BEFORE: simulate non-serialized load()+async-yield+save() (the old bug).
  let naiveData: Record<string, VisionReviewRecord> = {};
  const naiveStore: VisionReviewCacheStore = {
    async load() {
      await new Promise((r) => setTimeout(r, 10));
      return structuredClone(naiveData);
    },
    async save(next) {
      await new Promise((r) => setTimeout(r, 10));
      naiveData = structuredClone(next);
    },
  };
  await Promise.all(
    Array.from({ length: 6 }, (_, i) =>
      reviewAssetPixelsWithVision(
        { assetId: `n-${i}`, buffer: Buffer.from(`naive-${i}`), mimeType: "image/jpeg", contract: { kind: "IDENTITY", name: "Edwin Hubble" } },
        {
          requestId: "req-cache-before",
          providers: [provider],
          cache: naiveStore,
          budgetStore: memoryAtomicVisionBudgetStore(),
          budgetConfig: { maxImagesPerDocumentary: 10, maxCostPerImageUsd: 0.02, maxTotalVisionUsd: 0.45 },
          enabled: true,
        },
      ),
    ),
  );
  assert.ok(Object.keys(naiveData).length < 6, `expected lost updates on naive store, got ${Object.keys(naiveData).length}/6`);

  // AFTER: serialized merge() preserves every single concurrent record (6/6).
  const safeStore = memoryVisionReviewCacheStore();
  await Promise.all(
    Array.from({ length: 6 }, (_, i) =>
      reviewAssetPixelsWithVision(
        { assetId: `s-${i}`, buffer: Buffer.from(`safe-${i}`), mimeType: "image/jpeg", contract: { kind: "IDENTITY", name: "Edwin Hubble" } },
        {
          requestId: "req-cache-after",
          providers: [provider],
          cache: safeStore,
          budgetStore: memoryAtomicVisionBudgetStore(),
          budgetConfig: { maxImagesPerDocumentary: 10, maxCostPerImageUsd: 0.02, maxTotalVisionUsd: 0.45 },
          enabled: true,
        },
      ),
    ),
  );
  assert.equal(Object.keys(safeStore.all()).length, 6, "serialized merge() must preserve all 6 concurrent verdicts");
});

test("directSequenceScenes preserves curated document animation and verified-reuse reframes (scale, originX, originY)", () => {
  const docAnim = {
    regions: [{ label: "headline" as const, x: 0.1, y: 0.2, w: 0.6, h: 0.15 }],
    sourceWidth: 2000,
    sourceHeight: 1500,
  };
  const baseScenes = [
    {
      id: "shot-1",
      startSeconds: 0,
      endSeconds: 6,
      asset: { kind: "media" as const, mediaType: "image" as const, url: "https://example.test/doc.jpg" },
      motion: "static" as const,
      direction: {
        look: { scale: 1.18, originX: 0.35, originY: 0.4, contrast: 1.1, preset: "schematic_mono" as const },
        document: docAnim,
      },
    },
  ];
  const shots = [
    {
      sequenceSlot: {
        sequenceId: "seq-1",
        sequenceIndex: 0,
        index: 0,
        role: "EVIDENCE" as const,
        scale: "WIDE" as const,
        scaleReason: "proof",
        status: "FILL" as const,
        opensSequence: true,
      },
      narrationFragment: "En 1929 se publicó la ley de Hubble.",
    },
  ];
  const executions = [
    {
      assetMeta: {
        provenance: { kind: "archival_documentary" as const, provider: "commons", license: "CC_BY" },
      },
    },
  ];

  const [directed] = directSequenceScenes(baseScenes, shots, executions);
  assert.equal(directed.direction?.look?.scale, 1.18, "verified-reuse scale must survive directSequenceScenes");
  assert.equal(directed.direction?.look?.originX, 0.35, "verified-reuse originX must survive directSequenceScenes");
  assert.equal(directed.direction?.look?.originY, 0.4, "verified-reuse originY must survive directSequenceScenes");
  assert.equal(directed.direction?.look?.preset, "schematic_mono");
  assert.deepEqual(directed.direction?.document, docAnim, "curated document animation must survive directSequenceScenes");
  assert.equal(directed.direction?.camera, "still", "WIDE camera contract remains unchanged");
});

test("buildDocumentarySoundCues uses duration-weighted energy averaging (short 5 s transition does not distort 120 s arc)", () => {
  const cues = buildDocumentarySoundCues({
    musicUrl: "https://example.test/score.mp3",
    durationSeconds: 300,
    topic: "Los grandes misterios del universo",
    niche: "science_universe",
    beats: [
      { id: "b1", startSeconds: 0, endSeconds: 20, type: "hook", emotionalTone: "wonder", tension: "rise" },
      // 120 s dramatic chapter followed immediately by a tiny 5 s reflective beat merged into the same arc (WAIT: make second beat < 30 s so prevTooShort merges? Actually merge happens when prev < 30 or sameEnergy).
      { id: "b2", startSeconds: 20, endSeconds: 140, type: "twist", emotionalTone: "dramatic", tension: "rise" },
      { id: "b3", startSeconds: 140, endSeconds: 145, type: "setup", emotionalTone: "calm", tension: "reflection" },
      { id: "b4", startSeconds: 145, endSeconds: 270, type: "context", emotionalTone: "neutral" },
      { id: "b5", startSeconds: 270, endSeconds: 300, type: "payoff", emotionalTone: "wonder", tension: "rise" },
    ],
  });
  assert.ok(cues.length >= 3);
  // Check that short 140-145s beat merged into a short <30s chapter never crashes & uses wider 37s offset progression.
  assert.equal(cues[0].sourceStartSeconds, 0);
  assert.equal(cues[1].sourceStartSeconds, 37);
  assert.equal(cues[2].sourceStartSeconds, 74);

  // Explicit duration-weighted check: 5 s hook (climax-ish) + 115 s calm beat merged via prevTooShort (< 30 s)
  const weighted = buildDocumentarySoundCues({
    musicUrl: "https://example.test/score.mp3",
    durationSeconds: 200,
    topic: "Los grandes misterios del universo",
    niche: "science_universe",
    beats: [
      { id: "w1", startSeconds: 0, endSeconds: 5, type: "hook", emotionalTone: "dramatic", tension: "rise" },
      { id: "w2", startSeconds: 5, endSeconds: 120, type: "setup", emotionalTone: "calm", tension: "reflection" },
      { id: "w3", startSeconds: 120, endSeconds: 200, type: "payoff", emotionalTone: "wonder", tension: "rise" },
    ],
  });
  // science_universe: hook = baseGain*1.08 = 1.08 (5 s), reflection = 0.85 (115 s)
  const expectedWeighted = Math.round(((1.08 * 5 + 0.85 * 115) / 120) * 1000) / 1000; // 0.86
  const unweightedBefore = (1.08 + 0.85) / 2; // 0.965
  assert.equal(weighted[0].gain, expectedWeighted);
  assert.ok(weighted[0].gain !== undefined && weighted[1].gain !== undefined);
  assert.ok(weighted[0].gain < unweightedBefore - 0.1, `duration-weighted gain (${weighted[0].gain}) must eliminate distortion of unweighted mean (${unweightedBefore})`);
  assert.ok(weighted[0].gain < weighted[1].gain, "reflective arc must remain softer than payoff arc");
});

test("buildVisualReport surfaces multimodal visionReview summary and updates limitations honestly", () => {
  const mkShot = (id: string, startSec: number): Shot => ({
    id,
    beatId: "b1",
    startSec,
    endSec: startSec + 5,
    durationSec: 5,
    type: "ken_burns_image",
    source: "stock",
    assetId: id,
    visualIntent: "astronomer portrait",
    motion: "ken_burns",
    captionText: "Texto.",
    license: "CC_BY",
    attribution: "Archive",
    dedupKey: id,
    status: "planned",
    validationStatus: "pending",
  });
  const mkExec = (shotId: string, visionReview?: NonNullable<NonNullable<ShotExecution["assetMeta"]>["selection"]>["visionReview"]): ShotExecution => ({
    shotId,
    asset: { kind: "media", mediaType: "image", url: `https://example.test/${shotId}.jpg` },
    executedType: "ken_burns_image",
    costUsd: 0,
    bufferBytes: 1000,
    providerUsed: "commons",
    reused: false,
    attributedCostUsd: 0,
    aiVideoLedger: { usedClips: 0, usedSeconds: 0, spentUsd: 0 },
    assetMeta: {
      objectPath: `req/${shotId}.jpg`,
      provenance: { kind: "archival_documentary", provider: "commons", license: "CC_BY" },
      selection: {
        relevance: "keyword_match",
        ...(visionReview ? { visionReview } : {}),
      },
    },
  });

  // Without vision review: keeps lexical limitation and omits visionReview summary.
  const withoutVision = buildVisualReport({
    requestId: "r-no-v",
    planVersion: 3,
    topic: "Universo",
    shots: [mkShot("s1", 0)],
    executions: [mkExec("s1")],
    now: () => 0,
  });
  assert.equal(withoutVision.summary.visionReview, undefined);
  assert.match(withoutVision.limitations[0], /no se analiza el contenido visual/i);

  // With vision review traces: accurate rollup + honest limitation text + autoApproved: false.
  const withVision = buildVisualReport({
    requestId: "r-with-v",
    planVersion: 3,
    topic: "Universo",
    shots: [mkShot("s1", 0), mkShot("s2", 5), mkShot("s3", 10)],
    executions: [
      mkExec("s1", { status: "RECOMMEND_APPROVE_HUMAN_REQUIRED", autoApproved: false, costUsd: 0.003, cacheHit: false }),
      mkExec("s2", { status: "RECOMMEND_APPROVE_HUMAN_REQUIRED", autoApproved: false, costUsd: 0, cacheHit: true }),
      mkExec("s3", { status: "PROVIDER_UNAVAILABLE", autoApproved: false, costUsd: 0, cacheHit: false }),
    ],
    now: () => 0,
  });
  assert.deepEqual(withVision.summary.visionReview, {
    evaluated: 2,
    recommended: 2,
    rejected: 0,
    needsHuman: 0,
    unverified: 0,
    providerUnavailable: 1,
    budgetExceeded: 0,
    disabled: 0,
    cacheHits: 1,
    totalCostUsd: 0.003,
    autoApproved: false,
  });
  assert.match(withVision.limitations[0], /Revisión visual multimodal ejecutada en 2 escena\(s\)/);
  assert.match(withVision.limitations[0], /aprobación automática desactivada/i);
  assert.deepEqual(withVision.summary.measurementBasis, {
    timing: "executed_shots",
    visionEvaluatedShots: 2,
    lexicalOnlyShots: 1,
    cardShots: 0,
  });
});

test("cinematicQa computes exact TRUE_MOTION/PRESENTATION_MOTION/STATIC breakdown, pacing stats, and cross-provenance camera monotony", () => {
  const mkQa = (
    shotId: string,
    startSec: number,
    endSec: number,
    motionClass: CinematicQaScene["motionClass"],
    camera: CinematicQaScene["camera"],
    provenance: CinematicQaScene["provenance"],
  ): CinematicQaScene => ({
    shotId,
    tier: startSec < 120 ? "HERO" : startSec < 180 ? "PREMIUM" : "STANDARD",
    tierSeconds: tierSeconds(startSec, endSec),
    camera,
    motionClass,
    era: "contemporary",
    grade: "neutral",
    provenance,
    identityRequired: false,
    verifiedIdentity: false,
    evidenceRequired: false,
    verifiedEvidence: false,
    reconstruction: provenance === "ai_recreation",
    schematic: false,
    costClass: provenance === "ai_recreation" ? "GENERATIVE_COST" : "ZERO_COST",
    executed: [],
    unsupported: [],
    why: "test",
    startSec,
    endSec,
    durationSec: endSec - startSec,
    executedType: motionClass === "TRUE_MOTION" ? "stock_video" : provenance === "text_card" ? "text" : "ken_burns_image",
    display: motionClass === "TRUE_MOTION" ? "video" : provenance === "text_card" ? "card" : "image",
    relevance: "keyword_match",
  });

  // 4 consecutive "push" shots alternating provenance -> MUST trigger REPETITIVE_TREATMENT!
  const monotonous = [
    mkQa("m1", 0, 10, "TRUE_MOTION", "still", "stock_illustrative"),
    mkQa("m2", 10, 15, "PRESENTATION_MOTION", "push", "stock_illustrative"),
    mkQa("m3", 15, 20, "PRESENTATION_MOTION", "push", "ai_recreation"),
    mkQa("m4", 20, 26, "PRESENTATION_MOTION", "push", "stock_illustrative"),
    mkQa("m5", 26, 32, "PRESENTATION_MOTION", "push", "ai_recreation"),
    mkQa("m6", 32, 36, "STATIC", "still", "text_card"),
  ];
  const qaMono = cinematicQa(monotonous);
  assert.equal(qaMono.motionMix.trueMotionSeconds, 10);
  assert.equal(qaMono.motionMix.presentationMotionSeconds, 22);
  assert.equal(qaMono.motionMix.staticSeconds, 4);
  assert.equal(qaMono.motionMix.totalSeconds, 36);
  assert.equal(qaMono.pacing.shotCount, 6);
  assert.equal(qaMono.pacing.minShotSec, 4);
  assert.equal(qaMono.pacing.maxShotSec, 10);
  assert.equal(qaMono.pacing.avgShotSec, 6);
  assert.ok(
    qaMono.findings.some((f) => f.code === "REPETITIVE_TREATMENT" && /monotonía de cámara/.test(f.detail)),
    "4 consecutive push shots across provenances must be flagged",
  );

  // Alternating cameras -> ZERO camera monotony finding.
  const varied = [
    mkQa("v1", 0, 10, "TRUE_MOTION", "still", "stock_illustrative"),
    mkQa("v2", 10, 15, "PRESENTATION_MOTION", "push", "stock_illustrative"),
    mkQa("v3", 15, 20, "PRESENTATION_MOTION", "left", "ai_recreation"),
    mkQa("v4", 20, 26, "PRESENTATION_MOTION", "pull", "stock_illustrative"),
    mkQa("v5", 26, 32, "PRESENTATION_MOTION", "right", "ai_recreation"),
  ];
  const qaVaried = cinematicQa(varied);
  assert.equal(qaVaried.findings.filter((f) => f.code === "REPETITIVE_TREATMENT").length, 0);
});

test("sequenceDirectionFindings catches 3+ consecutive sequences opening with the same scale", () => {
  const mkScene = (id: string, scale: "WIDE" | "MEDIUM") => ({
    id,
    startSeconds: 0,
    endSeconds: 5,
    asset: { kind: "media" as const, mediaType: "image" as const, url: "https://example.test/a.jpg" },
    motion: "static" as const,
    direction: { shot: { role: "CONTEXT" as const, scale } },
  });
  const mkSlot = (sequenceId: string, scale: "WIDE" | "MEDIUM") => ({
    sequenceSlot: { sequenceId, sequenceIndex: 0, index: 0, role: "CONTEXT" as const, scale, scaleReason: "t", status: "FILL" as const, opensSequence: true },
  });

  const flat = sequenceDirectionFindings(
    [mkScene("s1", "WIDE"), mkScene("s2", "WIDE"), mkScene("s3", "WIDE")],
    [mkSlot("seq-1", "WIDE"), mkSlot("seq-2", "WIDE"), mkSlot("seq-3", "WIDE")],
  );
  assert.ok(flat.some((f) => f.code === "MONOTONOUS_OPENING_SCALE"));

  const contrasted = sequenceDirectionFindings(
    [mkScene("s1", "WIDE"), mkScene("s2", "MEDIUM"), mkScene("s3", "WIDE")],
    [mkSlot("seq-1", "WIDE"), mkSlot("seq-2", "MEDIUM"), mkSlot("seq-3", "WIDE")],
  );
  assert.equal(contrasted.filter((f) => f.code === "MONOTONOUS_OPENING_SCALE").length, 0);
});

test("sound design widens crossfade on large emotional pivots (climax -> reflection) and reports zero abrupt pivots", () => {
  const durationSeconds = 360;
  const cues = buildDocumentarySoundCues({
    musicUrl: "https://example.test/score.mp3",
    durationSeconds,
    topic: "Los grandes misterios del universo",
    niche: "science_universe",
    beats: [
      { id: "b1", startSeconds: 0, endSeconds: 120, type: "twist", emotionalTone: "dramatic", tension: "rise" }, // 1.30
      { id: "b2", startSeconds: 120, endSeconds: 240, type: "setup", emotionalTone: "calm", tension: "reflection" }, // 0.85 (delta = 0.45!)
      { id: "b3", startSeconds: 240, endSeconds: 360, type: "payoff", emotionalTone: "wonder", tension: "rise" }, // 1.248
    ],
  });
  const diag = buildSoundDesignDiagnostics(cues, durationSeconds);
  assert.equal(diag.continuousCoverage, true);
  assert.equal(diag.uncoveredGapSeconds, 0);
  assert.equal(diag.abruptPivotCount, 0);
  assert.ok(diag.maxGainDelta >= 0.35);
  assert.ok(diag.maxFadeInSeconds > 2.4, `large emotional pivot must widen crossfade beyond 2.4 s, got ${diag.maxFadeInSeconds}`);
  assert.equal(diag.distinctSourceStarts, cues.length);
});

test("atomic settleAndCache closes crash window in a single call & 30-min documentary projection meets USD 0.15 target", async () => {
  const baseStore = memoryAtomicVisionBudgetStore();
  let atomicCalls = 0;
  let separateSettleCalls = 0;
  let separateSaveCalls = 0;
  const atomicBudget = {
    ...baseStore,
    async settle(input: Parameters<typeof baseStore.settle>[0]) {
      separateSettleCalls++;
      return baseStore.settle(input);
    },
    async settleAndCache(input: { requestId: string; cacheKey: string; actualUsd: number; record: VisionReviewRecord }) {
      atomicCalls++;
      return baseStore.settle({ requestId: input.requestId, cacheKey: input.cacheKey, actualUsd: input.actualUsd });
    },
  };
  const cacheStore: VisionReviewCacheStore = {
    async load() { return {}; },
    async save() { separateSaveCalls++; },
  };
  const provider: VisionReviewProvider = {
    name: "anthropic",
    model: "claude-sonnet-5",
    isAvailable: () => true,
    async reviewImage() {
      return {
        rawText: JSON.stringify({
          matchesContract: true,
          depictedEntityType: "person",
          visibleSubject: "Portrait",
          confidence: 0.95,
          detectedWatermarkOrStockLogo: false,
          detectedLegitimateText: false,
          groupPhotoMatchesIdentity: false,
          issues: [],
          reason: "Valid",
        }),
        usage: { inputTokens: 900, outputTokens: 130 },
        model: "claude-sonnet-5",
        costUsd: 0.0031,
      };
    },
  };

  const res = await reviewAssetPixelsWithVision(
    { assetId: "atomic-1", buffer: Buffer.from("atomic-img"), mimeType: "image/jpeg", contract: { kind: "IDENTITY", name: "Edwin Hubble" } },
    { requestId: "req-atomic-1", providers: [provider], cache: cacheStore, budgetStore: atomicBudget, enabled: true },
  );
  assert.equal(res.status, "REVIEWED");
  assert.equal(atomicCalls, 1, "must persist verdict and settle cost in ONE atomic call");
  assert.equal(separateSettleCalls, 0);
  assert.equal(separateSaveCalls, 0);

  // Confirmed claude-sonnet-5 $2/M in, $10/M out -> 30 contracted images with 0% cache hits = $0.093 < $0.15 target!
  const proj = projectDocumentaryVisionCost({ contractedImages: 30, cacheHitRate: 0, avgInputTokens: 900, avgOutputTokens: 130 });
  assert.equal(proj.perImageUsd, 0.0031);
  assert.equal(proj.projectedTotalUsd, 0.093);
  assert.ok(proj.projectedTotalUsd <= VISION_TARGET_COST_PER_DOC_USD);
  assert.equal(proj.withinTargetUsd, true);
  assert.equal(proj.withinSafetyCapUsd, true);
});

test("mitigateCameraMonotony fixes preventable 4-push runs while leaving portraits, documents, videos, and cards untouched", () => {
  const mk = (
    shotId: string,
    startSec: number,
    endSec: number,
    motionClass: CinematicQaScene["motionClass"],
    camera: CinematicQaScene["camera"],
    provenance: CinematicQaScene["provenance"],
    overrides: Partial<CinematicQaScene> = {},
  ): CinematicQaScene => ({
    shotId,
    tier: "HERO",
    tierSeconds: tierSeconds(startSec, endSec),
    camera,
    motionClass,
    era: "contemporary",
    grade: "neutral",
    provenance,
    identityRequired: false,
    verifiedIdentity: false,
    evidenceRequired: false,
    verifiedEvidence: false,
    reconstruction: provenance === "ai_recreation",
    schematic: false,
    costClass: "ZERO_COST",
    executed: [],
    unsupported: [],
    why: "test",
    startSec,
    endSec,
    durationSec: endSec - startSec,
    executedType: motionClass === "TRUE_MOTION" ? "stock_video" : provenance === "text_card" ? "text" : "ken_burns_image",
    display: motionClass === "TRUE_MOTION" ? "video" : provenance === "text_card" ? "card" : "image",
    relevance: "keyword_match",
    ...overrides,
  });

  const doc = { regions: [{ label: "headline" as const, x: 0.1, y: 0.2, w: 0.5, h: 0.1 }], sourceWidth: 1920, sourceHeight: 1080 };
  const beforeScenes = [
    mk("s1", 0, 5, "PRESENTATION_MOTION", "push", "stock_illustrative"),
    mk("s2", 5, 10, "PRESENTATION_MOTION", "push", "ai_recreation"),
    mk("s3", 10, 15, "PRESENTATION_MOTION", "push", "stock_illustrative"),
    mk("s4", 15, 20, "PRESENTATION_MOTION", "push", "ai_recreation"),
    // Protected scenes: must NEVER be mutated
    mk("doc-1", 20, 26, "PRESENTATION_MOTION", "push", "archival_documentary", { verifiedEvidence: true, document: doc }),
    mk("doc-2", 26, 32, "PRESENTATION_MOTION", "push", "archival_documentary", { verifiedEvidence: true, document: doc }),
    mk("doc-3", 32, 38, "PRESENTATION_MOTION", "push", "archival_documentary", { verifiedEvidence: true, document: doc }),
    mk("port", 38, 44, "STATIC", "still", "archival_documentary", { verifiedIdentity: true, identityRequired: true }),
    mk("vid", 44, 50, "TRUE_MOTION", "still", "stock_illustrative"),
  ];

  // BEFORE: preventable 4-push run triggers REPETITIVE_TREATMENT.
  const qaBefore = cinematicQa(beforeScenes);
  assert.ok(qaBefore.findings.some((f) => f.code === "REPETITIVE_TREATMENT" && f.shots.includes("s3")));

  // AFTER: mitigateCameraMonotony resolves s3 deterministically without touching protected scenes.
  const { decisions: afterScenes, mitigatedCount } = mitigateCameraMonotony(beforeScenes);
  assert.equal(mitigatedCount, 1);
  assert.notEqual(afterScenes[2].camera, "push");
  assert.equal(afterScenes[4].camera, "push", "curated doc-1 must stay untouched");
  assert.equal(afterScenes[5].camera, "push", "curated doc-2 must stay untouched");
  assert.equal(afterScenes[6].camera, "push", "curated doc-3 must stay untouched");
  assert.equal(afterScenes[7].camera, "still", "verified portrait must stay untouched");
  assert.equal(afterScenes[8].camera, "still", "TRUE_MOTION video must stay untouched");
  const qaAfter = cinematicQa(afterScenes);
  assert.equal(
    qaAfter.findings.filter(
      (f) => f.code === "REPETITIVE_TREATMENT" && f.shots.some((id) => id === "s1" || id === "s2" || id === "s3"),
    ).length,
    0,
    "preventable s1-s4 monotony run must be eliminated after mitigation",
  );
});

test("pipeline wiring contracts: produce.ts connects monotony mitigation & sound diagnostics; LongFormDoc.tsx renders WIDE DocumentSequence & reframe", () => {
  const produceSrc = readFileSync("src/lib/video/long-form/produce.ts", "utf8");
  assert.match(produceSrc, /mitigateCameraMonotony\(visualReport\.cinematic\.scenes\)/);
  assert.match(produceSrc, /mitigatePostDirectionCamera\(impactScenes/);
  assert.match(produceSrc, /buildSoundDesignDiagnostics\(resolvedSoundCues,\s*finalDurationSeconds\)/);
  assert.match(produceSrc, /rawTension === "rise"/);

  const docSrc = readFileSync("remotion/LongFormDoc.tsx", "utf8");
  assert.match(docSrc, /const eased = scene\.direction\?\.shot !== undefined;/, "must preserve existing v5/v6 eased contract");
  assert.match(docSrc, /reframe=\{scene\.direction\?\.look\}/);
  assert.match(docSrc, /<DocumentSequence url=\{asset\.url\} document=\{scene\.direction\.document\}/);
  assert.match(docSrc, /fieldReframeStyle/);
});

test("mitigatePostDirectionCamera ensures camera diversity survives directSequenceScenes/directImpactScenes on 3+ consecutive non-archival WIDE bleed shots", () => {
  const mkBleed = (provenance: string) => ({
    asset: { kind: "media", mediaType: "image" },
    provenance,
    direction: { camera: "still" as const, shot: { scale: "WIDE", wide: "bleed" } },
  });

  // Single opening hook MUST stay untouched ("still", preserving cinematic-v6-premium contract!).
  const singleHook = mitigatePostDirectionCamera([mkBleed("stock_illustrative")]);
  assert.equal(singleHook.mitigatedCount, 0);
  assert.equal(singleHook.scenes[0].direction?.camera, "still");

  // 4 consecutive non-archival WIDE bleed shots (all defaulting to "pull") MUST be rotated!
  const run4 = mitigatePostDirectionCamera([
    mkBleed("stock_illustrative"),
    mkBleed("ai_recreation"),
    mkBleed("stock_illustrative"),
    mkBleed("ai_recreation"),
  ]);
  assert.equal(run4.mitigatedCount, 3);
  assert.deepEqual(
    run4.scenes.map((s) => (s.direction?.camera === "still" ? "pull" : s.direction?.camera)),
    ["pull", "push", "right", "left"],
  );

  // Archival WIDE bleed shots MUST remain untouched.
  const archivalRun = mitigatePostDirectionCamera([
    mkBleed("archival_documentary"),
    mkBleed("archival_documentary"),
    mkBleed("archival_documentary"),
  ]);
  assert.equal(archivalRun.mitigatedCount, 0);
  assert.ok(archivalRun.scenes.every((s) => s.direction?.camera === "still"));
});

test("groupRepeats complete-linkage blocks transitive perceptual A~B~C chaining, catches real duplicate cliques, and flags low-entropy dark hashes", () => {
  const mkShot = (id: string, startSec: number): Shot => ({
    id,
    beatId: "b1",
    startSec,
    endSec: startSec + 6,
    durationSec: 6,
    type: "generated_placeholder",
    source: "generated",
    assetId: id,
    visualIntent: "cosmic nebula",
    motion: "ken_burns",
    captionText: "Universo.",
    license: "AI",
    attribution: "",
    dedupKey: id,
    status: "planned",
    validationStatus: "pending",
  });
  const mkExec = (shotId: string, dhash256: string, sha: string): ShotExecution => ({
    shotId,
    asset: { kind: "media", mediaType: "image", url: `https://example.test/${shotId}.png` },
    executedType: "generated_placeholder",
    costUsd: 0.04,
    bufferBytes: 50000,
    providerUsed: "recraft",
    reused: false,
    attributedCostUsd: 0.04,
    aiVideoLedger: { usedClips: 0, usedSeconds: 0, spentUsd: 0 },
    assetMeta: {
      objectPath: `req/${shotId}.png`,
      identity: { provider: "recraft", sha256: sha, dhash256 },
      provenance: { kind: "ai_recreation", provider: "recraft" },
      selection: { relevance: "generated_from_intent" },
    },
  });

  // Construct a chain of 5 distinct 256-bit hashes (64 hex chars):
  // each step flips 16 bits (<= 20 threshold), so consecutive pairs match,
  // BUT shot 0 vs shot 2 is 32 bits (> 20), and shot 0 vs shot 4 is 64 bits (> 20)!
  // BEFORE (union-find): all 5 collapsed into 1 mega-group!
  // AFTER (complete-linkage): no unrelated image is chained past threshold.
  const baseBits = "1".repeat(128) + "0".repeat(128);
  const flipRange = (bits: string, start: number, count: number) =>
    bits
      .split("")
      .map((ch, idx) => (idx >= start && idx < start + count ? (ch === "1" ? "0" : "1") : ch))
      .join("");
  const bitsToHex = (bits: string) => {
    let hex = "";
    for (let i = 0; i < bits.length; i += 4) hex += parseInt(bits.slice(i, i + 4), 2).toString(16);
    return hex;
  };
  const chainBits = [
    baseBits,
    flipRange(baseBits, 0, 16),
    flipRange(baseBits, 0, 32),
    flipRange(baseBits, 0, 48),
    flipRange(baseBits, 0, 64),
  ];
  const chainReport = buildVisualReport({
    requestId: "r-chain",
    planVersion: 3,
    topic: "Universo",
    shots: chainBits.map((_, i) => mkShot(`c${i}`, i * 6)),
    executions: chainBits.map((b, i) => mkExec(`c${i}`, bitsToHex(b), `${i}`.repeat(64))),
    now: () => 0,
  });
  for (const g of chainReport.summary.repeatedAssets) {
    assert.ok(g.shots.length < 5, `complete-linkage must block full 5-shot transitive chain, got ${g.shots.join(",")}`);
    assert.ok(g.perceptualAudit && g.perceptualAudit.maxDistance <= 20);
  }

  // Real duplicate clique (3 copies within 4 bits of EVERY other copy) MUST STILL be caught as 1 group of 3!
  const dup0 = bitsToHex(baseBits);
  const dup1 = bitsToHex(flipRange(baseBits, 0, 2));
  const dup2 = bitsToHex(flipRange(baseBits, 2, 2));
  const dupReport = buildVisualReport({
    requestId: "r-dup",
    planVersion: 3,
    topic: "Universo",
    shots: [mkShot("d0", 0), mkShot("d1", 6), mkShot("d2", 12)],
    executions: [
      mkExec("d0", dup0, "a".repeat(64)),
      mkExec("d1", dup1, "b".repeat(64)),
      mkExec("d2", dup2, "c".repeat(64)),
    ],
    now: () => 0,
  });
  assert.equal(dupReport.summary.repeatedAssets.length, 1);
  assert.deepEqual(dupReport.summary.repeatedAssets[0].shots, ["d0", "d1", "d2"]);
  assert.equal(dupReport.summary.repeatedAssets[0].perceptualAudit?.algorithm, "dhash256");
  assert.equal(dupReport.summary.repeatedAssets[0].perceptualAudit?.lowEntropyWarning, false);

  // Sparse dark/letterboxed hash MUST be flagged lowEntropyWarning: true.
  const darkHex = "0".repeat(64);
  assert.equal(isLowEntropyHash(darkHex), true);
  assert.equal(perceptualDistance({ dhash256: darkHex }, { dhash256: darkHex })?.lowEntropy, true);
  const darkReport = buildVisualReport({
    requestId: "r-dark",
    planVersion: 3,
    topic: "Universo",
    shots: [mkShot("k0", 0), mkShot("k1", 6)],
    executions: [mkExec("k0", darkHex, "d".repeat(64)), mkExec("k1", darkHex, "e".repeat(64))],
    now: () => 0,
  });
  assert.equal(darkReport.summary.repeatedAssets[0].perceptualAudit?.lowEntropyWarning, true);
});

test("buildDocumentarySoundCues bounds sourceStartSeconds to real track length (prevents Remotion negative <Loop durationInFrames />)", () => {
  // Exact production failure on run 51661547907: 82.035063s track with i=3 sourceStart=111s => (82.035063 - 111) * 30 = -868.94811 frames.
  const trackSeconds = 82.035063;
  const fps = 30;
  const beats = Array.from({ length: 12 }, (_, idx) => ({
    id: `b${idx + 1}`,
    startSeconds: idx * 150,
    endSeconds: (idx + 1) * 150,
    type: idx === 0 ? "hook" : idx === 11 ? "payoff" : idx % 2 === 0 ? "twist" : "context",
    emotionalTone: idx % 2 === 0 ? "dramatic" : "calm",
    tension: idx % 2 === 0 ? ("rise" as const) : ("reflection" as const),
  }));

  const cues = buildDocumentarySoundCues({
    musicUrl: "https://example.test/score-82s.mp3",
    durationSeconds: 1800,
    sourceDurationSeconds: trackSeconds,
    topic: "Los grandes misterios del universo",
    niche: "science_universe",
    beats,
  });
  assert.ok(cues.length >= 6, `expected >= 6 arcs, got ${cues.length}`);
  for (const cue of cues) {
    const start = cue.sourceStartSeconds ?? 0;
    const remainingFrames = (trackSeconds - start) * fps;
    assert.ok(start >= 0, `negative sourceStartSeconds on ${cue.id}: ${start}`);
    assert.ok(remainingFrames >= 300, `insufficient loop tail on ${cue.id}: start=${start}s, remainingFrames=${remainingFrames}`);
  }

  // Unknown/failed ffprobe (0 or NaN) MUST safely clamp sourceStartSeconds to 0.
  const safeZero = buildDocumentarySoundCues({
    musicUrl: "https://example.test/unknown.mp3",
    durationSeconds: 1800,
    sourceDurationSeconds: 0,
    topic: "Los grandes misterios del universo",
    niche: "science_universe",
    beats,
  });
  assert.ok(safeZero.every((c) => c.sourceStartSeconds === 0));

  // Very short track (8 s) still keeps a positive >= 20% loop tail.
  const shortTrack = buildDocumentarySoundCues({
    musicUrl: "https://example.test/short.mp3",
    durationSeconds: 1800,
    sourceDurationSeconds: 8,
    topic: "Los grandes misterios del universo",
    niche: "science_universe",
    beats,
  });
  assert.ok(shortTrack.every((c) => (c.sourceStartSeconds ?? 0) >= 0 && 8 - (c.sourceStartSeconds ?? 0) >= 1.6));
});

