/**
 * Offline unit & resilience certification tests for Cinematic V6 multimodal
 * pixel-level vision review (`vision-asset-review.ts` v2), Anthropic primary
 * adapter (`anthropic-vision.ts`), and Gemini fallback adapter (`gemini-vision.ts`).
 *
 * All provider calls in this suite are SIMULATED via deterministic offline stubs
 * (zero network calls, zero paid API spend — USD 0).
 * Auto-approval remains strictly disabled (`VISION_AUTO_APPROVE_ENABLED = false`).
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  buildVisionReviewPrompt,
  canonicalContractKey,
  decideVisionReviewOutcome,
  estimateVisionReviewCostUsd,
  isVisionAutoApproveEnabled,
  memoryAtomicVisionBudgetStore,
  memoryVisionReviewCacheStore,
  parseVisionReviewResponse,
  reviewAssetPixelsWithVision,
  selectAndVerifyCandidateWithVision,
  summarizeVisionCost,
  VISION_AUTO_APPROVE_ENABLED,
  VISION_EVALUATOR_VERSION,
  VISION_PROCESSING_VERSION,
  VISION_PROMPT_VERSION,
  VISION_TARGET_COST_PER_DOC_USD,
  visionCacheKey,
  VisionProviderError,
  type VisionReviewProvider,
} from "./vision-asset-review";
import { createAnthropicVisionProvider, VisionProviderUnavailableError } from "@/lib/providers/vision/anthropic-vision";
import { createGeminiVisionProvider } from "@/lib/providers/vision/gemini-vision";
import type { CuratableAsset, LinkContract } from "./verified-assets";

const COSMO_TOPIC = "Los grandes misterios del universo que la ciencia todavía no puede explicar";
const HUBBLE_CONTRACT: LinkContract = { kind: "IDENTITY", name: "Edwin Hubble" };
const EXPANSION_CONTRACT: LinkContract = {
  kind: "EVIDENCE",
  sourceIds: ["web-1", "web-3"],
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

function fakeProvider(
  responses: Record<string, string | Error>,
  opts: { name?: string; model?: string; costUsd?: number; delayMs?: number; available?: boolean } = {},
): VisionReviewProvider & { calls: () => number } {
  const name = opts.name ?? "anthropic";
  const model = opts.model ?? "claude-sonnet-5";
  const costUsd = opts.costUsd ?? 0.004;
  let count = 0;
  return {
    name,
    model,
    isAvailable: () => opts.available ?? true,
    calls: () => count,
    async reviewImage(input) {
      count++;
      if (opts.delayMs) await new Promise((r) => setTimeout(r, opts.delayMs));
      const tag = input.image.buffer.toString("utf8");
      const entry = responses[tag];
      if (entry instanceof Error) throw entry;
      if (typeof entry !== "string") throw new Error(`unexpected image tag: ${tag}`);
      return {
        rawText: entry,
        usage: { inputTokens: 900, outputTokens: 120 },
        model,
        costUsd,
      };
    },
  };
}

const verdictJson = (overrides: Record<string, unknown> = {}) =>
  JSON.stringify({
    matchesContract: true,
    depictedEntityType: "person",
    visibleSubject: "Black-and-white studio portrait of Edwin Hubble",
    confidence: 0.95,
    detectedWatermarkOrStockLogo: false,
    detectedLegitimateText: false,
    groupPhotoMatchesIdentity: false,
    issues: [],
    reason: "Matches contract clearly.",
    ...overrides,
  });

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
        detectedWatermarkOrStockLogo: false,
        detectedLegitimateText: false,
        groupPhotoMatchesIdentity: false,
        issues: [],
        reason: "Clear authentic portrait",
      },
      HUBBLE_CONTRACT,
    ),
    "RECOMMEND_APPROVE_HUMAN_REQUIRED",
  );
});

test("visual quality distinguishes legitimate text (chart/map/infographic/document) from watermarks and valid group photos from crowds", () => {
  for (const entityType of ["chart", "map", "infographic", "document"] as const) {
    assert.equal(
      decideVisionReviewOutcome(
        {
          matchesContract: true,
          depictedEntityType: entityType,
          visibleSubject: `Authentic ${entityType} with axis labels and citations`,
          confidence: 0.93,
          detectedWatermarkOrStockLogo: false,
          detectedLegitimateText: true,
          groupPhotoMatchesIdentity: false,
          issues: [],
          reason: `Valid scientific ${entityType} containing legitimate text.`,
        },
        EXPANSION_CONTRACT,
      ),
      "RECOMMEND_APPROVE_HUMAN_REQUIRED",
      `${entityType} with legitimate text must NOT be rejected`,
    );
  }

  // Intrusive watermark MUST be rejected even if matchesContract is true.
  assert.equal(
    decideVisionReviewOutcome(
      {
        matchesContract: true,
        depictedEntityType: "chart",
        visibleSubject: "Chart covered by Getty stock watermark",
        confidence: 0.95,
        detectedWatermarkOrStockLogo: true,
        detectedLegitimateText: true,
        groupPhotoMatchesIdentity: false,
        issues: ["stock agency watermark"],
        reason: "Watermark across image.",
      },
      EXPANSION_CONTRACT,
    ),
    "REJECT_AND_REPLACE",
  );

  // Legitimate archival group photo clearly depicting the person passes.
  assert.equal(
    decideVisionReviewOutcome(
      {
        matchesContract: true,
        depictedEntityType: "group_photo",
        visibleSubject: "1931 Mount Wilson astronomers group photo featuring Edwin Hubble center",
        confidence: 0.91,
        detectedWatermarkOrStockLogo: false,
        detectedLegitimateText: false,
        groupPhotoMatchesIdentity: true,
        issues: [],
        reason: "Target person clearly identified in archival group photo.",
      },
      HUBBLE_CONTRACT,
    ),
    "RECOMMEND_APPROVE_HUMAN_REQUIRED",
  );

  // Unidentifiable crowd / mismatched group photo is rejected.
  assert.equal(
    decideVisionReviewOutcome(
      {
        matchesContract: true,
        depictedEntityType: "group_photo",
        visibleSubject: "Crowd of conference attendees, target not identifiable",
        confidence: 0.88,
        detectedWatermarkOrStockLogo: false,
        detectedLegitimateText: false,
        groupPhotoMatchesIdentity: false,
        issues: ["unidentifiable crowd"],
        reason: "Cannot confirm identity in crowd.",
      },
      HUBBLE_CONTRACT,
    ),
    "REJECT_AND_REPLACE",
  );
});

test("contextual cache key changes when ANY of the 9 editorial/model/version dimensions changes", () => {
  const base = {
    assetSha256: "abcdef0123456789",
    contractKey: canonicalContractKey(EXPANSION_CONTRACT),
    proposition: "expansión acelerada del universo",
    topicContext: COSMO_TOPIC,
    provider: "anthropic",
    model: "claude-sonnet-5",
    promptVersion: VISION_PROMPT_VERSION,
    evaluatorVersion: VISION_EVALUATOR_VERSION,
    processingVersion: VISION_PROCESSING_VERSION,
  };
  const baseKey = visionCacheKey(base);

  const mutations: Array<[string, Partial<typeof base>]> = [
    ["assetSha256", { assetSha256: "9999999999999999" }],
    ["contractKey", { contractKey: "EVIDENCE:web-2" }],
    ["proposition", { proposition: "materia oscura en cúmulos de galaxias" }],
    ["topicContext", { topicContext: "historia económica del siglo XX" }],
    ["provider", { provider: "gemini" }],
    ["model", { model: "claude-opus-4" }],
    ["promptVersion", { promptVersion: "v2.1" }],
    ["evaluatorVersion", { evaluatorVersion: "v2.1" }],
    ["processingVersion", { processingVersion: "thumb-1024-q90-v2" }],
  ];
  for (const [label, patch] of mutations) {
    assert.notEqual(visionCacheKey({ ...base, ...patch }), baseKey, `cache key must change when ${label} changes`);
  }
  // Normalization equivalence (accent/case/whitespace) keeps cache hits intact.
  assert.equal(
    visionCacheKey({ ...base, proposition: "  EXPANSION   acelerada del   universo " }),
    baseKey,
  );
});

test("pixel vision catches a wrong photo behind a PERFECT filename and auto-substitutes cleanly", async () => {
  const provider = fakeProvider({
    "wrong-house-pixels": verdictJson({
      matchesContract: false,
      depictedEntityType: "building",
      visibleSubject: "Exterior view of a residential house",
      confidence: 0.96,
      issues: ["building not person"],
      reason: "Filename claims portrait, pixels show house.",
    }),
    "watermarked-portrait": verdictJson({
      detectedWatermarkOrStockLogo: true,
      issues: ["intrusive watermark"],
      reason: "Watermark detected across face.",
    }),
    "real-hubble-portrait": verdictJson({
      visibleSubject: "Studio portrait of astronomer Edwin Hubble",
      reason: "Matches Edwin Hubble portrait cleanly.",
    }),
  });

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
      {
        asset: makeCuratable("commons:File:Edwin_Hubble_House_exterior.jpg", "House of Edwin Hubble", "Archive C"),
        downloadBuffer: async () => { throw new Error("must not download metadata-rejected asset"); },
      },
    ],
    HUBBLE_CONTRACT,
    {
      requestId: "req-sub-1",
      providers: [provider],
      cache: memoryVisionReviewCacheStore(),
      budgetStore: memoryAtomicVisionBudgetStore(),
      budgetConfig: { maxImagesPerDocumentary: 10, maxCostPerImageUsd: 0.02, maxTotalVisionUsd: 0.2 },
      topicContext: COSMO_TOPIC,
      enabled: true,
    },
  );

  assert.equal(result.status, "RECOMMENDED");
  assert.equal(result.autoApproved, false);
  if (result.status === "RECOMMENDED") {
    assert.equal(result.selected.id, "commons:File:Edwin_Hubble_Hagemeyer_portrait.jpg");
    assert.equal(result.substitutedCount, 2);
    assert.equal(result.rejected.length, 3);
    assert.ok(result.rejected.some((r) => r.stage === "metadata" && r.costUsd === 0));
    assert.equal(result.visionCalls, 3);
    assert.equal(result.totalCostUsd, 0.012);
  }
});

test("atomic concurrency: 6 parallel workers vs cap of 2 images admit strictly 2 and reject 4", async () => {
  const responses: Record<string, string> = {};
  for (let i = 0; i < 6; i++) responses[`concurrent-img-${i}`] = verdictJson();
  const provider = fakeProvider(responses, { costUsd: 0.005, delayMs: 25 });
  const budgetStore = memoryAtomicVisionBudgetStore();
  const cache = memoryVisionReviewCacheStore();

  const results = await Promise.all(
    Array.from({ length: 6 }, (_, i) =>
      reviewAssetPixelsWithVision(
        { assetId: `a-${i}`, buffer: Buffer.from(`concurrent-img-${i}`), mimeType: "image/jpeg", contract: HUBBLE_CONTRACT },
        {
          requestId: "req-race-1",
          providers: [provider],
          cache,
          budgetStore,
          budgetConfig: { maxImagesPerDocumentary: 2, maxCostPerImageUsd: 0.02, maxTotalVisionUsd: 0.45 },
          topicContext: COSMO_TOPIC,
          enabled: true,
        },
      ),
    ),
  );

  const admitted = results.filter((r) => r.status === "REVIEWED");
  const blocked = results.filter((r) => r.status === "BUDGET_EXCEEDED");
  assert.equal(admitted.length, 2);
  assert.equal(blocked.length, 4);
  assert.equal(provider.calls(), 2, "concurrent requests must never overshoot hard cap");

  const snap = await budgetStore.snapshot("req-race-1");
  assert.equal(snap.committedCount, 2);
  assert.equal(snap.committedUsd, 0.01);
});

test("abandoned lease reclamation holds exposure in cap and uncertain charges never duplicate-bill", async () => {
  const store = memoryAtomicVisionBudgetStore();
  const cfg = { maxImagesPerDocumentary: 1, maxCostPerImageUsd: 0.02, maxTotalVisionUsd: 0.05, leaseSeconds: 60 };

  const reserved = await store.tryReserve({
    requestId: "req-lease-1",
    cacheKey: "k-abandoned",
    provider: "anthropic",
    model: "claude-sonnet-5",
    reserveUsd: 0.02,
    config: cfg,
    nowIso: "2026-12-24T00:00:00.000Z",
  });
  assert.equal(reserved.admit, true);

  // Worker dies; 2 minutes later reaper reclaims expired lease as ABANDONED_UNCERTAIN.
  const reclaimed = await store.reclaimAbandoned({
    requestId: "req-lease-1",
    nowIso: "2026-12-24T00:02:00.000Z",
  });
  assert.equal(reclaimed, 1);

  const snap = await store.snapshot("req-lease-1");
  assert.equal(snap.uncertainCount, 1);
  assert.equal(snap.uncertainUsd, 0.02);
  assert.equal(snap.totalExposureUsd, 0.02);

  // Retrying same key is refused (BILLING_UNCERTAIN) — never double-bills.
  const retry = await store.tryReserve({
    requestId: "req-lease-1",
    cacheKey: "k-abandoned",
    provider: "anthropic",
    model: "claude-sonnet-5",
    reserveUsd: 0.02,
    config: cfg,
    nowIso: "2026-12-24T00:03:00.000Z",
  });
  assert.equal(retry.admit, false);
  if (!retry.admit) assert.equal(retry.reason, "BILLING_UNCERTAIN");

  // Once reconciled manually, settling records final actual charge cleanly.
  assert.equal(await store.settle({ requestId: "req-lease-1", cacheKey: "k-abandoned", actualUsd: 0.004 }), true);
  const finalSnap = await store.snapshot("req-lease-1");
  assert.equal(finalSnap.committedCount, 1);
  assert.equal(finalSnap.uncertainCount, 0);
  assert.equal(finalSnap.committedUsd, 0.004);
});

test("resilience: HTTP 401/403/429 fall back Anthropic -> Gemini; 5xx/timeout hold UNCERTAIN without retry", async () => {
  for (const [kind, status] of [
    ["auth_error", 401],
    ["auth_error", 403],
    ["rate_limited", 429],
  ] as const) {
    const primary = fakeProvider(
      { "img-fb": new VisionProviderError(kind, `Anthropic HTTP ${status}`, { httpStatus: status, billingUncertain: false }) },
      { name: "anthropic", model: "claude-sonnet-5" },
    );
    const fallback = fakeProvider(
      { "img-fb": verdictJson({ reason: "Verified via Gemini fallback" }) },
      { name: "gemini", model: "gemini-3.5-flash-lite", costUsd: 0.0008 },
    );
    const budgetStore = memoryAtomicVisionBudgetStore();
    const res = await reviewAssetPixelsWithVision(
      { assetId: "fb-1", buffer: Buffer.from("img-fb"), mimeType: "image/jpeg", contract: HUBBLE_CONTRACT },
      {
        requestId: `req-fb-${status}`,
        providers: [primary, fallback],
        cache: memoryVisionReviewCacheStore(),
        budgetStore,
        topicContext: COSMO_TOPIC,
        enabled: true,
      },
    );
    assert.equal(res.status, "REVIEWED");
    if (res.status === "REVIEWED") {
      assert.deepEqual(res.attemptedProviders, ["anthropic:claude-sonnet-5", "gemini:gemini-3.5-flash-lite"]);
      assert.equal(res.record.provider, "gemini");
      assert.equal(res.record.outcome, "RECOMMEND_APPROVE_HUMAN_REQUIRED");
      assert.equal(res.record.autoApproved, false);
    }
    const snap = await budgetStore.snapshot(`req-fb-${status}`);
    assert.equal(snap.releasedCount, 1, `HTTP ${status} must release primary slot before fallback`);
    assert.equal(snap.committedCount, 1);
  }

  // Billing-uncertain failures (5xx / timeout) MUST NOT blindly fall back.
  for (const [kind, status] of [
    ["upstream_error", 503],
    ["timeout", undefined],
  ] as const) {
    const primary = fakeProvider(
      { "img-unc": new VisionProviderError(kind, `failure ${kind}`, { httpStatus: status, billingUncertain: true }) },
      { name: "anthropic", model: "claude-sonnet-5" },
    );
    const fallback = fakeProvider(
      { "img-unc": verdictJson() },
      { name: "gemini", model: "gemini-3.5-flash-lite" },
    );
    const budgetStore = memoryAtomicVisionBudgetStore();
    const res = await reviewAssetPixelsWithVision(
      { assetId: "unc-1", buffer: Buffer.from("img-unc"), mimeType: "image/jpeg", contract: HUBBLE_CONTRACT },
      {
        requestId: `req-unc-${kind}`,
        providers: [primary, fallback],
        cache: memoryVisionReviewCacheStore(),
        budgetStore,
        topicContext: COSMO_TOPIC,
        enabled: true,
      },
    );
    assert.equal(res.status, "PROVIDER_UNAVAILABLE");
    if (res.status === "PROVIDER_UNAVAILABLE") assert.equal(res.billingUncertain, true);
    assert.equal(fallback.calls(), 0, `${kind} must NOT trigger duplicate fallback call`);
    const snap = await budgetStore.snapshot(`req-unc-${kind}`);
    assert.equal(snap.uncertainCount, 1);
  }
});

test("malformed JSON fails closed (UNVERIFIED) and missing credentials degrade gracefully", async () => {
  const badJsonProvider = fakeProvider({ "bad-json": "Sure! Here is a nice portrait of Hubble." });
  const badRes = await reviewAssetPixelsWithVision(
    { assetId: "bj-1", buffer: Buffer.from("bad-json"), mimeType: "image/jpeg", contract: HUBBLE_CONTRACT },
    {
      requestId: "req-bad-json",
      providers: [badJsonProvider],
      cache: memoryVisionReviewCacheStore(),
      budgetStore: memoryAtomicVisionBudgetStore(),
      enabled: true,
    },
  );
  assert.equal(badRes.status, "REVIEWED");
  if (badRes.status === "REVIEWED") {
    assert.equal(badRes.record.outcome, "UNVERIFIED");
    assert.equal(badRes.record.autoApproved, false);
    assert.ok(badRes.record.parseError);
  }

  const unavailableProvider = fakeProvider({}, { available: false });
  const noCredsRes = await reviewAssetPixelsWithVision(
    { assetId: "nc-1", buffer: Buffer.from("any"), mimeType: "image/jpeg", contract: HUBBLE_CONTRACT },
    {
      requestId: "req-no-creds",
      providers: [unavailableProvider],
      cache: memoryVisionReviewCacheStore(),
      budgetStore: memoryAtomicVisionBudgetStore(),
      enabled: true,
    },
  );
  assert.equal(noCredsRes.status, "PROVIDER_UNAVAILABLE");
  if (noCredsRes.status === "PROVIDER_UNAVAILABLE") assert.equal(noCredsRes.billingUncertain, false);
});

test("cache hit reuses at USD 0, guards ledger once, and reports target USD 0.15 profitability", async () => {
  const provider = fakeProvider({ "cmb-diagram": verdictJson({ depictedEntityType: "diagram", detectedLegitimateText: true }) }, { costUsd: 0.003 });
  const cache = memoryVisionReviewCacheStore();
  const budgetStore = memoryAtomicVisionBudgetStore();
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
    { requestId: "req-cache-1", providers: [provider], cache, budgetStore, runGuarded, topicContext: COSMO_TOPIC, enabled: true },
  );
  const second = await reviewAssetPixelsWithVision(
    { assetId: "p-36", buffer: Buffer.from("cmb-diagram"), mimeType: "image/png", contract: EXPANSION_CONTRACT },
    { requestId: "req-cache-1", providers: [provider], cache, budgetStore, runGuarded, topicContext: COSMO_TOPIC, enabled: true },
  );
  assert.equal(first.status, "REVIEWED");
  assert.equal(second.status, "REVIEWED");
  assert.equal(second.cacheHit, true);
  assert.equal(second.costUsd, 0);
  assert.equal(provider.calls(), 1);
  assert.equal(ledgerCalls, 1);

  const pnl = summarizeVisionCost(Object.values(cache.all()), 1);
  assert.equal(pnl.targetCostUsd, VISION_TARGET_COST_PER_DOC_USD);
  assert.equal(pnl.withinTargetUsd, true);
  assert.equal(pnl.savedByCacheUsd, 0.003);
});

test("fail-closed parser handles legacy detectedTextOrWatermark and rejects malformed inputs", () => {
  assert.equal(parseVisionReviewResponse("not json").ok, false);
  assert.equal(parseVisionReviewResponse('{"matchesContract": true}').ok, false);
  const legacy = parseVisionReviewResponse(
    JSON.stringify({
      matchesContract: true,
      depictedEntityType: "person",
      visibleSubject: "portrait",
      confidence: 0.9,
      detectedTextOrWatermark: false,
      issues: [],
      reason: "ok",
    }),
  );
  assert.equal(legacy.ok, true);
  if (legacy.ok) {
    assert.equal(legacy.verdict.detectedWatermarkOrStockLogo, false);
    assert.equal(legacy.verdict.detectedLegitimateText, false);
    assert.equal(legacy.verdict.groupPhotoMatchesIdentity, false);
  }
});

test("Anthropic adapter (claude-sonnet-5 $2/$10) & Gemini fallback adapter format requests and classify HTTP errors", async () => {
  const missingAnthropic = createAnthropicVisionProvider({ apiKey: "" });
  assert.equal(missingAnthropic.isAvailable(), false);
  await assert.rejects(
    missingAnthropic.reviewImage({
      image: { buffer: Buffer.from("abc"), mimeType: "image/jpeg" },
      prompt: buildVisionReviewPrompt(HUBBLE_CONTRACT, { topicContext: COSMO_TOPIC }),
      maxTokens: 200,
      maxCostUsd: 0.02,
    }),
    VisionProviderUnavailableError,
  );

  // Anthropic 401 classification (billingUncertain: false).
  const auth401 = createAnthropicVisionProvider({
    apiKey: "bad-key",
    clientFactory: async () => ({
      messages: {
        async create() {
          throw Object.assign(new Error("invalid x-api-key"), { status: 401 });
        },
      },
    }),
  });
  await assert.rejects(
    auth401.reviewImage({ image: { buffer: Buffer.from("x"), mimeType: "image/jpeg" }, prompt: "p", maxTokens: 100, maxCostUsd: 0.02 }),
    (err: unknown) => err instanceof VisionProviderError && err.kind === "auth_error" && err.billingUncertain === false,
  );

  // Anthropic success + confirmed claude-sonnet-5 $2/M in, $10/M out calculation.
  const okAnthropic = createAnthropicVisionProvider({
    apiKey: "test-key",
    model: "claude-sonnet-5",
    rates: { inputUsdPer1MTokens: 2, outputUsdPer1MTokens: 10 },
    clientFactory: async () => ({
      messages: {
        async create() {
          return {
            id: "msg_1",
            model: "claude-sonnet-5",
            content: [{ type: "text", text: verdictJson() }],
            usage: { input_tokens: 1000, output_tokens: 150 },
          };
        },
      },
    }),
  });
  const aRes = await okAnthropic.reviewImage({ image: { buffer: Buffer.from("jpeg"), mimeType: "image/jpeg" }, prompt: "p", maxTokens: 200, maxCostUsd: 0.02 });
  assert.equal(aRes.costUsd, estimateVisionReviewCostUsd({ inputTokens: 1000, outputTokens: 150 }));
  assert.equal(aRes.costUsd, 0.0035);

  // Gemini fallback adapter (zero new deps, inline_data base64 + HTTP 429 classification).
  const missingGemini = createGeminiVisionProvider({ apiKey: "" });
  assert.equal(missingGemini.isAvailable(), false);

  let capturedGeminiBody: unknown = null;
  let capturedGeminiUrl = "";
  let capturedGeminiHeaders: Record<string, string> = {};
  const okGemini = createGeminiVisionProvider({
    apiKey: "test-gemini-key",
    fetchImpl: (async (url: string | URL | Request, init?: RequestInit) => {
      capturedGeminiUrl = String(url);
      capturedGeminiHeaders = (init?.headers ?? {}) as Record<string, string>;
      capturedGeminiBody = JSON.parse(String(init?.body ?? "{}"));
      return new Response(
        JSON.stringify({
          modelVersion: "gemini-3.5-flash-lite",
          candidates: [{ content: { parts: [{ text: verdictJson() }] } }],
          usageMetadata: { promptTokenCount: 1000, candidatesTokenCount: 120 },
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }) as typeof fetch,
  });
  const gRes = await okGemini.reviewImage({ image: { buffer: Buffer.from("img-g"), mimeType: "image/jpeg" }, prompt: "verify", maxTokens: 200, maxCostUsd: 0.02 });
  assert.ok(!capturedGeminiUrl.includes("key="), "Gemini vision must never pass API key in URL query string");
  assert.equal(capturedGeminiHeaders["x-goog-api-key"], "test-gemini-key");
  assert.equal(gRes.model, "gemini-3.5-flash-lite");
  assert.equal(gRes.costUsd, 0.0006);
  const gReq = capturedGeminiBody as { contents: Array<{ parts: Array<{ inline_data?: { mime_type: string; data: string } }> }> };
  assert.equal(gReq.contents[0].parts[0].inline_data?.mime_type, "image/jpeg");
  assert.equal(gReq.contents[0].parts[0].inline_data?.data, Buffer.from("img-g").toString("base64"));

  const rateLimitedGemini = createGeminiVisionProvider({
    apiKey: "test-gemini-key",
    fetchImpl: (async () =>
      new Response(JSON.stringify({ error: { message: "Quota exceeded" } }), { status: 429 })) as typeof fetch,
  });
  await assert.rejects(
    rateLimitedGemini.reviewImage({ image: { buffer: Buffer.from("img-g"), mimeType: "image/jpeg" }, prompt: "verify", maxTokens: 200, maxCostUsd: 0.02 }),
    (err: unknown) => err instanceof VisionProviderError && err.kind === "rate_limited" && err.billingUncertain === false,
  );
});
