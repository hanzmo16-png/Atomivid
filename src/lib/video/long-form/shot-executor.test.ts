function testPng() { const b = Buffer.alloc(224); Buffer.from([137,80,78,71,13,10,26,10,0,0,0,0,73,72,68,82]).copy(b); b.writeUInt32BE(1024,16); b.writeUInt32BE(1024,20); return b; }
import { test } from "node:test";
import assert from "node:assert/strict";
import { executeShot, type ShotExecutionDeps } from "./shot-executor";
import { memoryShotAssetStore } from "./durable-shot-assets";
import { ProductionBudget, memoryBudgetStore } from "./production-budget";
import { emptyAiVideoLedgerState, getAiVideoCostConfig } from "./ai-video-cost-guard";
import { wrapDurableVideoProvider } from "./ai-video-durable-provider";
import type { AllocatedShot } from "./production-plan";
import type { ShotType } from "./types";
import {
  GenerativeProviderError,
  type FootageProvider,
  type GenerativeAsset,
  type ImageGenerationRequest,
  type ImageProvider,
  type VideoProvider,
} from "@/lib/providers/types";

const UNITS = { imageUsd: 0.05, veoClipUsd: 0.96, veoBilledSeconds: 8 };

function shot(type: ShotType, overrides: Partial<AllocatedShot> = {}): AllocatedShot {
  return {
    id: "beat-1-shot-2",
    beatId: "beat-1",
    startSec: 0,
    endSec: 4,
    durationSec: 4,
    type,
    plannedType: type,
    source: "stock",
    assetId: "a",
    visualIntent: "cargo ship crossing canal locks",
    motion: "static",
    captionText: "El canal cambió el comercio. Miles de barcos cruzan cada año.",
    license: "resolved-at-execution",
    attribution: "",
    dedupKey: "k",
    status: "planned",
    validationStatus: "pending",
    ...overrides,
  };
}

function fakeFootage(opts: { fail?: (query: string) => boolean } = {}) {
  const calls: { query: string; orientation?: string; kind: string }[] = [];
  const provider: FootageProvider = {
    name: "pexels-video-first",
    async fetchFootage(query, _min, orientation) {
      calls.push({ query, orientation, kind: "video" });
      if (opts.fail?.(query)) throw new Error("Pexels 429");
      return { url: `https://stock/${encodeURIComponent(query)}.mp4`, mediaType: "video", mimeType: "video/mp4", extension: "mp4" };
    },
    async searchImageCandidates(query, orientation) {
      calls.push({ query, orientation, kind: "image" });
      if (opts.fail?.(query)) throw new Error("Pexels 429");
      return [{ url: `https://stock/${encodeURIComponent(query)}.jpg`, sourceId: "p1", mediaType: "image", mimeType: "image/jpeg", extension: "jpg" }];
    },
    async downloadFootage() {
      return Buffer.from("bytes");
    },
  };
  return { provider, calls };
}

function fakeImages(behavior: (req: ImageGenerationRequest, n: number) => Promise<GenerativeAsset>) {
  let calls = 0;
  const provider: ImageProvider = {
    name: "openai",
    capabilities: { id: "openai", models: ["gpt-image"], formats: ["image/png"], aspectRatios: ["16:9"], timeoutMs: 1000, maxRetries: 0 },
    isAvailable: () => true,
    async generateImage(req) {
      calls += 1;
      return behavior(req, calls);
    },
  };
  return { provider, calls: () => calls };
}

const pngAsset = (): GenerativeAsset => ({ buffer: testPng(), mimeType: "image/png", extension: "png", model: "gpt-image", costUsd: 0.05 });

async function deps(overrides: Partial<ShotExecutionDeps> = {}, allocation = { maxAiImageGenerations: 5, maxAiVideoClips: 2, maxGenerativeUsd: 5 }) {
  const mem = memoryShotAssetStore();
  const budgetStore = memoryBudgetStore();
  const budget = await ProductionBudget.open(budgetStore, allocation);
  const base: ShotExecutionDeps = {
    topic: "El Canal de Panamá",
    footageProvider: fakeFootage().provider,
    imageProvider: fakeImages(async () => pngAsset()).provider,
    store: mem.store,
    budget,
    units: UNITS,
    aiVideoCostConfig: { ...getAiVideoCostConfig("premium"), aiVideoCostPerSecondUsd: 0.12 },
    totalDurationSec: 180,
    requireReal: false,
    ...overrides,
  };
  return { deps: base, mem, budgetStore };
}

test("stock: busca en 16:9 (landscape) con la intención REAL del shot; el reintento reutiliza sin volver a buscar", async () => {
  const footage = fakeFootage();
  const { deps: d } = await deps({ footageProvider: footage.provider });
  const first = await executeShot(shot("stock_video"), d, emptyAiVideoLedgerState());
  assert.equal(first.asset.kind, "media");
  assert.equal(footage.calls[0].orientation, "landscape");
  assert.equal(footage.calls[0].query, "cargo ship crossing canal locks");
  const again = await executeShot(shot("stock_video"), d, emptyAiVideoLedgerState());
  assert.equal(again.reused, true);
  assert.equal(footage.calls.length, 1);
});

test("stock caído para la consulta del shot → consulta alternativa (tema); si todo falla → tarjeta de texto REAL con desvío", async () => {
  const partial = fakeFootage({ fail: (q) => q !== "El Canal de Panamá" });
  const { deps: d1 } = await deps({ footageProvider: partial.provider });
  const r1 = await executeShot(shot("ken_burns_image"), d1, emptyAiVideoLedgerState());
  assert.equal(r1.asset.kind, "media");
  assert.equal(r1.deviation, undefined);

  const down = fakeFootage({ fail: () => true });
  const { deps: d2 } = await deps({ footageProvider: down.provider });
  const r2 = await executeShot(shot("stock_video"), d2, emptyAiVideoLedgerState());
  assert.equal(r2.asset.kind, "graphic");
  assert.equal(r2.executedType, "text");
  assert.ok(r2.deviation);
  if (r2.asset.kind === "graphic") {
    assert.equal(r2.asset.graphic.kind, "text");
    assert.equal((r2.asset.graphic as { isFixture: boolean }).isFixture, false);
    const card = r2.asset.graphic as { title: string; body: string };
    assert.doesNotMatch(`${card.title} ${card.body}`, /fixture|ejemplo/i);
  }
});

test("imagen IA: se genera UNA vez; el reintento (mismo store) reutiliza — 0 llamadas nuevas, costo 0", async () => {
  const images = fakeImages(async () => pngAsset());
  const { deps: d, budgetStore } = await deps({ imageProvider: images.provider });
  const first = await executeShot(shot("generated_placeholder"), d, emptyAiVideoLedgerState());
  assert.equal(first.costUsd, 0.05);
  const retry = await executeShot(shot("generated_placeholder"), d, emptyAiVideoLedgerState());
  assert.equal(retry.reused, true);
  assert.equal(retry.costUsd, 0);
  assert.equal(images.calls(), 1);
  assert.equal(budgetStore.current()?.used.aiImageGenerations, 1);
});

test("imagen IA con resultado incierto (timeout): nunca se regenera en el reintento — cae a archivo real con desvío", async () => {
  const images = fakeImages(async () => {
    throw new GenerativeProviderError("timeout", "openai", "timeout");
  });
  const { deps: d } = await deps({ imageProvider: images.provider });
  const first = await executeShot(shot("generated_placeholder"), d, emptyAiVideoLedgerState());
  assert.equal(first.executedType, "ken_burns_image");
  assert.match(first.deviation?.reason ?? "", /imagen IA falló/);
  const retry = await executeShot(shot("generated_placeholder"), d, emptyAiVideoLedgerState());
  assert.match(retry.deviation?.reason ?? "", /costo incierto/);
  assert.equal(images.calls(), 1, "un STARTED incierto nunca se vuelve a pagar");
});

test("imagen IA rechazada por moderación (costo 0 conocido): libera la reserva y cae a archivo real", async () => {
  const images = fakeImages(async () => {
    throw new GenerativeProviderError("moderación", "openai", "moderation_rejected");
  });
  const { deps: d, budgetStore } = await deps({ imageProvider: images.provider });
  const result = await executeShot(shot("generated_placeholder"), d, emptyAiVideoLedgerState());
  assert.equal(result.executedType, "ken_burns_image");
  assert.equal(budgetStore.current()?.used.aiImageGenerations, 0);
});

test("presupuesto de imágenes agotado: el proveedor NUNCA se llama; fallback a archivo real (nunca a algo más caro)", async () => {
  const images = fakeImages(async () => pngAsset());
  const { deps: d } = await deps({ imageProvider: images.provider }, { maxAiImageGenerations: 0, maxAiVideoClips: 0, maxGenerativeUsd: 0 });
  const result = await executeShot(shot("generated_placeholder"), d, emptyAiVideoLedgerState());
  assert.equal(images.calls(), 0);
  assert.equal(result.executedType, "ken_burns_image");
  assert.match(result.deviation?.reason ?? "", /presupuesto/);
});

function makeStorage() {
  const files = new Map<string, Buffer>();
  return {
    storage: {
      from() {
        return {
          async download(path: string) {
            const buf = files.get(path);
            return buf
              ? { data: { text: async () => buf.toString("utf8"), arrayBuffer: async () => buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) }, error: null }
              : { data: null, error: { message: "nf" } };
          },
          async upload(path: string, body: Buffer) {
            files.set(path, Buffer.from(body));
            return { error: null };
          },
        };
      },
    },
  };
}

test("video IA (Veo image-to-video): referencia IA + 1 envío; el reintento reutiliza el clip — 0 envíos nuevos", async () => {
  const previous = process.env.LONG_FORM_AI_VIDEO_ENABLED;
  process.env.LONG_FORM_AI_VIDEO_ENABLED = "true";
  try {
    let submits = 0;
    const veo: VideoProvider = {
      name: "veo",
      capabilities: { id: "veo", models: ["veo"], formats: ["video/mp4"], aspectRatios: ["16:9"], timeoutMs: 1, maxRetries: 0 },
      isAvailable: () => true,
      async generateVideo(req) {
        assert.ok(req.referenceImageUrl, "Veo recibe la imagen de referencia");
        submits += 1;
        await req.onProviderJobAccepted?.(`op-${submits}`);
        const buffer = Buffer.alloc(64);
        buffer.write("ftyp", 4, "ascii");
        return { buffer, mimeType: "video/mp4", extension: "mp4", durationSeconds: 8, model: "veo", costUsd: 0.96, providerJobId: `op-${submits}` };
      },
    };
    const images = fakeImages(async () => pngAsset());
    const { deps: d, budgetStore } = await deps({ imageProvider: images.provider });
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const supabase = makeStorage() as any;
    d.videoProvider = wrapDurableVideoProvider(veo, { supabase, scopeId: "req-1", beforeSubmit: () => d.budget.reserveAiVideoSubmit(UNITS.veoClipUsd) });
    const motionShot = shot("ai_video", { visualIntent: "workers digging during canal construction", motionRequired: true, durationSec: 5, endSec: 5 });
    const first = await executeShot(motionShot, d, emptyAiVideoLedgerState());
    assert.equal(first.executedType, "ai_video");
    assert.equal(first.aiVideoLedger.usedClips, 1);
    const retry = await executeShot(motionShot, d, emptyAiVideoLedgerState());
    assert.equal(retry.reused, true);
    assert.equal(submits, 1);
    assert.equal(images.calls(), 1, "la referencia tampoco se regenera");
    assert.equal(budgetStore.current()?.used.aiVideoSubmits, 1);
  } finally {
    if (previous === undefined) delete process.env.LONG_FORM_AI_VIDEO_ENABLED;
    else process.env.LONG_FORM_AI_VIDEO_ENABLED = previous;
  }
});

test("video IA no disponible (sin proveedor): usa la imagen IA de referencia con movimiento, nunca un fixture", async () => {
  const { deps: d } = await deps();
  const result = await executeShot(shot("ai_video", { motionRequired: true }), d, emptyAiVideoLedgerState());
  assert.equal(result.executedType, "generated_placeholder");
  assert.equal(result.asset.kind, "media");
  assert.ok(result.deviation);
});

test("tarjeta de texto: tema + oración real de la narración, sin marca de fixture", async () => {
  const { deps: d } = await deps();
  const result = await executeShot(shot("text"), d, emptyAiVideoLedgerState());
  assert.equal(result.asset.kind, "graphic");
  if (result.asset.kind === "graphic" && result.asset.graphic.kind === "text") {
    assert.equal(result.asset.graphic.title, "El Canal de Panamá");
    assert.equal(result.asset.graphic.body, "Miles de barcos cruzan cada año.");
    assert.equal(result.asset.graphic.isFixture, false);
  }
});


test("supply refusal leaves no uncertain image and resumes the same ledger operation once", async () => {
  const { memoryLedgerStore } = await import("@/lib/production-intelligence/ledger");
  const { SupplyUnavailableError } = await import("@/lib/supply/policy");
  const ledger = memoryLedgerStore();
  let available = false;
  const guardedLedger = { ...ledger, async submit(op: import("@/lib/production-intelligence/ledger").PaidOperation) {
    if (!available) throw new SupplyUnavailableError("openai", "concurrency");
    return ledger.update(op.idempotencyKey, "RESERVED", { status: "SUBMITTED" });
  } };
  const images = fakeImages(async () => pngAsset());
  const { deps: d } = await deps({ ledger: guardedLedger, imageProvider: images.provider });
  const target = shot("generated_placeholder");
  await assert.rejects(executeShot(target, d, emptyAiVideoLedgerState()), SupplyUnavailableError);
  assert.equal(images.calls(), 0);
  assert.equal(await d.store.read(target.id, "ai_image"), null);
  assert.equal(d.budget.snapshot().used.aiImageGenerations, 0);
  assert.equal(d.budget.snapshot().used.spentUsd, 0);
  assert.equal([...ledger.ops.values()][0].status, "RESERVED");
  available = true;
  const resumed = await executeShot(target, d, emptyAiVideoLedgerState());
  assert.equal(resumed.costUsd, 0.05);
  assert.equal(images.calls(), 1);
  assert.equal(ledger.ops.size, 1);
  const reused = await executeShot(target, d, emptyAiVideoLedgerState());
  assert.equal(reused.reused, true);
  assert.equal(images.calls(), 1);
});

test("an error after provider entry retains the uncertain image and reservation", async () => {
  const { SupplyUnavailableError } = await import("@/lib/supply/policy");
  const images = fakeImages(async () => { throw new SupplyUnavailableError("openai", "supplier unavailable"); });
  const { deps: d } = await deps({ imageProvider: images.provider });
  const target = shot("generated_placeholder");
  await assert.rejects(executeShot(target, d, emptyAiVideoLedgerState()), SupplyUnavailableError);
  assert.equal(images.calls(), 1);
  assert.equal((await d.store.read(target.id, "ai_image"))?.status, "STARTED");
  assert.equal(d.budget.snapshot().used.aiImageGenerations, 1);
  await executeShot(target, d, emptyAiVideoLedgerState());
  assert.equal(images.calls(), 1);
});

test("Risk 1: resolveAiImage replaces legacy V1 oval with V2 styleId, preserves V1 ledger row & full-bleed cache, and reuses V2 on retry", async () => {
  const { memoryLedgerStore } = await import("@/lib/production-intelligence/ledger");
  const { GapFillBudget, memoryGapFillStore } = await import("./gap-fill");
  const { isCachedAiImageStillValid } = await import("./shot-executor");
  const V2_STYLE = "e695e161-21a0-4c9c-9180-1a0e5d064dd1";
  const REQ_ID = "2039d475-ab8a-496d-9d4d-51d48f1dc044";
  const seenStyles: Array<string | undefined> = [];
  const ledger = memoryLedgerStore();
  // Historical V1 paid row for the oval shot (must remain untouched).
  ledger.ops.set("legacy-v1-key", {
    idempotencyKey: "legacy-v1-key",
    projectId: REQ_ID,
    shotId: "ai_image:oval-shot",
    provider: "openai",
    model: "openai",
    method: "generate_image",
    attemptKind: "primary",
    reservedUsd: 0.035,
    committedUsd: 0.035,
    status: "COMMITTED",
    providerJobId: null,
    resultRef: "shot-asset:oval-shot:ai_image",
    updatedAt: new Date().toISOString(),
  });
  const images = fakeImages(async (req) => {
    seenStyles.push(req.style?.styleId);
    return { ...pngAsset(), costUsd: 0.035 };
  });
  const gapFill = await GapFillBudget.open(memoryGapFillStore(), {
    requestId: REQ_ID,
    maxExtraImages: 204,
    maxTotalUsd: 26,
    externalFixedUsd: 0.185,
    styleId: V2_STYLE,
  });
  await gapFill.setReplaceShotIds(["oval-shot"]);
  const { deps: d } = await deps({
    ledger,
    imageProvider: images.provider,
    metadata: { requestId: REQ_ID },
    gapFill: {
      reserve: (id) => gapFill.reserve(id),
      release: (id) => gapFill.release(id),
      styleId: gapFill.styleId,
      shouldReplace: (id) => gapFill.shouldReplace(id),
    },
  });
  // Seed legacy V1 COMPLETED records (no styleId) for both oval-shot and fullbleed-shot.
  for (const sid of ["oval-shot", "fullbleed-shot"]) {
    const objectPath = d.store.objectPathFor(sid, "ai_image", "png");
    await d.store.putObject(objectPath, testPng(), "image/png");
    await d.store.write({
      shotId: sid,
      kind: "ai_image",
      status: "COMPLETED",
      objectPath,
      mediaType: "image",
      provider: "openai",
      costUsd: 0.035,
      updatedAtIso: new Date().toISOString(),
    });
  }
  assert.equal(isCachedAiImageStillValid(await d.store.read("oval-shot", "ai_image") ?? {}, "oval-shot", d.gapFill), false);
  assert.equal(isCachedAiImageStillValid(await d.store.read("fullbleed-shot", "ai_image") ?? {}, "fullbleed-shot", d.gapFill), true);

  // Full-bleed V1 image is preserved and reused at USD 0.
  const kept = await executeShot(shot("generated_placeholder", { id: "fullbleed-shot" }), d, emptyAiVideoLedgerState());
  assert.equal(kept.reused, true);
  assert.equal(kept.costUsd, 0);
  assert.equal(images.calls(), 0);

  // Oval V1 image is replaced using V2 styleId and a distinct ledger shotId.
  const replaced = await executeShot(shot("generated_placeholder", { id: "oval-shot" }), d, emptyAiVideoLedgerState());
  assert.equal(replaced.reused, false);
  assert.equal(replaced.costUsd, 0.035);
  assert.equal(images.calls(), 1);
  assert.deepEqual(seenStyles, [V2_STYLE]);
  assert.equal((await d.store.read("oval-shot", "ai_image"))?.styleId, V2_STYLE);
  const ops = [...ledger.ops.values()];
  assert.equal(ops.length, 2, "V1 row preserved and distinct V2 row added");
  assert.ok(ops.some((o) => o.shotId === "ai_image:oval-shot" && o.status === "COMMITTED"));
  assert.ok(ops.some((o) => o.shotId === "ai_image:oval-shot:style-v2" && o.status === "COMMITTED"));
  assert.equal(d.budget.snapshot().used.aiImageGenerations, 0, "oval replacement uses scoped gapFill, not main budget");
  assert.deepEqual(gapFill.snapshot().reservedShotIds, ["oval-shot"]);

  // Subsequent retry reuses the V2 image at USD 0 with 0 extra provider calls.
  const retry = await executeShot(shot("generated_placeholder", { id: "oval-shot" }), d, emptyAiVideoLedgerState());
  assert.equal(retry.reused, true);
  assert.equal(retry.costUsd, 0);
  assert.equal(images.calls(), 1);
  assert.equal(isCachedAiImageStillValid(await d.store.read("oval-shot", "ai_image") ?? {}, "oval-shot", d.gapFill), true);
});

test("Risk 2: resolveStockAnchored rejects cached curated stock when revoked, credit changed, or SHA changed, while reusing valid curated & Pexels cache", async () => {
  const { createHash } = await import("node:crypto");
  const { VerifiedAssetRegistry, assetFingerprint, contractKey } = await import("./verified-assets");
  const { DocumentAssetRegistry } = await import("./asset-identity");
  const { isCachedStockStillValid } = await import("./shot-executor");
  const REQ_ID = "2039d475-ab8a-496d-9d4d-51d48f1dc044";
  const CURATOR = "hans@example.com";
  const HAWKING_URL = "https://commons.wikimedia.org/wiki/File:Stephen_Hawking_Zero-G.jpg";
  const GOOD_CREDIT = "NASA / Jim Campbell / Aero-News Network (CC BY 3.0)";
  const imgBuf = testPng();
  const imgSha = createHash("sha256").update(imgBuf).digest("hex");

  const makeAsset = (overrides: Record<string, unknown> = {}) => ({
    id: "commons:hawking",
    source: "commons" as const,
    sourceUrl: HAWKING_URL,
    mediaUrl: "https://upload.wikimedia.org/hawking.jpg",
    mediaType: "image" as const,
    mime: "image/png",
    width: 3990,
    height: 2660,
    rights: { kind: "CC_BY" as const },
    licenseEvidence: { code: "cc-by-3.0", shortName: "CC BY 3.0" },
    creator: "NASA",
    creditText: GOOD_CREDIT,
    contentSha256: imgSha,
    ...overrides,
  });

  const makeRegistry = (asset: ReturnType<typeof makeAsset>, status: "ACTIVE" | "REVOKED" = "ACTIVE") => {
    const contract = { kind: "IDENTITY" as const, name: "Stephen Hawking" };
    return VerifiedAssetRegistry.rehydrate(
      {
        version: 1,
        requestId: REQ_ID,
        assets: [asset],
        proposals: [{ id: "p-47", assetId: asset.id, contract, origin: "commons", proposedAt: "2026-12-23T00:00:00Z" }],
        decisions: [{
          id: "d-1",
          proposalId: "p-47",
          assetId: asset.id,
          assetFingerprint: assetFingerprint(asset),
          contractKey: contractKey(contract),
          contract,
          requestId: REQ_ID,
          verdict: "APPROVED",
          status,
          curatorEmail: CURATOR,
          decidedBy: CURATOR,
          decidedAt: "2026-12-23T01:00:00Z",
          version: 1,
          approved: { creditText: asset.creditText },
        }],
      },
      { requestId: REQ_ID, isAuthorizedCurator: (e) => e === CURATOR },
    );
  };

  const identityVisual = {
    description: "Stephen Hawking floating in zero gravity",
    beatClass: "IDENTITY" as const,
    identity: { name: "Stephen Hawking", kind: "person" as const },
    motion: false,
  };

  // Non-curated Pexels illustrative stock stays valid and reusable without verifiedAssets.
  assert.equal(isCachedStockStillValid({ provenance: { kind: "stock_illustrative", provider: "pexels" } }, { description: "stars", motion: false }, undefined), true);

  const staleRecord = {
    provenance: { kind: "archival_documentary" as const, provider: "commons", pageUrl: HAWKING_URL, credit: "/" },
    identity: { provider: "commons", sha256: imgSha },
  };
  const validReg = makeRegistry(makeAsset());
  const revokedReg = makeRegistry(makeAsset(), "REVOKED");
  const changedShaReg = makeRegistry(makeAsset({ contentSha256: "a".repeat(64) }));

  assert.equal(isCachedStockStillValid(staleRecord, identityVisual, validReg), false, "broken '/' credit invalidated");
  assert.equal(isCachedStockStillValid({ provenance: { kind: "archival_documentary", provider: "commons", pageUrl: HAWKING_URL, credit: GOOD_CREDIT }, identity: { provider: "commons", sha256: imgSha } }, identityVisual, revokedReg), false, "revoked decision invalidated");
  assert.equal(isCachedStockStillValid({ provenance: { kind: "archival_documentary", provider: "commons", pageUrl: HAWKING_URL, credit: GOOD_CREDIT }, identity: { provider: "commons", sha256: imgSha } }, identityVisual, changedShaReg), false, "SHA mismatch invalidated");
  assert.equal(isCachedStockStillValid({ provenance: { kind: "archival_documentary", provider: "commons", pageUrl: HAWKING_URL, credit: GOOD_CREDIT }, identity: { provider: "commons", sha256: imgSha } }, identityVisual, validReg), true, "exact match stays valid");
  assert.equal(isCachedStockStillValid({ provenance: { kind: "archival_documentary", provider: "commons", pageUrl: HAWKING_URL, credit: GOOD_CREDIT }, identity: { provider: "commons", sha256: imgSha.toUpperCase() } }, identityVisual, validReg), true, "SHA comparison is case-insensitive");

  // Full resolveStockAnchored path: stale cached record with credit "/" is NOT reused;
  // when verifiedAssets has no active approval, it falls back to explicit gap/text card.
  const identify = async (buf: Buffer) => ({ sha256: createHash("sha256").update(buf).digest("hex") });
  const curatedFootage: FootageProvider = {
    name: "pexels-video-first",
    async fetchFootage() { throw new Error("no video footage"); },
    async searchImageCandidates() { return []; },
    async downloadFootage() { return imgBuf; },
  };
  const { deps: d } = await deps({
    visualPipeline: "anchored_v1",
    registry: new DocumentAssetRegistry(),
    verifiedAssets: revokedReg,
    identify,
    footageProvider: curatedFootage,
  });
  const objectPath = d.store.objectPathFor("hawking-shot", "stock", "png");
  await d.store.putObject(objectPath, imgBuf, "image/png");
  await d.store.write({
    shotId: "hawking-shot",
    kind: "stock",
    status: "COMPLETED",
    objectPath,
    mediaType: "image",
    provider: "commons",
    costUsd: 0,
    identity: { provider: "commons", sha256: imgSha },
    provenance: { kind: "archival_documentary", provider: "commons", pageUrl: HAWKING_URL, credit: "/" },
    selection: { entityLink: { name: "Stephen Hawking", verifiedBy: "curated" } } as never,
    updatedAtIso: new Date().toISOString(),
  });
  const res = await executeShot(shot("ken_burns_image", { id: "hawking-shot", anchoredVisual: identityVisual }), d, emptyAiVideoLedgerState());
  assert.equal(res.reused, false, "revoked/stale curated cache must never be reused");
  assert.equal(res.executedType, "text", "with no active approval, falls back cleanly to explicit gap card");

  // Same shot with valid re-approved Hawking record (clean credit) replaces the stale cache cleanly.
  const { deps: d2 } = await deps({
    visualPipeline: "anchored_v1",
    registry: new DocumentAssetRegistry(),
    verifiedAssets: validReg,
    identify,
    footageProvider: curatedFootage,
    store: d.store,
  });
  const refreshed = await executeShot(shot("ken_burns_image", { id: "hawking-shot", anchoredVisual: identityVisual }), d2, emptyAiVideoLedgerState());
  assert.equal(refreshed.reused, false);
  assert.equal(refreshed.executedType, "ken_burns_image");
  assert.equal((await d.store.read("hawking-shot", "stock"))?.provenance?.credit, GOOD_CREDIT);
});

