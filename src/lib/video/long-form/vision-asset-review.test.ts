/**
 * Offline unit & integration tests for pixel-level multimodal vision review,
 * automatic substitution of wrong images behind valid filenames, strict
 * disabled auto-approval, SHA-256 caching, hard budget caps, ledger guarding,
 * fail-closed JSON parsing, and Anthropic multimodal adapter formatting.
 *
 * Zero network calls, zero paid API spend (USD 0).
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  buildVisionReviewPrompt,
  decideVisionReviewOutcome,
  estimateVisionReviewCostUsd,
  isVisionAutoApproveEnabled,
  memoryVisionBudgetStore,
  memoryVisionReviewCacheStore,
  parseVisionReviewResponse,
  reviewAssetPixelsWithVision,
  selectAndVerifyCandidateWithVision,
  summarizeVisionCost,
  VISION_AUTO_APPROVE_ENABLED,
  VisionBudget,
  type VisionReviewProvider,
} from "./vision-asset-review";
import { createAnthropicVisionProvider, VisionProviderUnavailableError } from "@/lib/providers/vision/anthropic-vision";
import type { CuratableAsset, LinkContract } from "./verified-assets";

const COSMO_TOPIC = "Los grandes misterios del universo que la ciencia todavía no puede explicar";
const HUBBLE_CONTRACT: LinkContract = { kind: "IDENTITY", name: "Edwin Hubble" };
const EXPANSION_CONTRACT: LinkContract = {
  kind: "EVIDENCE",
  sourceIds: ["web-1", "web-6"],
  proposition: "divergencia sobre la constante de Hubble y la expansión del universo",
};

function makeCuratable(id: string, description: string, creditText = "ESA/Hubble"): CuratableAsset {
  return {
    id,
    source: "commons",
    sourceUrl: `https://commons.wikimedia.org/wiki/${encodeURIComponent(id)}`,
    mediaUrl: `https://upload.wikimedia.org/${encodeURIComponent(id)}`,
    mediaType: "image",
    mime: "image/jpeg",
    width: 2400,
    height: 1600,
    rights: { kind: "CC_BY" },
    licenseEvidence: { code: "cc-by-4.0", shortName: "CC BY 4.0" },
    creditText,
    description,
  };
}

function fakeProvider(responses: Record<string, string>, costUsd = 0.004): VisionReviewProvider & { calls: () => number } {
  let count = 0;
  return {
    name: "anthropic",
    model: "claude-sonnet-5",
    isAvailable: () => true,
    calls: () => count,
    async reviewImage(input) {
      count++;
      const tag = input.image.buffer.toString("utf8");
      const rawText = responses[tag];
      if (!rawText) throw new Error(`unexpected image tag: ${tag}`);
      return {
        rawText,
        usage: { inputTokens: 900, outputTokens: 120 },
        model: "claude-sonnet-5",
        costUsd,
      };
    },
  };
}

test("auto-approval remains strictly disabled in code", () => {
  assert.equal(VISION_AUTO_APPROVE_ENABLED, false);
  assert.equal(isVisionAutoApproveEnabled(), false);
  assert.equal(
    decideVisionReviewOutcome(
      {
        matchesContract: true,
        depictedEntityType: "person",
        visibleSubject: "Studio portrait of Edwin Hubble",
        confidence: 0.99,
        detectedTextOrWatermark: false,
        issues: [],
        reason: "Clear authentic portrait",
      },
      HUBBLE_CONTRACT,
    ),
    "RECOMMEND_APPROVE_HUMAN_REQUIRED",
  );
});

test("pixel vision catches a wrong photo behind a PERFECT filename and auto-substitutes the next valid candidate", async () => {
  const provider = fakeProvider({
    "wrong-house-pixels": JSON.stringify({
      matchesContract: false,
      depictedEntityType: "building",
      visibleSubject: "Exterior view of a two-story residential house",
      confidence: 0.96,
      detectedTextOrWatermark: false,
      issues: ["depicts a building, not the person"],
      reason: "Filename claims portrait of Edwin Hubble, but pixels show a house.",
    }),
    "watermarked-portrait": JSON.stringify({
      matchesContract: true,
      depictedEntityType: "person",
      visibleSubject: "Portrait of Edwin Hubble with stock watermark across center",
      confidence: 0.91,
      detectedTextOrWatermark: true,
      issues: ["intrusive watermark"],
      reason: "Watermark detected across face.",
    }),
    "real-hubble-portrait": JSON.stringify({
      matchesContract: true,
      depictedEntityType: "person",
      visibleSubject: "Black-and-white studio portrait of astronomer Edwin Hubble",
      confidence: 0.95,
      detectedTextOrWatermark: false,
      issues: [],
      reason: "Matches Edwin Hubble portrait cleanly.",
    }),
  });

  const cache = memoryVisionReviewCacheStore();
  const budget = await VisionBudget.open(memoryVisionBudgetStore(), "req-sub-1", {
    maxImagesPerDocumentary: 10,
    maxCostPerImageUsd: 0.02,
    maxTotalVisionUsd: 0.2,
  });

  // Note: the bad house has a deceptive PERFECT filename & description so metadata CANNOT catch it!
  const result = await selectAndVerifyCandidateWithVision(
    [
      {
        asset: makeCuratable("commons:File:Edwin_Hubble_studio_portrait_1931.jpg", "Studio portrait of astronomer Edwin Hubble", "Archive A"),
        downloadBuffer: async () => Buffer.from("wrong-house-pixels"),
      },
      {
        asset: makeCuratable("commons:File:Edwin_Hubble_portrait_clean.jpg", "Portrait of astronomer Edwin Hubble", "Archive B"),
        downloadBuffer: async () => Buffer.from("watermarked-portrait"),
      },
      {
        asset: makeCuratable("commons:File:Edwin_Hubble_Hagemeyer_portrait.jpg", "Studio portrait of Edwin Powell Hubble", "Johan Hagemeyer / Huntington Library"),
        downloadBuffer: async () => Buffer.from("real-hubble-portrait"),
      },
      // Bad metadata candidate — filtered FREE before vision is ever called!
      {
        asset: makeCuratable("commons:File:Edwin_Hubble_House_exterior.jpg", "House of Edwin Hubble", "Archive C"),
        downloadBuffer: async () => { throw new Error("must not download metadata-rejected asset"); },
      },
    ],
    HUBBLE_CONTRACT,
    {
      requestId: "req-sub-1",
      provider,
      cache,
      budget,
      topicContext: COSMO_TOPIC,
      enabled: true,
    },
  );

  assert.equal(result.status, "RECOMMENDED");
  assert.equal(result.autoApproved, false);
  if (result.status === "RECOMMENDED") {
    assert.equal(result.selected.id, "commons:File:Edwin_Hubble_Hagemeyer_portrait.jpg");
    assert.equal(result.substitutedCount, 2, "skipped wrong house + watermarked image");
    assert.equal(result.rejected.length, 3, "1 metadata + 2 vision rejections");
    assert.ok(result.rejected.some((r) => r.stage === "metadata" && r.costUsd === 0));
    assert.equal(result.visionCalls, 3);
    assert.equal(result.cacheHits, 0);
    assert.equal(result.totalCostUsd, 0.012);
  }
});

test("cache hit reuses prior pixel review at USD 0 and ledger guard runs at most once per (sha256, contractKey, model)", async () => {
  const provider = fakeProvider({
    "cmb-diagram": JSON.stringify({
      matchesContract: true,
      depictedEntityType: "diagram",
      visibleSubject: "Hubble constant measurement infographic comparing local and CMB values",
      confidence: 0.92,
      detectedTextOrWatermark: false,
      issues: [],
      reason: "Directly supports the proposition.",
    }),
  }, 0.003);

  const cache = memoryVisionReviewCacheStore();
  const budget = await VisionBudget.open(memoryVisionBudgetStore(), "req-cache-1");
  const ledgerRows = new Map<string, { result: unknown; costUsd: number }>();
  let ledgerCalls = 0;
  const runGuarded = async <T>(
    spec: { projectId: string; shotId: string; provider: string; model: string; method: string; inputFingerprint: unknown; reservedUsd: number },
    call: () => Promise<{ result: T; costUsd: number; resultRef: string }>,
  ) => {
    const key = `${spec.projectId}|${spec.shotId}|${spec.model}`;
    const prev = ledgerRows.get(key);
    if (prev) return { result: prev.result as T, costUsd: 0, reused: true };
    ledgerCalls++;
    const out = await call();
    ledgerRows.set(key, { result: out.result, costUsd: out.costUsd });
    return { result: out.result, costUsd: out.costUsd, reused: false };
  };

  const first = await reviewAssetPixelsWithVision(
    { assetId: "p-36", buffer: Buffer.from("cmb-diagram"), mimeType: "image/png", contract: EXPANSION_CONTRACT },
    { requestId: "req-cache-1", provider, cache, budget, runGuarded, enabled: true },
  );
  assert.equal(first.status, "REVIEWED");
  assert.equal(first.cacheHit, false);
  assert.equal(first.costUsd, 0.003);

  const second = await reviewAssetPixelsWithVision(
    { assetId: "p-36", buffer: Buffer.from("cmb-diagram"), mimeType: "image/png", contract: EXPANSION_CONTRACT },
    { requestId: "req-cache-1", provider, cache, budget, runGuarded, enabled: true },
  );
  assert.equal(second.status, "REVIEWED");
  assert.equal(second.cacheHit, true);
  assert.equal(second.costUsd, 0);
  assert.equal(provider.calls(), 1);
  assert.equal(ledgerCalls, 1);

  const pnl = summarizeVisionCost(Object.values(cache.all()), 1);
  assert.equal(pnl.freshCalls, 1);
  assert.equal(pnl.cacheHits, 1);
  assert.equal(pnl.totalCostUsd, 0.003);
  assert.equal(pnl.savedByCacheUsd, 0.003);
});

test("hard vision budget caps stop spend cleanly (maxImagesPerDocumentary and maxTotalVisionUsd)", async () => {
  const provider = fakeProvider({
    "img-1": JSON.stringify({
      matchesContract: false,
      depictedEntityType: "sports_action",
      visibleSubject: "Football player during playoffs",
      confidence: 0.94,
      detectedTextOrWatermark: false,
      issues: ["wrong profession"],
      reason: "Shows NFL athlete, not cosmologist.",
    }),
    "img-2": JSON.stringify({
      matchesContract: true,
      depictedEntityType: "person",
      visibleSubject: "Portrait",
      confidence: 0.9,
      detectedTextOrWatermark: false,
      issues: [],
      reason: "Valid.",
    }),
  }, 0.01);

  const cache = memoryVisionReviewCacheStore();
  const budgetStore = memoryVisionBudgetStore();
  const budget = await VisionBudget.open(budgetStore, "req-cap-1", {
    maxImagesPerDocumentary: 1,
    maxCostPerImageUsd: 0.015,
    maxTotalVisionUsd: 0.02,
  });

  const first = await reviewAssetPixelsWithVision(
    { assetId: "a1", buffer: Buffer.from("img-1"), mimeType: "image/jpeg", contract: HUBBLE_CONTRACT },
    { requestId: "req-cap-1", provider, cache, budget, enabled: true },
  );
  assert.equal(first.status, "REVIEWED");
  if (first.status === "REVIEWED") assert.equal(first.record.outcome, "REJECT_AND_REPLACE");

  const second = await reviewAssetPixelsWithVision(
    { assetId: "a2", buffer: Buffer.from("img-2"), mimeType: "image/jpeg", contract: HUBBLE_CONTRACT },
    { requestId: "req-cap-1", provider, cache, budget, enabled: true },
  );
  assert.equal(second.status, "BUDGET_EXCEEDED");
  assert.equal(provider.calls(), 1, "second call never leaves process once cap hit");

  // Reopening cannot widen the cap.
  const reopened = await VisionBudget.open(budgetStore, "req-cap-1", {
    maxImagesPerDocumentary: 100,
    maxCostPerImageUsd: 1,
    maxTotalVisionUsd: 50,
  });
  assert.equal(reopened.config.maxImagesPerDocumentary, 1);
  assert.equal(reopened.config.maxTotalVisionUsd, 0.02);
});

test("fail-closed parser rejects malformed JSON, missing fields, and out-of-range confidence", () => {
  assert.equal(parseVisionReviewResponse("not json").ok, false);
  assert.equal(parseVisionReviewResponse('{"matchesContract": true}').ok, false);
  assert.equal(
    parseVisionReviewResponse(
      JSON.stringify({
        matchesContract: true,
        depictedEntityType: "person",
        visibleSubject: "x",
        confidence: 1.5,
        detectedTextOrWatermark: false,
        issues: [],
        reason: "x",
      }),
    ).ok,
    false,
  );
  assert.equal(
    parseVisionReviewResponse(
      JSON.stringify({
        matchesContract: true,
        depictedEntityType: "invented_type",
        visibleSubject: "x",
        confidence: 0.9,
        detectedTextOrWatermark: false,
        issues: [],
        reason: "x",
      }),
    ).ok,
    false,
  );
  // Fenced JSON block parses cleanly.
  const fenced = parseVisionReviewResponse(
    '```json\n{"matchesContract":true,"depictedEntityType":"person","visibleSubject":"portrait","confidence":0.88,"detectedTextOrWatermark":false,"issues":[],"reason":"ok"}\n```',
  );
  assert.equal(fenced.ok, true);
  // Low confidence routes to NEEDS_HUMAN_REVIEW (never pass).
  if (fenced.ok) {
    assert.equal(
      decideVisionReviewOutcome({ ...fenced.verdict, confidence: 0.42 }, HUBBLE_CONTRACT),
      "NEEDS_HUMAN_REVIEW",
    );
  }
});

test("Anthropic multimodal adapter sends base64 image block, computes token cost, and fails closed without API key", async () => {
  const missing = createAnthropicVisionProvider({ apiKey: "" });
  assert.equal(missing.isAvailable(), false);
  await assert.rejects(
    missing.reviewImage({
      image: { buffer: Buffer.from("abc"), mimeType: "image/jpeg" },
      prompt: buildVisionReviewPrompt(HUBBLE_CONTRACT, { topicContext: COSMO_TOPIC }),
      maxTokens: 200,
      maxCostUsd: 0.02,
    }),
    VisionProviderUnavailableError,
  );

  let captured: unknown = null;
  const adapter = createAnthropicVisionProvider({
    apiKey: "test-key-offline-only",
    model: "claude-sonnet-5",
    rates: { inputUsdPer1MTokens: 2, outputUsdPer1MTokens: 10 },
    clientFactory: async () => ({
      messages: {
        async create(params) {
          captured = params;
          return {
            id: "msg_test_1",
            model: "claude-sonnet-5",
            content: [
              {
                type: "text",
                text: JSON.stringify({
                  matchesContract: true,
                  depictedEntityType: "person",
                  visibleSubject: "Studio portrait of Edwin Hubble",
                  confidence: 0.96,
                  detectedTextOrWatermark: false,
                  issues: [],
                  reason: "Matches subject clearly",
                }),
              },
            ],
            usage: { input_tokens: 1000, output_tokens: 150 },
          };
        },
      },
    }),
  });
  assert.equal(adapter.isAvailable(), true);
  const res = await adapter.reviewImage({
    image: { buffer: Buffer.from("fake-jpeg"), mimeType: "image/jpeg" },
    prompt: "Verify pixels",
    maxTokens: 320,
    maxCostUsd: 0.02,
  });
  assert.equal(res.costUsd, estimateVisionReviewCostUsd({ inputTokens: 1000, outputTokens: 150 }));
  assert.equal(res.costUsd, 0.0035);
  assert.equal(res.providerJobId, "msg_test_1");
  const req = captured as { model: string; max_tokens: number; messages: Array<{ content: Array<{ type: string; source?: { type: string; media_type: string; data: string } }> }> };
  assert.equal(req.model, "claude-sonnet-5");
  assert.equal(req.messages[0].content[0].type, "image");
  assert.equal(req.messages[0].content[0].source?.type, "base64");
  assert.equal(req.messages[0].content[0].source?.media_type, "image/jpeg");
  assert.equal(req.messages[0].content[0].source?.data, Buffer.from("fake-jpeg").toString("base64"));
  assert.equal(req.messages[0].content[1].type, "text");
});
