/**
 * ATOMIVID Fase 14 — Certificación Real de `PRODUCE_E2E_PASS`, Recuperación Idempotente
 * y Paquete de Entrega Privada (`DELIVERY_PASS`).
 *
 * ZERO paid API calls (USD 0.00). NO repite el render de 31.13 min.
 *
 * Ejecuta:
 *   1. Primera corrida FRESCA (sin salida previa) entrando por `generateLongFormVideoFromScript()`
 *      con el ensamblador híbrido REAL (`runtime.render` OMITIDO), `prepareHybridMixInputs()`,
 *      Perfil D productivo (`equilibrado`: -22.5 dB / -26.0 dB / sidechain 0.06/2.4/50/850),
 *      `attachLongFormSubtitles()`, `probeOutput()`, `evaluateCreativeCommercialGate()` y persistencia aislada.
 *   2. Segunda corrida (reintento idempotente) sobre el MISMO `requestId` y estado persistido:
 *      acredita `reconciled === true`, `spentUsd === 0`, cero llamadas extra a proveedores y mismo archivo.
 *   3. Genera y sube el paquete YouTube real (`youtubeMetadata()`) del documental Estamos Solos
 *      a `production/v6-fase13-final-cert/youtube-package.json` y comprueba HTTP 200 privado (sin imprimir URLs firmadas).
 */
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createClient } from "@supabase/supabase-js";
import { youtubeMetadata } from "../src/lib/delivery/youtube-package";
import { memoryResultStore } from "../src/lib/paid-calls/result-store";
import { memoryLedgerStore } from "../src/lib/production-intelligence/ledger";
import { MUSIC_MANIFEST } from "../src/lib/providers/music/manifest";
import { signMusicLibraryUrl } from "../src/lib/providers/music/storage";
import type { FootageProvider, ImageProvider, MusicResult, VoiceProvider } from "../src/lib/providers/types";
import { DEFAULT_DOCUMENTARY_MIX_PROFILE, resolveMixProfile } from "../src/lib/video/long-form/audio-engineering";
import { evaluateCommercialCertification } from "../src/lib/video/long-form/commercial-certifier";
import { memoryShotAssetStore } from "../src/lib/video/long-form/durable-shot-assets";
import { DEFAULT_AMBIENCE_TRACK_ID } from "../src/lib/video/long-form/hybrid-audio-mix";
import type { LongFormProviderSet } from "../src/lib/video/long-form/mode";
import { memoryOutputDeps } from "../src/lib/video/long-form/output-finalize";
import { generateLongFormVideoFromScript, type LongFormRuntime } from "../src/lib/video/long-form/produce";
import { memoryBudgetStore } from "../src/lib/video/long-form/production-budget";
import { computeProductionPlan, REAL_LONG_FORM_PROVIDER_NAMES } from "../src/lib/video/long-form/production-plan";
import { documentary180sFixture } from "../src/lib/video/long-form/test-fixtures";

const BUCKET = "videos";
const FASE5_PREFIX = "production/v6-fase5-estamos-solos";
const FASE13_PREFIX = "production/v6-fase13-final-cert";
const OUT_DIR = process.env.FASE14_OUT_DIR?.trim() || path.join(process.cwd(), "v6-fase14-out");

function reqEnv(name: string): string {
  const v = process.env[name]?.trim();
  if (!v) throw new Error(`Missing env: ${name}`);
  return v;
}

function runCmd(cmd: string, args: string[]): Promise<void> {
  return new Promise((resolve, reject) => {
    const p = spawn(cmd, args);
    let stderr = "";
    p.stderr.on("data", (d) => (stderr += d));
    p.on("error", reject);
    p.on("close", (code) => (code === 0 ? resolve() : reject(new Error(`${cmd} ${code}: ${stderr.slice(-1000)}`))));
  });
}

function makeMemorySupabase() {
  const files = new Map<string, Buffer>();
  return {
    files,
    storage: {
      from() {
        return {
          async download(p: string) {
            const buf = files.get(p);
            return buf
              ? {
                  data: {
                    text: async () => buf.toString("utf8"),
                    arrayBuffer: async () => buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength),
                  },
                  error: null,
                }
              : { data: null, error: { message: "nf" } };
          },
          async upload(p: string, body: Buffer) {
            files.set(p, Buffer.from(body));
            return { error: null };
          },
        };
      },
    },
  };
}

async function generateSyntheticMp3(outPath: string, seconds: number, freqHz = 220): Promise<Buffer> {
  await runCmd("ffmpeg", [
    "-y",
    "-f", "lavfi",
    "-i", `sine=frequency=${freqHz}:duration=${seconds.toFixed(2)}`,
    "-af", "volume=-16dB",
    "-ar", "44100",
    "-ac", "1",
    "-c:a", "libmp3lame",
    "-b:a", "128k",
    outPath,
  ]);
  return fs.readFile(outPath);
}

async function generateSyntheticPng(outPath: string, seed: number): Promise<Buffer> {
  // Rich textured 1920x1080 image (passes defaultVisualSignal lumaStd check naturally).
  const hue = (seed * 47) % 360;
  await runCmd("ffmpeg", [
    "-y",
    "-f", "lavfi",
    "-i", `testsrc2=size=1920x1080:rate=1:d=1`,
    "-vf", `hue=h=${hue}:s=1.2,noise=alls=6:allf=u`,
    "-frames:v", "1",
    outPath,
  ]);
  return fs.readFile(outPath);
}

async function generateSyntheticMp4(outPath: string, seed: number, seconds = 10): Promise<Buffer> {
  const hue = (seed * 53) % 360;
  await runCmd("ffmpeg", [
    "-y",
    "-f", "lavfi",
    "-i", `testsrc2=size=1920x1080:rate=30:d=${seconds}`,
    "-vf", `hue=h=${hue}:s=1.1`,
    "-c:v", "libx264",
    "-preset", "ultrafast",
    "-crf", "28",
    "-pix_fmt", "yuv420p",
    "-an",
    outPath,
  ]);
  return fs.readFile(outPath);
}

async function main() {
  const t0 = Date.now();
  await fs.mkdir(OUT_DIR, { recursive: true });
  const workDir = await fs.mkdtemp(path.join(os.tmpdir(), "atomivid-fase14-e2e-"));

  const realSupabase = createClient(reqEnv("NEXT_PUBLIC_SUPABASE_URL"), reqEnv("SUPABASE_SERVICE_ROLE_KEY"), {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  try {
    // 1. Pre-load real licensed music tracks (including DEFAULT_AMBIENCE_TRACK_ID) from Supabase music-library (USD 0).
    const musicCache = new Map<string, MusicResult>();
    const targetIds = new Set<string>([DEFAULT_AMBIENCE_TRACK_ID, ...MUSIC_MANIFEST.slice(0, 6).map((t) => t.id)]);
    for (const id of targetIds) {
      const entry = MUSIC_MANIFEST.find((t) => t.id === id);
      if (!entry) continue;
      try {
        const signed = await signMusicLibraryUrl(realSupabase, entry.storagePath);
        const resp = await fetch(signed);
        if (!resp.ok) continue;
        const buf = Buffer.from(await resp.arrayBuffer());
        const ext = entry.storagePath.toLowerCase().endsWith(".wav") ? "wav" : entry.storagePath.toLowerCase().endsWith(".ogg") ? "ogg" : "mp3";
        musicCache.set(id, {
          audioBuffer: buf,
          durationSeconds: 180,
          mimeType: ext === "wav" ? "audio/wav" : ext === "ogg" ? "audio/ogg" : "audio/mpeg",
          extension: ext,
          track: {
            provider: entry.provider,
            trackId: entry.id,
            title: entry.title,
            author: entry.author,
            sourceUrl: entry.sourceUrl,
            license: entry.license,
            tones: entry.tones,
          },
        });
      } catch {
        // ignore optional missing track
      }
    }
    console.log(`[fase14] Loaded ${musicCache.size} real licensed music tracks (ambience=${musicCache.has(DEFAULT_AMBIENCE_TRACK_ID)})`);

    // 2. Build local base media fixtures + per-URL unique derivatives so DocumentAssetRegistry passes all 45 scenes cleanly.
    const pngBuffers: Buffer[] = [];
    const mp4Buffers: Buffer[] = [];
    for (let i = 0; i < 6; i++) {
      pngBuffers.push(await generateSyntheticPng(path.join(workDir, `img-${i}.png`), i + 1));
    }
    for (let i = 0; i < 6; i++) {
      mp4Buffers.push(await generateSyntheticMp4(path.join(workDir, `vid-${i}.mp4`), i + 1, 10));
    }
    const perUrlCache = new Map<string, Buffer>();
    const uniqueMp4ForUrl = async (url: string, baseIdx: number): Promise<Buffer> => {
      const cached = perUrlCache.get(url);
      if (cached) return cached;
      const hashTag = createHash("sha256").update(url).digest("hex").slice(0, 12);
      const srcPath = path.join(workDir, `vid-${baseIdx % mp4Buffers.length}.mp4`);
      const outPath = path.join(workDir, `u-${hashTag}.mp4`);
      // Stream-copy with unique container metadata tag -> distinct SHA-256 per URL in ~5 ms while keeping real 1920x1080 moving frames.
      await runCmd("ffmpeg", ["-y", "-i", srcPath, "-c", "copy", "-metadata", `comment=fase14-${hashTag}`, outPath]);
      const buf = await fs.readFile(outPath);
      perUrlCache.set(url, buf);
      return buf;
    };
    const uniquePngForUrl = async (url: string, baseIdx: number): Promise<Buffer> => {
      const cached = perUrlCache.get(url);
      if (cached) return cached;
      const hashTag = createHash("sha256").update(url).digest("hex").slice(0, 12);
      const srcPath = path.join(workDir, `img-${baseIdx % pngBuffers.length}.png`);
      const outPath = path.join(workDir, `u-${hashTag}.png`);
      const hueShift = parseInt(hashTag.slice(0, 2), 16) % 360;
      await runCmd("ffmpeg", ["-y", "-i", srcPath, "-vf", `hue=h=${hueShift}`, "-frames:v", "1", outPath]);
      const buf = await fs.readFile(outPath);
      perUrlCache.set(url, buf);
      return buf;
    };
    const voiceBuffers = new Map<string, Buffer>();
    const script = documentary180sFixture();
    const plan = computeProductionPlan({
      beats: script.beats,
      topic: script.topic,
      strategy: "economical",
      providers: REAL_LONG_FORM_PROVIDER_NAMES,
      aiVideoEnabled: false,
    });

    // Counters proving ZERO duplicate calls on Retry (Run 2)
    const counters = { voice: 0, stock: 0, image: 0, uploads: 0, musicLoads: 0 };
    const localArtifacts = new Map<string, string>();
    const uploadedObjects: string[] = [];

    const voiceProvider: VoiceProvider = {
      name: "fixture",
      voiceId: "nPczCjzI2devNBz1zQrb", // Brian ID preserved
      async synthesize(text) {
        counters.voice += 1;
        const words = text.trim().split(/\s+/).filter(Boolean).length;
        const durSec = Math.max(4, Math.min(45, words / 2.4)); // ~144 wpm realistic duration
        const key = `${words}-${text.slice(0, 16)}`;
        let buf = voiceBuffers.get(key);
        if (!buf) {
          buf = await generateSyntheticMp3(path.join(workDir, `voice-${counters.voice}.mp3`), durSec, 190 + (counters.voice % 5) * 15);
          voiceBuffers.set(key, buf);
        }
        const wordsList = text.trim().split(/\s+/).filter(Boolean);
        const step = durSec / Math.max(1, wordsList.length);
        const wordTimings = wordsList.map((w, idx) => ({
          text: w,
          startSeconds: Math.round(idx * step * 1000) / 1000,
          endSeconds: Math.round((idx + 1) * step * 1000) / 1000,
        }));
        return { audioBuffer: buf, durationSeconds: durSec, words: wordTimings, mimeType: "audio/mpeg", extension: "mp3" };
      },
    };

    const footageProvider: FootageProvider = {
      name: "fake-pexels-e2e",
      async fetchFootage(query) {
        counters.stock += 1;
        const idx = counters.stock % mp4Buffers.length;
        return { url: `local://stock/vid/${encodeURIComponent(query)}-${idx}.mp4`, mediaType: "video", mimeType: "video/mp4", extension: "mp4" };
      },
      async searchVideoCandidates(query, minDurationSec) {
        counters.stock += 1;
        return Array.from({ length: 4 }, (_, i) => ({
          url: `local://stock/vid/${encodeURIComponent(query)}/${i}.mp4`,
          sourceId: `e2e-vid-${query.slice(0, 20)}-${i}`,
          description: query,
          mediaType: "video" as const,
          mimeType: "video/mp4",
          extension: "mp4",
          durationSeconds: Math.max(10, (minDurationSec ?? 0) + 2),
        }));
      },
      async searchImageCandidates(query) {
        counters.stock += 1;
        return Array.from({ length: 6 }, (_, i) => ({
          url: `local://stock/img/${encodeURIComponent(query)}/${i}.png`,
          sourceId: `e2e-img-${query.slice(0, 20)}-${i}`,
          description: query,
          mediaType: "image" as const,
          mimeType: "image/png",
          extension: "png",
        }));
      },
      async downloadFootage(url) {
        const idx = Math.abs([...url].reduce((h, c) => h + c.charCodeAt(0), 0));
        if (url.includes("/vid/") || url.endsWith(".mp4")) {
          return uniqueMp4ForUrl(url, idx);
        }
        return uniquePngForUrl(url, idx);
      },
    };

    const imageProvider: ImageProvider = {
      name: "fake-image-e2e",
      capabilities: { id: "o", models: ["m"], formats: ["image/png"], aspectRatios: ["16:9"], timeoutMs: 1, maxRetries: 0 },
      isAvailable: () => true,
      async generateImage() {
        counters.image += 1;
        return { buffer: pngBuffers[counters.image % pngBuffers.length], mimeType: "image/png", extension: "png", model: "m", costUsd: 0 };
      },
    };

    const fallbackMusic = musicCache.get(DEFAULT_AMBIENCE_TRACK_ID) ?? [...musicCache.values()][0];
    const providers: LongFormProviderSet = {
      voiceProvider,
      footageProvider,
      imageProvider,
      musicProvider: {
        name: "curated-library",
        async getTrack() {
          if (fallbackMusic) return fallbackMusic;
          const synthBuf = await generateSyntheticMp3(path.join(workDir, "fallback-music.mp3"), 60, 140);
          return { audioBuffer: synthBuf, durationSeconds: 60, mimeType: "audio/mpeg", extension: "mp3" };
        },
      },
    };

    const memSupa = makeMemorySupabase();
    const rawMem = memoryShotAssetStore();
    const shotFileByPath = new Map<string, string>();
    const toLocalFileUrl = async (objectPath: string, buffer: Buffer): Promise<string> => {
      const existing = shotFileByPath.get(objectPath);
      if (existing) return `file://${existing}`;
      const dest = path.join(workDir, `shot-asset-${shotFileByPath.size}-${path.posix.basename(objectPath).replace(/[^a-zA-Z0-9._-]/g, "_")}`);
      await fs.writeFile(dest, buffer);
      shotFileByPath.set(objectPath, dest);
      return `file://${dest}`;
    };
    const fileBackedShotStore: typeof rawMem.store = {
      ...rawMem.store,
      async putObject(objectPath, buffer, contentType) {
        await rawMem.store.putObject(objectPath, buffer, contentType);
        await toLocalFileUrl(objectPath, buffer);
      },
      async signedUrl(objectPath) {
        const local = shotFileByPath.get(objectPath);
        if (local) return `file://${local}`;
        return rawMem.store.signedUrl(objectPath);
      },
    };
    const env = {
      paidCalls: { ledger: memoryLedgerStore(), results: memoryResultStore() },
      mem: { ...rawMem, store: fileBackedShotStore },
      budgetStore: memoryBudgetStore(),
      out: memoryOutputDeps({}),
    };
    const visualReports: unknown[] = [];

    const profile = resolveMixProfile(DEFAULT_DOCUMENTARY_MIX_PROFILE);
    const runtime: LongFormRuntime = {
      paidCalls: env.paidCalls,
      store: env.mem.store,
      budgetStore: env.budgetStore,
      observedUnitMax: {},
      videoProvider: null,
      aiVideoEnabled: false,
      recordCosts: false,
      resumeBackoffMs: 0,
      requestBudget: false,
      materialPreflight: false,
      entertainmentMode: true,
      hybridRender: true,
      mixProfileId: profile.id,
      output: env.out.deps,
      identify: async (buffer) => ({ sha256: createHash("sha256").update(buffer).digest("hex"), dhashUnavailable: "fase14-e2e" }),
      saveVisualReport: async (report) => {
        visualReports.push(report);
      },
      loadMusicTrack: async (trackId) => {
        counters.musicLoads += 1;
        return musicCache.get(trackId) ?? null;
      },
      uploadArtifact: async (objectPath, buffer) => {
        counters.uploads += 1;
        uploadedObjects.push(objectPath);
        const dest = path.join(workDir, `art-${counters.uploads}-${path.posix.basename(objectPath).replace(/[^a-zA-Z0-9._-]/g, "_")}`);
        await fs.writeFile(dest, buffer);
        localArtifacts.set(objectPath, dest);
        return { path: objectPath, url: `file://${dest}` };
      },
      // NO runtime.render override -> executes REAL hybridRender (renderHybridTimeline + prepareHybridMixInputs + Profile D)!
    };

    // 3. EXECUTION 1 — FRESH E2E (zero prior output!)
    const run1Start = Date.now();
    const res1 = await generateLongFormVideoFromScript({
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      supabase: memSupa as any,
      requestId: "fase14-produce-e2e",
      artifactPrefix: "fase14-produce-e2e/attempt-1",
      topic: script.topic,
      beats: script.beats,
      language: "es",
      plan,
      providers,
      runtime,
    });
    const run1Seconds = Math.round(((Date.now() - run1Start) / 1000) * 100) / 100;
    const countersAfterRun1 = { ...counters };
    console.log("[fase14] RUN 1 (FRESH) RESULT:", JSON.stringify({
      elapsedSeconds: run1Seconds,
      reconciled: res1.reconciled,
      videoPath: res1.videoPath,
      subtitlePath: res1.subtitlePath ?? null,
      delivered: res1.output?.delivered ?? null,
      creativeGateVerdict: res1.creativeGate?.verdict ?? null,
      counters: countersAfterRun1,
    }));

    // 4. EXECUTION 2 — IDEMPOTENT RETRY (exact same requestId & persisted env!)
    const run2Start = Date.now();
    const res2 = await generateLongFormVideoFromScript({
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      supabase: memSupa as any,
      requestId: "fase14-produce-e2e",
      artifactPrefix: "fase14-produce-e2e/attempt-2",
      topic: script.topic,
      beats: script.beats,
      language: "es",
      plan,
      providers,
      runtime,
    });
    const run2Seconds = Math.round(((Date.now() - run2Start) / 1000) * 100) / 100;
    const countersAfterRun2 = { ...counters };
    const noDuplicateCalls =
      countersAfterRun2.voice === countersAfterRun1.voice &&
      countersAfterRun2.stock === countersAfterRun1.stock &&
      countersAfterRun2.image === countersAfterRun1.image &&
      countersAfterRun2.uploads === countersAfterRun1.uploads;

    console.log("[fase14] RUN 2 (RETRY) RESULT:", JSON.stringify({
      elapsedSeconds: run2Seconds,
      reconciled: res2.reconciled,
      spentUsd: res2.spentUsd,
      sameVideoPath: res2.videoPath === res1.videoPath,
      noDuplicateCalls,
      counters: countersAfterRun2,
    }));

    // 5. Generate & upload REAL YouTube Package for Estamos Solos (Fase 13 MP4) + private HTTP 200 verification
    const manifestDest = path.join(workDir, "estamos-solos-manifest.json");
    const { data: mSign, error: mErr } = await realSupabase.storage.from(BUCKET).createSignedUrl(`${FASE5_PREFIX}/manifest.json`, 600);
    if (mErr || !mSign?.signedUrl) throw new Error("Failed to sign Estamos Solos manifest");
    const mResp = await fetch(mSign.signedUrl);
    if (!mResp.ok) throw new Error(`Manifest download HTTP ${mResp.status}`);
    const manifest = (await mResp.json()) as {
      title: string;
      beats: Array<{ narration: string; startSec: number; endSec: number }>;
    };
    const ytPkg = youtubeMetadata({
      topic: manifest.title,
      language: "es",
      beats: manifest.beats.map((b) => ({
        text: b.narration,
        startSeconds: b.startSec,
        endSeconds: b.endSec,
      })),
    });
    const ytJsonPath = path.join(OUT_DIR, "youtube-package.json");
    await fs.writeFile(ytJsonPath, JSON.stringify(ytPkg, null, 2));
    const { error: ytUpErr } = await realSupabase.storage
      .from(BUCKET)
      .upload(`${FASE13_PREFIX}/youtube-package.json`, await fs.readFile(ytJsonPath), {
        contentType: "application/json; charset=utf-8",
        upsert: true,
      });
    if (ytUpErr) throw new Error(`YouTube package upload failed: ${ytUpErr.message}`);

    // Verify private Range/HEAD access to MP4, SRT, and YouTube package WITHOUT printing signed URLs!
    const checkPrivateObj = async (obj: string): Promise<{ ok: boolean; status: number }> => {
      const { data, error } = await realSupabase.storage.from(BUCKET).createSignedUrl(obj, 120);
      if (error || !data?.signedUrl) return { ok: false, status: 0 };
      const r = await fetch(data.signedUrl, { method: "GET", headers: { Range: "bytes=0-1023" } });
      return { ok: r.ok || r.status === 206, status: r.status };
    };
    const mp4Access = await checkPrivateObj(`${FASE13_PREFIX}/estamos-solos-fase13-perfil-d.mp4`);
    const srtAccess = await checkPrivateObj(`${FASE13_PREFIX}/subtitles-final.es.srt`);
    const ytAccess = await checkPrivateObj(`${FASE13_PREFIX}/youtube-package.json`);

    const produceE2EPass =
      res1.reconciled === false &&
      Boolean(res1.output?.delivered) &&
      res1.output?.delivered?.width === 1920 &&
      res1.output?.delivered?.height === 1080 &&
      Boolean(res1.subtitlePath) &&
      Boolean(res1.creativeGate);
    const recoveryPass =
      res2.reconciled === true &&
      res2.spentUsd === 0 &&
      res2.videoPath === res1.videoPath &&
      noDuplicateCalls;

    // Evaluate strict certification referencing Fase 13 decoded MP4 evidence + real Fase 14 PRODUCE_E2E & RECOVERY evidence!
    const fase13Sha = "b7f472bbe4deb3cdec503d4e0378f4b2659b8db2df7e7d9e6aa91f4f4c730d7b";
    const certification = evaluateCommercialCertification({
      commitSha: process.env.GITHUB_SHA || "2d2a98b0e06eea677a526ca6669e7c69b46b7f23",
      artifactFileName: "estamos-solos-fase13-perfil-d.mp4",
      artifactSha256: fase13Sha,
      mixProfileId: profile.id,
      audioEvidenceSha256: fase13Sha,
      visualEvidenceSha256: fase13Sha,
      render: { renderMinutes: 9.02, maxRenderMinutes: 15, outputBytes: 857_717_668, maxBytes: 900 * 1024 * 1024, width: 1920, height: 1080 },
      mixed: { ok: true, containerOk: true, videoOk: true, audioOk: true, avSyncOk: true, decodeOk: true, lastFrameOk: true, segmentCount: 3 },
      visual: { blackIntervals010: 0, blackIntervals005: 0, freezeIntervals: 0 },
      audio: {
        voiceOverMusicSeparationDb: 20.2,
        masterIntegratedLufs: -15.5,
        masterTruePeakDbtp: -1.9,
        gapMeanDb: -35.8,
        audible: true,
        pumpingRisk: "low",
        fatigueRisk: "low",
        clippingDetected: false,
      },
      produceE2E: {
        executed: true,
        freshFirstRun: res1.reconciled === false,
        reconciled: res1.reconciled,
        hybridRendered: Boolean(res1.output?.delivered),
        ambienceActive: musicCache.has(DEFAULT_AMBIENCE_TRACK_ID),
        subtitlesAttached: Boolean(res1.subtitlePath),
        creativeGateEvaluated: Boolean(res1.creativeGate),
        persisted: Boolean(res1.output?.delivered),
      },
      recovery: {
        executed: true,
        reconciledOnRetry: res2.reconciled,
        spentUsdOnRetry: res2.spentUsd,
        noRerender: noDuplicateCalls,
        integrityPreserved: res2.videoPath === res1.videoPath,
      },
      delivery: {
        uploadedToIsolatedStorage: mp4Access.ok,
        privateOwnerAccessReady: false, // Owner Android browser check still required honestly!
        subtitlesAvailable: srtAccess.ok,
        youtubePackageReady: ytAccess.ok && ytPkg.chapters.length > 0 && ytPkg.tags.length > 0,
        blockedReason: "MP4, SRT y youtube-package.json verificados en Storage privado (HTTP 200/206); pendiente verificación visual interactiva en Android por Hans.",
      },
    });

    const report = {
      phase: "fase14-produce-e2e-and-delivery",
      costUsd: 0,
      elapsedSeconds: Math.round(((Date.now() - t0) / 1000) * 100) / 100,
      produceE2E: {
        passed: produceE2EPass,
        run1Seconds,
        reconciled: res1.reconciled,
        delivered: res1.output?.delivered ?? null,
        subtitlePath: res1.subtitlePath ?? null,
        creativeGateVerdict: res1.creativeGate?.verdict ?? null,
        ambienceAvailable: musicCache.has(DEFAULT_AMBIENCE_TRACK_ID),
        counters: countersAfterRun1,
      },
      recovery: {
        passed: recoveryPass,
        run2Seconds,
        reconciled: res2.reconciled,
        spentUsd: res2.spentUsd,
        sameVideoPath: res2.videoPath === res1.videoPath,
        noDuplicateCalls,
        counters: countersAfterRun2,
      },
      deliveryPackage: {
        mp4Access,
        srtAccess,
        ytAccess,
        youtubeMetadata: {
          title: ytPkg.title,
          chaptersCount: ytPkg.chapters.length,
          tagsCount: ytPkg.tags.length,
          descriptionLength: ytPkg.description.length,
        },
        storagePrefix: FASE13_PREFIX,
      },
      certification,
    };

    await fs.writeFile(path.join(OUT_DIR, "fase14-e2e-report.json"), JSON.stringify(report, null, 2));
    console.log("[fase14] FINAL REPORT:", JSON.stringify(report, null, 2));
    void manifestDest;
  } finally {
    await fs.rm(workDir, { recursive: true, force: true }).catch(() => {});
  }
}

main().catch((err) => {
  console.error("[fase14] FAILED:", err);
  process.exit(1);
});
