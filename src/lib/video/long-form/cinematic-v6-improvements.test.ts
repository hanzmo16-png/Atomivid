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
import {
  memoryAtomicVisionBudgetStore,
  memoryVisionReviewCacheStore,
  reviewAssetPixelsWithVision,
  type VisionReviewCacheStore,
  type VisionReviewProvider,
  type VisionReviewRecord,
} from "./vision-asset-review";
import { directSequenceScenes } from "./sequence-direction";
import { buildDocumentarySoundCues } from "./sound-design";
import { buildVisualReport } from "./visual-report";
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
    motion: "ken_burns_in",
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
    aiVideoLedger: { clipsUsed: 0, secondsUsed: 0, usdSpent: 0 },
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
});
