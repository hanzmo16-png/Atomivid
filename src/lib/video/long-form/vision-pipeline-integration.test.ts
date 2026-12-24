/**
 * Offline pipeline integration tests proving that the REAL `executeShot()` path
 * (`shot-executor.ts` -> `stock-selection.ts` -> `verifyPixels`) reaches the
 * multimodal vision reviewer for BOTH:
 * 1. Newly fetched candidates (auto-substituting when the first is rejected).
 * 2. Legacy cached curated records missing a current `visionReview` trace.
 *
 * Also verifies:
 * - `replayOnly: true` NEVER invokes vision review.
 * - Provider degradation (`PROVIDER_UNAVAILABLE`) never crashes the documentary
 *   and never marks unverified assets as auto-approved.
 *
 * All vision/storage/footage calls are SIMULATED offline (USD 0).
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { executeShot } from "./shot-executor";
import { memoryShotAssetStore } from "./durable-shot-assets";
import { DocumentAssetRegistry } from "./asset-identity";
import { ProductionBudget, memoryBudgetStore } from "./production-budget";
import { emptyAiVideoLedgerState, getAiVideoCostConfig } from "./ai-video-cost-guard";
import { assetFingerprint, contractKey, VerifiedAssetRegistry, type CuratableAsset, type LinkContract } from "./verified-assets";
import {
  memoryAtomicVisionBudgetStore,
  memoryVisionReviewCacheStore,
  reviewAssetPixelsWithVision,
  VISION_EVALUATOR_VERSION,
  VISION_PROCESSING_VERSION,
  VISION_PROMPT_VERSION,
  VisionProviderError,
  type VisionReviewProvider,
} from "./vision-asset-review";
import type { PipelineVisionReviewer } from "./vision-curation-bridge";
import type { AllocatedShot } from "./production-plan";
import type { FootageProvider, ImageProvider } from "@/lib/providers/types";

const REQUEST_ID = "req-pipe-vision-1";
const CURATOR = "owner@example.com";
const TOPIC = "Los grandes misterios del universo que la ciencia todavía no puede explicar";
const HUBBLE_CONTRACT: LinkContract = { kind: "IDENTITY", name: "Edwin Hubble" };
const HUBBLE_KEY = contractKey(HUBBLE_CONTRACT);

const sha256 = (b: Buffer) => createHash("sha256").update(b).digest("hex");

function makePng(tag: string): Buffer {
  const b = Buffer.alloc(240, 0x22);
  Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 0, 73, 72, 68, 82]).copy(b);
  b.writeUInt32BE(1200, 16);
  b.writeUInt32BE(900, 20);
  Buffer.from(tag, "utf8").copy(b, 64);
  return b;
}

function buildVerifiedRegistry(bytesById: Record<string, Buffer>): VerifiedAssetRegistry {
  const assets: CuratableAsset[] = [];
  const proposals: unknown[] = [];
  const decisions: unknown[] = [];
  let idx = 0;
  for (const [id, buf] of Object.entries(bytesById)) {
    idx++;
    const asset: CuratableAsset = {
      id,
      source: "commons",
      sourceUrl: `https://commons.wikimedia.org/wiki/${encodeURIComponent(id)}`,
      mediaUrl: `https://upload.wikimedia.org/${encodeURIComponent(id)}`,
      mediaType: "image",
      mime: "image/png",
      width: 1920,
      height: 1080,
      rights: { kind: "CC_BY" },
      licenseEvidence: { code: "cc-by-4.0", shortName: "CC BY 4.0" },
      creator: "Archival Collection",
      creditText: "Mount Wilson Archive / CC BY 4.0",
      description: "Portrait of astronomer Edwin Hubble at Mount Wilson",
      contentSha256: sha256(buf),
    };
    assets.push(asset);
    proposals.push({ id: `p-${idx}`, assetId: id, contract: HUBBLE_CONTRACT });
    decisions.push({
      id: `d-${idx}`,
      requestId: REQUEST_ID,
      proposalId: `p-${idx}`,
      assetId: id,
      contract: HUBBLE_CONTRACT,
      contractKey: HUBBLE_KEY,
      assetFingerprint: assetFingerprint(asset),
      verdict: "APPROVED",
      status: "ACTIVE",
      version: 1,
      curatorEmail: CURATOR,
      decidedBy: CURATOR,
      decidedAt: "2026-12-24T00:00:00.000Z",
      approved: { creditText: asset.creditText },
    });
  }
  const reg = VerifiedAssetRegistry.rehydrate(
    { requestId: REQUEST_ID, assets, proposals, decisions },
    {
      requestId: REQUEST_ID,
      isAuthorizedCurator: (email) => email === CURATOR,
      requestedContracts: new Set([HUBBLE_KEY]),
      topicContext: TOPIC,
    },
  );
  assert.deepEqual(reg.rejected, []);
  return reg;
}

function makeReviewer(providers: VisionReviewProvider[], enabled = true): { reviewer: PipelineVisionReviewer; calls: () => number } {
  const cache = memoryVisionReviewCacheStore();
  const budgetStore = memoryAtomicVisionBudgetStore();
  let calls = 0;
  return {
    calls: () => calls,
    reviewer: {
      isTraceCurrent(trace) {
        return Boolean(
          trace?.cacheKey &&
            trace.promptVersion === VISION_PROMPT_VERSION &&
            trace.evaluatorVersion === VISION_EVALUATOR_VERSION &&
            trace.processingVersion === VISION_PROCESSING_VERSION,
        );
      },
      async review(req) {
        calls++;
        const res = await reviewAssetPixelsWithVision(req, {
          requestId: REQUEST_ID,
          providers,
          cache,
          budgetStore,
          budgetConfig: { maxImagesPerDocumentary: 10, maxCostPerImageUsd: 0.02, maxTotalVisionUsd: 0.45 },
          topicContext: TOPIC,
          enabled,
        });
        if (res.status === "REVIEWED") {
          return {
            allow: res.record.outcome !== "REJECT_AND_REPLACE",
            status: res.record.outcome,
            reason: res.record.parseError ?? res.record.verdict?.reason ?? res.record.outcome,
            cacheKey: res.record.cacheKey,
            promptVersion: res.record.promptVersion,
            evaluatorVersion: res.record.evaluatorVersion,
            processingVersion: res.record.processingVersion,
            provider: res.record.provider,
            model: res.record.model,
            costUsd: res.costUsd,
            cacheHit: res.cacheHit,
            autoApproved: false,
          };
        }
        return { allow: true, status: res.status, reason: res.reason, costUsd: 0, cacheHit: false, autoApproved: false };
      },
    },
  };
}

function hubbleShot(): AllocatedShot {
  return {
    id: "beat-hubble-shot-1",
    beatId: "beat-hubble",
    startSec: 0,
    endSec: 5,
    durationSec: 5,
    type: "ken_burns_image",
    plannedType: "ken_burns_image",
    source: "stock",
    assetId: "hubble",
    visualIntent: "Edwin Hubble portrait",
    motion: "ken_burns",
    captionText: "Edwin Hubble descubrió que el universo se expande.",
    license: "resolved-at-execution",
    attribution: "",
    dedupKey: "k-hubble",
    status: "planned",
    validationStatus: "pending",
    anchoredVisual: {
      description: "Edwin Hubble portrait",
      motion: false,
      beatClass: "IDENTITY",
      identity: { name: "Edwin Hubble", kind: "person" },
    },
  };
}

const dummyImageProvider: ImageProvider = {
  name: "fixture",
  capabilities: { id: "fixture", models: ["fixture"], formats: ["image/png"], aspectRatios: ["16:9"], timeoutMs: 1000, maxRetries: 0 },
  isAvailable: () => false,
  async generateImage() {
    throw new Error("must not generate AI image");
  },
};

function makeFootage(bytesById: Record<string, Buffer>): FootageProvider {
  const byUrl = new Map(Object.entries(bytesById).map(([id, b]) => [`https://upload.wikimedia.org/${encodeURIComponent(id)}`, b]));
  return {
    name: "pexels-video-first",
    async fetchFootage() { throw new Error("unexpected fetchFootage"); },
    async searchImageCandidates() { return []; },
    async downloadFootage(url) {
      const b = byUrl.get(url);
      if (!b) throw new Error(`missing bytes for ${url}`);
      return b;
    },
  };
}

test("executeShot reaches visionReview for NEW candidates, auto-substitutes wrong image, and persists visionReview trace", async () => {
  const badBuf = makePng("DECEPTIVE_HOUSE_PIXELS");
  const goodBuf = makePng("AUTHENTIC_HUBBLE_PORTRAIT");
  const bytesById = {
    "commons:File:Edwin_Hubble_portrait_A.png": badBuf,
    "commons:File:Edwin_Hubble_portrait_B.png": goodBuf,
  };
  const verifiedAssets = buildVerifiedRegistry(bytesById);
  const { store } = memoryShotAssetStore();
  const budget = await ProductionBudget.open(
    memoryBudgetStore(),
    { maxAiImageGenerations: 0, maxAiVideoClips: 0, maxGenerativeUsd: 0 },
    { capUsd: 5, fixedUsd: 0 },
  );

  const provider: VisionReviewProvider = {
    name: "anthropic",
    model: "claude-sonnet-5",
    isAvailable: () => true,
    async reviewImage(input) {
      const raw = input.image.buffer.toString("utf8");
      const isBad = raw.includes("DECEPTIVE_HOUSE_PIXELS");
      return {
        rawText: JSON.stringify({
          matchesContract: !isBad,
          depictedEntityType: isBad ? "building" : "person",
          visibleSubject: isBad ? "Residential house exterior" : "Studio portrait of Edwin Hubble",
          confidence: 0.95,
          detectedWatermarkOrStockLogo: false,
          detectedLegitimateText: false,
          groupPhotoMatchesIdentity: false,
          issues: isBad ? ["building instead of person"] : [],
          reason: isBad ? "Wrong pixels despite valid filename" : "Authentic portrait",
        }),
        usage: { inputTokens: 800, outputTokens: 100 },
        model: "claude-sonnet-5",
        costUsd: 0.0026,
      };
    },
  };

  const { reviewer, calls } = makeReviewer([provider]);
  const res = await executeShot(
    hubbleShot(),
    {
      topic: TOPIC,
      footageProvider: makeFootage(bytesById),
      imageProvider: dummyImageProvider,
      store,
      budget,
      units: { imageUsd: 0.05, veoClipUsd: 0.96, veoBilledSeconds: 8 },
      aiVideoCostConfig: getAiVideoCostConfig(),
      totalDurationSec: 1800,
      requireReal: false,
      visualPipeline: "anchored_v1",
      registry: new DocumentAssetRegistry(),
      verifiedAssets,
      identify: async (b) => ({ sha256: sha256(b), dhashUnavailable: "fixture" }),
      visionReview: reviewer,
    },
    emptyAiVideoLedgerState(),
  );

  assert.equal(calls(), 2, "must evaluate bad candidate, reject it, and evaluate second clean candidate");
  assert.equal(res.executedType, "ken_burns_image");
  assert.equal(res.assetMeta?.identity?.sha256, sha256(goodBuf), "selected asset must be the clean replacement");
  assert.equal(res.assetMeta?.selection?.visionReview?.status, "RECOMMEND_APPROVE_HUMAN_REQUIRED");
  assert.equal(res.assetMeta?.selection?.visionReview?.autoApproved, false);
  assert.equal(res.assetMeta?.selection?.visionReview?.promptVersion, VISION_PROMPT_VERSION);
  assert.equal(res.assetMeta?.selection?.visionReview?.evaluatorVersion, VISION_EVALUATOR_VERSION);
  assert.equal(res.assetMeta?.selection?.visionReview?.processingVersion, VISION_PROCESSING_VERSION);
});

test("executeShot reviews LEGACY cached curated record missing current trace, replaces it when rejected, and skips vision in replayOnly", async () => {
  const badBuf = makePng("LEGACY_WRONG_BUILDING");
  const goodBuf = makePng("CLEAN_REPLACEMENT_PORTRAIT");
  const badId = "commons:File:Edwin_Hubble_legacy.png";
  const goodId = "commons:File:Edwin_Hubble_replacement.png";
  const bytesById = { [badId]: badBuf, [goodId]: goodBuf };
  const verifiedAssets = buildVerifiedRegistry(bytesById);
  const { store } = memoryShotAssetStore();
  const shot = hubbleShot();

  // Seed legacy cached curated record WITHOUT selection.visionReview trace.
  const legacyPath = store.objectPathFor(shot.id, "stock", "png");
  await store.putObject(legacyPath, badBuf, "image/png");
  await store.write({
    shotId: shot.id,
    kind: "stock",
    status: "COMPLETED",
    objectPath: legacyPath,
    contentType: "image/png",
    mediaType: "image",
    costUsd: 0,
    provider: "pexels-video-first",
    bytes: badBuf.byteLength,
    updatedAtIso: "2026-12-20T00:00:00.000Z",
    identity: { provider: "commons", sourceId: badId, sha256: sha256(badBuf), dhashUnavailable: "fixture" },
    provenance: {
      kind: "archival_documentary",
      provider: "commons",
      license: "CC_BY",
      author: "Archival Collection",
      pageUrl: `https://commons.wikimedia.org/wiki/${encodeURIComponent(badId)}`,
      credit: "Mount Wilson Archive / CC BY 4.0",
    },
    selection: { relevance: "keyword_match", entityLink: { name: "Edwin Hubble" } },
  });

  const provider: VisionReviewProvider = {
    name: "anthropic",
    model: "claude-sonnet-5",
    isAvailable: () => true,
    async reviewImage(input) {
      const isBad = input.image.buffer.toString("utf8").includes("LEGACY_WRONG_BUILDING");
      return {
        rawText: JSON.stringify({
          matchesContract: !isBad,
          depictedEntityType: isBad ? "building" : "person",
          visibleSubject: isBad ? "Old house" : "Portrait of Edwin Hubble",
          confidence: 0.94,
          detectedWatermarkOrStockLogo: false,
          detectedLegitimateText: false,
          groupPhotoMatchesIdentity: false,
          issues: isBad ? ["legacy bad asset"] : [],
          reason: isBad ? "Legacy approved asset depicts building" : "Valid replacement",
        }),
        usage: { inputTokens: 800, outputTokens: 100 },
        model: "claude-sonnet-5",
        costUsd: 0.0026,
      };
    },
  };

  const budget = await ProductionBudget.open(
    memoryBudgetStore(),
    { maxAiImageGenerations: 0, maxAiVideoClips: 0, maxGenerativeUsd: 0 },
    { capUsd: 5, fixedUsd: 0 },
  );

  // 1. replayOnly MUST NEVER invoke vision review.
  const replayHook = makeReviewer([provider]);
  const replayRes = await executeShot(
    shot,
    {
      topic: TOPIC,
      footageProvider: makeFootage(bytesById),
      imageProvider: dummyImageProvider,
      store,
      budget,
      units: { imageUsd: 0.05, veoClipUsd: 0.96, veoBilledSeconds: 8 },
      aiVideoCostConfig: getAiVideoCostConfig(),
      totalDurationSec: 1800,
      requireReal: false,
      replayOnly: true,
      visualPipeline: "anchored_v1",
      registry: new DocumentAssetRegistry(),
      verifiedAssets,
      identify: async (b) => ({ sha256: sha256(b), dhashUnavailable: "fixture" }),
      visionReview: replayHook.reviewer,
    },
    emptyAiVideoLedgerState(),
  );
  assert.equal(replayHook.calls(), 0, "replayOnly must NEVER trigger vision calls");
  assert.equal(replayRes.reused, true);

  // 2. Normal execution MUST review the legacy cached record, reject it, and replace it!
  const liveHook = makeReviewer([provider]);
  const liveRes = await executeShot(
    shot,
    {
      topic: TOPIC,
      footageProvider: makeFootage(bytesById),
      imageProvider: dummyImageProvider,
      store,
      budget,
      units: { imageUsd: 0.05, veoClipUsd: 0.96, veoBilledSeconds: 8 },
      aiVideoCostConfig: getAiVideoCostConfig(),
      totalDurationSec: 1800,
      requireReal: false,
      visualPipeline: "anchored_v1",
      registry: new DocumentAssetRegistry(),
      verifiedAssets,
      identify: async (b) => ({ sha256: sha256(b), dhashUnavailable: "fixture" }),
      visionReview: liveHook.reviewer,
    },
    emptyAiVideoLedgerState(),
  );
  assert.ok(liveHook.calls() >= 2, "must review legacy cached asset and replacement");
  assert.equal(liveRes.assetMeta?.identity?.sha256, sha256(goodBuf), "legacy bad asset must be replaced");
  assert.equal(liveRes.assetMeta?.selection?.visionReview?.status, "RECOMMEND_APPROVE_HUMAN_REQUIRED");
  assert.equal(liveRes.assetMeta?.selection?.visionReview?.autoApproved, false);
});

test("executeShot degrades gracefully (never crashes, never marks approved) when vision provider returns HTTP 401 with no fallback", async () => {
  const buf = makePng("HUBBLE_VALID_BYTES");
  const bytesById = { "commons:File:Edwin_Hubble_401.png": buf };
  const verifiedAssets = buildVerifiedRegistry(bytesById);
  const { store } = memoryShotAssetStore();
  const budget = await ProductionBudget.open(
    memoryBudgetStore(),
    { maxAiImageGenerations: 0, maxAiVideoClips: 0, maxGenerativeUsd: 0 },
    { capUsd: 5, fixedUsd: 0 },
  );

  const downProvider: VisionReviewProvider = {
    name: "anthropic",
    model: "claude-sonnet-5",
    isAvailable: () => true,
    async reviewImage() {
      throw new VisionProviderError("auth_error", "HTTP 401 invalid api key", { httpStatus: 401, billingUncertain: false });
    },
  };
  const { reviewer, calls } = makeReviewer([downProvider]);

  const res = await executeShot(
    hubbleShot(),
    {
      topic: TOPIC,
      footageProvider: makeFootage(bytesById),
      imageProvider: dummyImageProvider,
      store,
      budget,
      units: { imageUsd: 0.05, veoClipUsd: 0.96, veoBilledSeconds: 8 },
      aiVideoCostConfig: getAiVideoCostConfig(),
      totalDurationSec: 1800,
      requireReal: false,
      visualPipeline: "anchored_v1",
      registry: new DocumentAssetRegistry(),
      verifiedAssets,
      identify: async (b) => ({ sha256: sha256(b), dhashUnavailable: "fixture" }),
      visionReview: reviewer,
    },
    emptyAiVideoLedgerState(),
  );

  assert.equal(calls(), 1);
  assert.equal(res.executedType, "ken_burns_image");
  assert.equal(res.assetMeta?.selection?.visionReview?.status, "PROVIDER_UNAVAILABLE");
  assert.equal(res.assetMeta?.selection?.visionReview?.autoApproved, false);
});
