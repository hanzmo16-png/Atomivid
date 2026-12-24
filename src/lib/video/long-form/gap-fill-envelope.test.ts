import test from "node:test";
import assert from "node:assert/strict";
import { jobSupplyDemands, JobEnvelopeExhaustedError, longFormGapFillEnvelopeUsd } from "@/lib/supply/job";
import { memoryLedgerStore, type LedgerStore, type PaidOperation } from "@/lib/production-intelligence/ledger";
import { emptyAiVideoLedgerState, getAiVideoCostConfig } from "./ai-video-cost-guard";
import { DocumentAssetRegistry } from "./asset-identity";
import { memoryShotAssetStore } from "./durable-shot-assets";
import { GapFillBudget, memoryGapFillStore } from "./gap-fill";
import { memoryBudgetStore, ProductionBudget } from "./production-budget";
import type { AllocatedShot } from "./production-plan";
import { ChosenImageProviderError, createImageStyleContext, executeShot } from "./shot-executor";
import { GenerativeProviderError, type FootageProvider, type ImageProvider } from "@/lib/providers/types";

const REQ_ID = "2039d475-ab8a-496d-9d4d-51d48f1dc044";
const V2_STYLE = "e695e161-21a0-4c9c-9180-1a0e5d064dd1";

// Minimal valid 1x1-scaled PNG header fixture is rejected by pixel checks; use real 1024x576 PNG via zlib?
// Better: mock validateVisualAssetBuffer isn't needed — generate a tiny valid 512x288 PNG with solid varied gradient.
import { deflateSync } from "node:zlib";
function crc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c ^= buf[i];
    for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
  }
  return (c ^ 0xffffffff) >>> 0;
}
function pngChunk(type: string, data: Buffer): Buffer {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const t = Buffer.from(type, "ascii");
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([t, data])), 0);
  return Buffer.concat([len, t, data, crc]);
}
function makeTestPng(seed: number, w = 640, h = 360): Buffer {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // RGB
  const rowLen = 1 + w * 3;
  const raw = Buffer.alloc(rowLen * h);
  for (let y = 0; y < h; y++) {
    const off = y * rowLen;
    raw[off] = 0;
    for (let x = 0; x < w; x++) {
      const p = off + 1 + x * 3;
      raw[p] = (x + seed * 7) % 256;
      raw[p + 1] = (y + seed * 13) % 256;
      raw[p + 2] = (x + y + seed * 19) % 256;
    }
  }
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    pngChunk("IHDR", ihdr),
    pngChunk("IDAT", deflateSync(raw)),
    pngChunk("IEND", Buffer.alloc(0)),
  ]);
}

function makeShot(index: number): AllocatedShot {
  return {
    id: `shot-${index}`,
    beatId: `beat-${Math.ceil(index / 10)}`,
    startSec: (index - 1) * 5,
    endSec: index * 5,
    durationSec: 5,
    type: "ken_burns_image",
    plannedType: "ken_burns_image",
    source: "stock",
    assetId: `asset-${index}`,
    visualIntent: `deep space nebula scene ${index}`,
    motion: "ken_burns",
    captionText: `Escena cósmica número ${index}.`,
    license: "resolved-at-execution",
    attribution: "",
    dedupKey: `dedup-${index}`,
    status: "planned",
    validationStatus: "pending",
    anchoredVisual: {
      description: `deep space nebula scene ${index}`,
      motion: false,
      beatClass: "PLACE",
    },
  };
}

const emptyFootage: FootageProvider = {
  name: "pexels-video-first",
  async fetchFootage() {
    throw new Error("unexpected fetchFootage");
  },
  async searchImageCandidates() {
    return [];
  },
  async downloadFootage() {
    throw new Error("unexpected downloadFootage");
  },
};

function wrapLedgerWithEnvelope(inner: LedgerStore, maxUsd: number): LedgerStore & { consumedUsd: () => number; refusedCount: () => number } {
  let consumed = 0;
  let refused = 0;
  return {
    get: (k) => inner.get(k),
    insert: (op) => inner.insert(op),
    update: (k, e, p) => inner.update(k, e, p),
    listByProjects: inner.listByProjects ? (ids) => inner.listByProjects!(ids) : undefined,
    async submit(op: PaidOperation, at: string) {
      if (consumed + op.reservedUsd > maxUsd + 1e-9) {
        refused += 1;
        throw new JobEnvelopeExhaustedError(op.provider);
      }
      const ok = await inner.update(op.idempotencyKey, "RESERVED", { status: "SUBMITTED", updatedAt: at });
      if (ok) consumed += op.reservedUsd;
      return ok;
    },
    consumedUsd: () => Math.round(consumed * 10000) / 10000,
    refusedCount: () => refused,
  };
}

function makeRecraftFixture(failUncertainAt: Set<number>, pngCache: Map<number, Buffer>) {
  let calls = 0;
  const submittedShots: number[] = [];
  const provider: ImageProvider = {
    name: "recraft",
    capabilities: { id: "recraft", models: ["recraft/v4"], formats: ["image/png"], aspectRatios: ["16:9"], timeoutMs: 1000, maxRetries: 0 },
    isAvailable: () => true,
    async generateImage(req) {
      calls += 1;
      const m = /scene (\d+)/.exec(req.prompt);
      const idx = m ? Number(m[1]) : calls;
      submittedShots.push(idx);
      if (failUncertainAt.has(idx)) {
        throw new GenerativeProviderError("simulated timeout without jobId", "recraft", "upstream_error");
      }
      let buf = pngCache.get(idx);
      if (!buf) {
        buf = makeTestPng(idx);
        pngCache.set(idx, buf);
      }
      return {
        buffer: buf,
        mimeType: "image/png",
        extension: "png",
        model: "recraft/v4",
        costUsd: 0.035,
        styleId: V2_STYLE,
        width: 1280,
        height: 720,
      };
    },
  };
  return { provider, calls: () => calls, submittedShots };
}

const passingImageStats = async () => ({ stdev: [40, 42, 38] });

test("longFormGapFillEnvelopeUsd sizes only remaining gap-fill shots and jobSupplyDemands respects it without altering default plans", () => {
  const raw = `${REQ_ID}:204:26:0.185:${V2_STYLE}`;
  assert.equal(longFormGapFillEnvelopeUsd(raw, REQ_ID), 8.16);
  assert.equal(longFormGapFillEnvelopeUsd(raw, REQ_ID, { completedGapFillCount: 50 }), 6.16);
  assert.equal(longFormGapFillEnvelopeUsd(raw, REQ_ID, { completedGapFillCount: 100 }), 4.16);
  assert.equal(longFormGapFillEnvelopeUsd(raw, REQ_ID, { completedGapFillCount: 204 }), 0);
  assert.equal(longFormGapFillEnvelopeUsd(raw, "00000000-0000-0000-0000-000000000000"), 0);

  const row = {
    mode: "long_form",
    script_json: { beats: [{ narration: "hola mundo" }] },
    recorded_audio_path: null,
    long_form_production_plan: {
      providers: { image: "recraft", aiVideo: "runway", voice: "elevenlabs" },
      allocation: { maxAiImageGenerations: 50, maxAiVideoClips: 0, maxGenerativeUsd: 2 },
      aiImageCount: 50,
      aiVideoClipCount: 0,
      estimatedProviderCostUsd: 7.34,
      estimatedVoiceCostUsd: 5.34,
    },
  } as never;

  const base = jobSupplyDemands(row, "elevenlabs", { musicProvider: "curated-library" } as never);
  assert.equal(base.find((d) => d.provider === "recraft")?.usd, 2);

  const withGap = jobSupplyDemands(row, "elevenlabs", { musicProvider: "curated-library" } as never, { gapFillUsd: 4.16 });
  assert.equal(withGap.find((d) => d.provider === "recraft")?.usd, 4.16);
});

test("reproduces exact #51 bug with $2.00 envelope: throws JobEnvelopeExhaustedError cleanly (never 'resultado no confirmado') and releases #51 slot", async () => {
  const inner = memoryLedgerStore();
  const ledger = wrapLedgerWithEnvelope(inner, 2.0); // 50 × $0.04
  const { store } = memoryShotAssetStore();
  const budget = await ProductionBudget.open(memoryBudgetStore(), { maxAiImageGenerations: 50, maxAiVideoClips: 0, maxGenerativeUsd: 2 });
  const gapFill = await GapFillBudget.open(memoryGapFillStore(), {
    requestId: REQ_ID,
    maxExtraImages: 204,
    maxTotalUsd: 26,
    externalFixedUsd: 0.185,
    styleId: V2_STYLE,
  });
  const pngCache = new Map<number, Buffer>();
  const rec = makeRecraftFixture(new Set(), pngCache);
  const styleCtx = createImageStyleContext({
    styleId: V2_STYLE,
    referenceImageUrls: [],
    match: "flexible",
    styleNote: null,
    onStyleId: async () => {},
    onMissingStyleId: "same_references",
  });

  for (let i = 1; i <= 50; i++) {
    const res = await executeShot(
      makeShot(i),
      {
        topic: "Universo",
        footageProvider: emptyFootage,
        imageProvider: rec.provider,
        store,
        budget,
        units: { imageUsd: 0.04, veoClipUsd: 0, veoBilledSeconds: 0 },
        aiVideoCostConfig: getAiVideoCostConfig(),
        totalDurationSec: 1800,
        requireReal: false,
        visualPipeline: "anchored_v1",
        registry: new DocumentAssetRegistry(),
        ledger,
        metadata: { requestId: REQ_ID },
        imageStyle: styleCtx,
        gapFill,
        conservativeImageUsd: 0.04,
        imageStats: passingImageStats,
        identify: async (b) => ({ sha256: b.subarray(0, 32).toString("hex"), dhashUnavailable: "fixture" }),
      },
      emptyAiVideoLedgerState(),
    );
    assert.equal(res.executedType, "generated_placeholder");
  }
  assert.equal(rec.calls(), 50);
  assert.equal(gapFill.snapshot().reservedShotIds.length, 50);

  // Operation #51 MUST fail with JobEnvelopeExhaustedError (NOT ChosenImageProviderError 'resultado no confirmado'),
  // make ZERO provider HTTP calls, and release slot #51 from gapFill!
  await assert.rejects(
    executeShot(
      makeShot(51),
      {
        topic: "Universo",
        footageProvider: emptyFootage,
        imageProvider: rec.provider,
        store,
        budget,
        units: { imageUsd: 0.04, veoClipUsd: 0, veoBilledSeconds: 0 },
        aiVideoCostConfig: getAiVideoCostConfig(),
        totalDurationSec: 1800,
        requireReal: false,
        visualPipeline: "anchored_v1",
        registry: new DocumentAssetRegistry(),
        ledger,
        metadata: { requestId: REQ_ID },
        imageStyle: styleCtx,
        gapFill,
        conservativeImageUsd: 0.04,
        imageStats: passingImageStats,
        identify: async (b) => ({ sha256: b.subarray(0, 32).toString("hex"), dhashUnavailable: "fixture" }),
      },
      emptyAiVideoLedgerState(),
    ),
    (err: unknown) => err instanceof JobEnvelopeExhaustedError && err.diagnosticId === "SUPPLY-ENVELOPE-USED",
  );
  assert.equal(rec.calls(), 50, "operation #51 must NEVER reach provider");
  assert.equal(ledger.refusedCount(), 1);
  assert.equal(gapFill.snapshot().reservedShotIds.length, 50, "unstarted #51 gapFill slot must be released");
});

test("110 consecutive operations pass #51 and #102 cleanly, isolate uncertain failures without resending, and resume at USD 0", async () => {
  const inner = memoryLedgerStore();
  const envelopeUsd = longFormGapFillEnvelopeUsd(`${REQ_ID}:110:26:0.185:${V2_STYLE}`, REQ_ID);
  assert.equal(envelopeUsd, 4.4); // 110 × $0.04
  const ledger = wrapLedgerWithEnvelope(inner, envelopeUsd);
  const { store } = memoryShotAssetStore();
  const budget = await ProductionBudget.open(memoryBudgetStore(), { maxAiImageGenerations: 50, maxAiVideoClips: 0, maxGenerativeUsd: 2 });
  const gapFill = await GapFillBudget.open(memoryGapFillStore(), {
    requestId: REQ_ID,
    maxExtraImages: 110,
    maxTotalUsd: 26,
    externalFixedUsd: 0.185,
    styleId: V2_STYLE,
  });
  const pngCache = new Map<number, Buffer>();
  const uncertainSet = new Set([51, 102]);
  const rec = makeRecraftFixture(uncertainSet, pngCache);
  const styleCtx = createImageStyleContext({
    styleId: V2_STYLE,
    referenceImageUrls: [],
    match: "flexible",
    styleNote: null,
    onStyleId: async () => {},
    onMissingStyleId: "same_references",
  });

  const runPass = async (allowFallbackOnUncertain: boolean) => {
    const out: string[] = [];
    for (let i = 1; i <= 110; i++) {
      const res = await executeShot(
        makeShot(i),
        {
          topic: "Universo",
          footageProvider: emptyFootage,
          imageProvider: rec.provider,
          store,
          budget,
          units: { imageUsd: 0.04, veoClipUsd: 0, veoBilledSeconds: 0 },
          aiVideoCostConfig: getAiVideoCostConfig(),
          totalDurationSec: 1800,
          requireReal: false,
          visualPipeline: "anchored_v1",
          registry: new DocumentAssetRegistry(),
          ledger,
          metadata: { requestId: REQ_ID },
          imageStyle: styleCtx,
          gapFill,
          conservativeImageUsd: 0.04,
        imageStats: passingImageStats,
          allowFallbackOnUncertain,
          identify: async (b) => ({ sha256: b.subarray(0, 32).toString("hex"), dhashUnavailable: "fixture" }),
        },
        emptyAiVideoLedgerState(),
      );
      out.push(res.executedType);
    }
    return out;
  };

  // Pass 1: completes 108 shots past #51 and #102, isolates #51 and #102 as text fallback!
  const pass1 = await runPass(true);
  assert.equal(pass1.filter((t) => t === "generated_placeholder").length, 108);
  assert.equal(pass1[50], "text"); // shot-51 isolated
  assert.equal(pass1[101], "text"); // shot-102 isolated
  assert.equal(rec.calls(), 110, "each shot attempted at most once");
  assert.equal(ledger.refusedCount(), 0, "envelope must cover all 110 operations");

  const ops = [...inner.ops.values()];
  assert.equal(ops.filter((o) => o.status === "COMMITTED").length, 108);
  assert.equal(ops.filter((o) => o.status === "RECONCILIATION_REQUIRED").length, 2);

  // Pass 2 (resume): ZERO new provider calls; 108 reused at USD 0; #51 and #102 still isolated & never resent!
  const pass2 = await runPass(true);
  assert.equal(pass2.filter((t) => t === "generated_placeholder").length, 108);
  assert.equal(rec.calls(), 110, "resume must NEVER resend #51, #102, or any completed shot");

  // Default strict mode (allowFallbackOnUncertain: false) still fails closed on uncertain shot #51.
  await assert.rejects(
    executeShot(
      makeShot(51),
      {
        topic: "Universo",
        footageProvider: emptyFootage,
        imageProvider: rec.provider,
        store,
        budget,
        units: { imageUsd: 0.04, veoClipUsd: 0, veoBilledSeconds: 0 },
        aiVideoCostConfig: getAiVideoCostConfig(),
        totalDurationSec: 1800,
        requireReal: false,
        visualPipeline: "anchored_v1",
        registry: new DocumentAssetRegistry(),
        ledger,
        metadata: { requestId: REQ_ID },
        imageStyle: styleCtx,
        gapFill,
        conservativeImageUsd: 0.04,
        imageStats: passingImageStats,
        allowFallbackOnUncertain: false,
        identify: async (b) => ({ sha256: b.subarray(0, 32).toString("hex"), dhashUnavailable: "fixture" }),
      },
      emptyAiVideoLedgerState(),
    ),
    (err: unknown) => err instanceof ChosenImageProviderError && err.paidUncertain === true,
  );
  assert.equal(rec.calls(), 110, "strict mode must still NEVER resend #51");
});
