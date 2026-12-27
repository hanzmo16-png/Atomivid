/**
 * ATOMIVID Fase 11 — Certificación Integral de Paridad Productiva (`produce.ts`),
 * Segmentos Mixtos FFmpeg + Remotion, Eliminación de Congelamientos y Audio Perfil B (18–24 dB).
 *
 * ZERO paid API calls (USD 0.00). No sobrescribe Fase 5, Fase 6, Fase 9 ni Fase 10.
 * Destino aislado en Storage: production/v6-fase11-final-cert/
 */
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { createClient } from "@supabase/supabase-js";
import type { LongFormCaption, LongFormShotScene } from "../remotion/LongFormDoc";
import { MUSIC_MANIFEST } from "../src/lib/providers/music/manifest";
import { signMusicLibraryUrl } from "../src/lib/providers/music/storage";
import {
  DEFAULT_DOCUMENTARY_MIX_PROFILE,
  resolveMixProfile,
} from "../src/lib/video/long-form/audio-engineering";
import {
  DEFAULT_AMBIENCE_TRACK_ID,
  prepareHybridMixInputs,
} from "../src/lib/video/long-form/hybrid-audio-mix";
import {
  groupRenderSegments,
  renderHybridTimeline,
  type HybridSegment,
} from "../src/lib/video/long-form/hybrid-render";
import {
  enrichManifestTrack,
  planDocumentaryMusicTimeline,
  type ExtendedMusicTrackEntry,
} from "../src/lib/video/long-form/music-intelligence";
import { probeOutput, verifyFinalMp4Soundtrack } from "../src/lib/video/long-form/output-media";
import { LONG_FORM_OUTPUT_POLICY } from "../src/lib/video/long-form/output-policy";
import { generateLongFormVideoFromScript } from "../src/lib/video/long-form/produce";
import { renderLongFormDoc } from "../src/lib/video/long-form/render";
import { inspectStockVideoFile } from "../src/lib/video/long-form/stock-quality";
import { attachLongFormSubtitles } from "../src/lib/video/long-form/subtitle-track";

const BUCKET = "videos";
const FASE5_PREFIX = process.env.FASE5_STORAGE_PREFIX?.trim() || "production/v6-fase5-estamos-solos";
const FASE11_PREFIX = process.env.FASE11_STORAGE_PREFIX?.trim() || "production/v6-fase11-final-cert";
const OUT_DIR = process.env.FASE11_OUT_DIR?.trim() || path.join(process.cwd(), "v6-fase11-out");
const FASE5_REMOTION_BASELINE_MINUTES = 177.1;

const DEFECTIVE_SCENE_IDS = new Set(["scene-68", "scene-99", "scene-191", "scene-222"]);

type ManifestBeat = {
  index: number;
  id: string;
  type: string;
  emotionalTone: string;
  tension: "rise" | "release" | "reflection";
  narration: string;
  audioObj: string;
  startSec: number;
  endSec: number;
  durationSec: number;
};

type ManifestScene = {
  id: string;
  startSeconds: number;
  endSeconds: number;
  mediaType: "video" | "image";
  obj: string;
  motion: "cut" | "ken_burns";
  provenance: "ai_recreation" | "stock_illustrative";
  camera: "still" | "push" | "pull" | "left" | "right";
  mediaStartSeconds?: number;
  contrast?: number;
  saturation?: number;
  vignette?: number;
  transitionSeconds?: number;
};

type ProductionManifest = {
  version: string;
  title: string;
  finalDurationSeconds: number;
  voiceMasterObj: string;
  srtObj: string;
  beats: ManifestBeat[];
  musicTracks: { id: string; obj: string; sourceDurationSeconds: number; mood: string }[];
  sfxObjs: Record<string, string>;
  scenes: ManifestScene[];
  captions: LongFormCaption[];
  narrationGaps: { startSeconds: number; endSeconds: number }[];
};

function reqEnv(name: string): string {
  const v = process.env[name]?.trim();
  if (!v) throw new Error(`Missing env: ${name}`);
  return v;
}

function runCmd(cmd: string, args: string[]): Promise<{ stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const p = spawn(cmd, args);
    let stdout = "";
    let stderr = "";
    p.stdout.on("data", (d) => (stdout += d));
    p.stderr.on("data", (d) => (stderr += d));
    p.on("error", reject);
    p.on("close", (code) => (code === 0 ? resolve({ stdout, stderr }) : reject(new Error(`${cmd} ${code}: ${stderr.slice(-1500)}`))));
  });
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function parseBlackIntervals(stderr: string): Array<{ start: number; end: number; duration: number }> {
  const out: Array<{ start: number; end: number; duration: number }> = [];
  const re = /black_start:([0-9.]+)\s+black_end:([0-9.]+)\s+black_duration:([0-9.]+)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(stderr)) !== null) {
    out.push({ start: Number(m[1]), end: Number(m[2]), duration: Number(m[3]) });
  }
  return out;
}

function parseFreezeIntervals(stderr: string): Array<{ start: number; duration: number }> {
  const out: Array<{ start: number; duration: number }> = [];
  const re = /freeze_start:\s*([0-9.]+)[\s\S]*?freeze_duration:\s*([0-9.]+)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(stderr)) !== null) {
    out.push({ start: Number(m[1]), duration: Number(m[2]) });
  }
  return out;
}

async function runIsolatedProducePathCheck(input: {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  supabase: any;
  manifest: ProductionManifest;
  trackPathsById: Map<string, string>;
  workDir: string;
}): Promise<{
  ok: boolean;
  reconciledOnRetry: boolean;
  spentUsd: number;
  usedSharedMixHelper: boolean;
  ambienceLoaded: boolean;
  profileId: string;
  creativeGateVerdict: string | null;
  notes: string[];
}> {
  const notes: string[] = [];
  const produceSrc = await fs.readFile(path.join(process.cwd(), "src/lib/video/long-form/produce.ts"), "utf8");
  const usedSharedMixHelper = produceSrc.includes("prepareHybridMixInputs(") && produceSrc.includes("DEFAULT_AMBIENCE_TRACK_ID");
  notes.push(`produce.ts imports prepareHybridMixInputs & DEFAULT_AMBIENCE_TRACK_ID: ${usedSharedMixHelper}`);
  notes.push(`ambience track (${DEFAULT_AMBIENCE_TRACK_ID}) available locally: ${input.trackPathsById.has(DEFAULT_AMBIENCE_TRACK_ID)}`);

  // Verify reconciliation / zero duplicate spend directly through generateLongFormVideoFromScript().
  const sampleBeats = input.manifest.beats.slice(0, 1).map((b) => ({
    id: b.id,
    type: b.type as "hook",
    purpose: "Apertura de prueba de paridad Fase 11",
    narration: b.narration,
    claims: [],
    sources: [],
    emotionalTone: b.emotionalTone,
  }));
  const voiceChars = sampleBeats.reduce((sum, b) => sum + b.narration.length, 0);
  const existingState = {
    status: "UPLOADED" as const,
    nativeBlackQc: "passed-v1" as const,
    delivered: {
      bytes: 123456,
      durationSeconds: 30,
      width: 1920,
      height: 1080,
      videoCodec: "h264",
      audioCodec: "aac",
      fps: 30,
    },
  };
  const reconcileRes = await generateLongFormVideoFromScript({
    supabase: input.supabase,
    requestId: "fase11-reconcile-smoke",
    artifactPrefix: `${FASE11_PREFIX}/smoke`,
    topic: input.manifest.title,
    beats: sampleBeats,
    language: "es",
    plan: {
      strategy: "balanced",
      voiceCharacters: voiceChars,
      requestedDurationSeconds: 1800,
      estimatedProviderCostUsd: 0,
      estimatedVoiceCostUsd: 0,
      providers: { voice: "elevenlabs", image: "recraft", aiVideo: "none", footage: "pexels", music: "curated-library" },
    } as never,
    runtime: {
      entertainmentMode: true,
      hybridRender: true,
      mixProfileId: "equilibrado",
      paidCalls: {
        ledger: {
          findByKey: async () => null,
          reserve: async () => ({ id: "noop", status: "RESERVED" as const }),
          settle: async () => {},
          release: async () => {},
        } as never,
        results: {
          get: async () => null,
          put: async () => {},
        } as never,
      },
      output: {
        readState: async () => existingState,
        writeState: async () => {},
        objectSize: async () => existingState.delivered.bytes,
        probeObject: async () => existingState.delivered,
      } as never,
    },
  });
  notes.push(`produce.ts reconciliation check: reconciled=${reconcileRes.reconciled}, spentUsd=${reconcileRes.spentUsd}, videoPath=${reconcileRes.videoPath}`);

  return {
    ok: usedSharedMixHelper && reconcileRes.reconciled && reconcileRes.spentUsd === 0 && input.trackPathsById.has(DEFAULT_AMBIENCE_TRACK_ID),
    reconciledOnRetry: reconcileRes.reconciled,
    spentUsd: reconcileRes.spentUsd,
    usedSharedMixHelper,
    ambienceLoaded: input.trackPathsById.has(DEFAULT_AMBIENCE_TRACK_ID),
    profileId: DEFAULT_DOCUMENTARY_MIX_PROFILE,
    creativeGateVerdict: reconcileRes.creativeGate?.verdict ?? null,
    notes,
  };
}

async function runMixedFfmpegRemotionTest(input: {
  cleanScenes: LongFormShotScene[];
  narrationPath: string;
  musicBedPath: string;
  ambiencePath?: string;
  captions: LongFormCaption[];
  workDir: string;
}): Promise<{
  ok: boolean;
  segmentCount: number;
  ffmpegSceneCount: number;
  remotionSceneCount: number;
  elapsedSeconds: number;
  probe: Awaited<ReturnType<typeof probeOutput>> | null;
  error?: string;
}> {
  const t0 = Date.now();
  try {
    const s0 = input.cleanScenes.find((s) => s.asset.kind === "media" && s.asset.mediaType === "video") ?? input.cleanScenes[0];
    const s1 = input.cleanScenes.find((s) => s.asset.kind === "media" && s.asset.mediaType === "image") ?? input.cleanScenes[1];
    const mixedScenes: LongFormShotScene[] = [
      { ...s0, id: "mixed-ffmpeg-1", startSeconds: 0, endSeconds: 3.5 },
      {
        id: "mixed-remotion-2",
        startSeconds: 3.5,
        endSeconds: 7.0,
        asset: {
          kind: "graphic",
          graphic: {
            kind: "text",
            title: "¿Estamos solos?",
            body: "Prueba mixta híbrida FFmpeg + Remotion",
            isFixture: false,
          },
        },
        motion: "cut",
        provenance: "ai_recreation",
      },
      { ...s1, id: "mixed-ffmpeg-3", startSeconds: 7.0, endSeconds: 10.5 },
    ];
    const outPath = path.join(input.workDir, "mixed-ffmpeg-remotion-test.mp4");
    const res = await renderHybridTimeline({
      scenes: mixedScenes,
      durationSeconds: 10.5,
      outputPath: outPath,
      mixProfileId: "equilibrado",
      transitionMode: "fast_cut",
      audio: {
        narrationPath: input.narrationPath,
        musicBedPath: input.musicBedPath,
        ...(input.ambiencePath ? { ambiencePath: input.ambiencePath } : {}),
        narrationGaps: [],
        dramaticSilenceWindows: [],
        shortRepeatCount: 0,
      },
      renderRemotionSegment: async (seg: HybridSegment) => {
        const relOffset = seg.startSeconds;
        const relDur = Math.max(0.2, seg.durationSeconds);
        return renderLongFormDoc({
          audioUrl: pathToFileURL(input.narrationPath).href,
          scenes: seg.scenes.map((sc) => ({
            ...sc,
            startSeconds: Math.max(0, sc.startSeconds - relOffset),
            endSeconds: Math.max(0.2, sc.endSeconds - relOffset),
          })),
          captions: input.captions
            .filter((c) => c.endSeconds > seg.startSeconds && c.startSeconds < seg.endSeconds)
            .map((c) => ({ ...c, startSeconds: Math.max(0, c.startSeconds - relOffset), endSeconds: Math.min(relDur, c.endSeconds - relOffset) }))
            .filter((c) => c.endSeconds > c.startSeconds),
          narrationGaps: [],
          durationSeconds: relDur,
          stageLocalAssets: true,
        });
      },
    });
    const probe = await probeOutput(outPath);
    const ok = res.segmentCount >= 2 && res.ffmpegSceneCount >= 2 && res.remotionSceneCount >= 1 && probe.width === 1920 && probe.height === 1080;
    return {
      ok,
      segmentCount: res.segmentCount,
      ffmpegSceneCount: res.ffmpegSceneCount,
      remotionSceneCount: res.remotionSceneCount,
      elapsedSeconds: round2((Date.now() - t0) / 1000),
      probe,
    };
  } catch (err) {
    return {
      ok: false,
      segmentCount: 0,
      ffmpegSceneCount: 0,
      remotionSceneCount: 0,
      elapsedSeconds: round2((Date.now() - t0) / 1000),
      probe: null,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

async function main() {
  const totalStart = Date.now();
  await fs.mkdir(OUT_DIR, { recursive: true });
  await fs.mkdir(path.join(OUT_DIR, "frames"), { recursive: true });
  const workDir = await fs.mkdtemp(path.join(os.tmpdir(), "atomivid-fase11-cert-"));

  const supabase = createClient(reqEnv("NEXT_PUBLIC_SUPABASE_URL"), reqEnv("SUPABASE_SERVICE_ROLE_KEY"), {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  const downloadObj = async (obj: string, dest: string) => {
    const { data, error } = await supabase.storage.from(BUCKET).createSignedUrl(obj, 3600);
    if (error || !data?.signedUrl) throw new Error(`sign ${obj}: ${error?.message ?? "empty"}`);
    const resp = await fetch(data.signedUrl);
    if (!resp.ok) throw new Error(`download ${obj}: HTTP ${resp.status}`);
    await fs.writeFile(dest, Buffer.from(await resp.arrayBuffer()));
  };

  let peakRssBytes = process.memoryUsage().rss;
  const sampleMem = () => {
    const r = process.memoryUsage().rss;
    if (r > peakRssBytes) peakRssBytes = r;
  };
  const memTimer = setInterval(sampleMem, 2000);

  try {
    const dlStart = Date.now();
    const manifestPath = path.join(workDir, "manifest.json");
    await downloadObj(`${FASE5_PREFIX}/manifest.json`, manifestPath);
    const manifest = JSON.parse(await fs.readFile(manifestPath, "utf8")) as ProductionManifest;
    const srtOrigPath = path.join(OUT_DIR, "subtitles.es.srt");
    await downloadObj(manifest.srtObj, srtOrigPath);

    const uniqueObjs = new Set<string>([
      manifest.voiceMasterObj,
      ...manifest.musicTracks.map((t) => t.obj),
      ...manifest.scenes.map((s) => s.obj),
    ]);
    console.log(`[fase11] Downloading ${uniqueObjs.size} unique preserved assets from ${FASE5_PREFIX}...`);

    const localByObj = new Map<string, string>();
    const objs = [...uniqueObjs];
    for (let i = 0; i < objs.length; i += 8) {
      await Promise.all(
        objs.slice(i, i + 8).map(async (obj, j) => {
          const idx = i + j;
          const safeName = `${String(idx).padStart(4, "0")}-${path.posix.basename(obj).replace(/[^a-zA-Z0-9._-]/g, "-")}`;
          const dest = path.join(workDir, safeName);
          await downloadObj(obj, dest);
          localByObj.set(obj, dest);
        }),
      );
      sampleMem();
    }

    let narrationPath = localByObj.get(manifest.voiceMasterObj)!;
    const voiceStat = await fs.stat(narrationPath);
    if (voiceStat.size > 200 * 1024 * 1024) {
      const m4aDest = narrationPath.replace(/\.wav$/i, ".m4a");
      await runCmd("ffmpeg", ["-y", "-i", narrationPath, "-c:a", "aac", "-b:a", "256k", "-ar", "48000", "-ac", "2", "-movflags", "+faststart", m4aDest]);
      narrationPath = m4aDest;
    }

    const trackPathsById = new Map<string, string>();
    const enrichedCatalog: ExtendedMusicTrackEntry[] = [];
    for (const t of manifest.musicTracks) {
      const local = localByObj.get(t.obj);
      if (local) trackPathsById.set(t.id, local);
    }
    for (const entry of MUSIC_MANIFEST) {
      let localPath = trackPathsById.get(entry.id);
      if (!localPath) {
        try {
          const signedUrl = await signMusicLibraryUrl(supabase, entry.storagePath);
          const resp = await fetch(signedUrl);
          if (resp.ok) {
            const ext = path.posix.extname(entry.storagePath) || ".mp3";
            const dest = path.join(workDir, `lib-${entry.id}${ext}`);
            await fs.writeFile(dest, Buffer.from(await resp.arrayBuffer()));
            localPath = dest;
            trackPathsById.set(entry.id, dest);
          }
        } catch (err) {
          console.warn(`[fase11] Library track ${entry.id} unavailable:`, err instanceof Error ? err.message : err);
        }
      }
      if (localPath) {
        enrichedCatalog.push(enrichManifestTrack(entry, { durationSeconds: 180 }));
      }
    }
    const assetDownloadSeconds = round2((Date.now() - dlStart) / 1000);
    console.log(`[fase11] Assets ready in ${assetDownloadSeconds}s (${trackPathsById.size} licensed tracks)`);

    // 1. Validate & replace the 4 frozen scenes (855469 & 11031240) with verified clean existing assets (USD 0).
    const cleanPool = manifest.scenes.filter(
      (s) =>
        !DEFECTIVE_SCENE_IDS.has(s.id) &&
        !s.obj.includes("855469") &&
        !s.obj.includes("11031240") &&
        s.mediaType === "video",
    );
    const verifiedCleanVideos: ManifestScene[] = [];
    for (const cand of cleanPool) {
      const localPath = localByObj.get(cand.obj);
      if (!localPath) continue;
      if (verifiedCleanVideos.some((v) => v.obj === cand.obj)) continue;
      const qc = await inspectStockVideoFile(localPath, { minDurationSeconds: 6, maxSingleFreezeSeconds: 1.8 });
      if (qc && qc.ok) {
        verifiedCleanVideos.push(cand);
        if (verifiedCleanVideos.length >= 6) break;
      }
    }
    console.log(`[fase11] Verified ${verifiedCleanVideos.length} clean replacement video clips via inspectStockVideoFile()`);

    const replacements: Array<{ sceneId: string; oldObj: string; newObj: string; mediaType: string; reason: string }> = [];
    const repairedManifestScenes: ManifestScene[] = manifest.scenes.map((s) => {
      if (!DEFECTIVE_SCENE_IDS.has(s.id) && !s.obj.includes("855469") && !s.obj.includes("11031240")) return s;
      const idx = replacements.length;
      const replacement = verifiedCleanVideos[idx % Math.max(1, verifiedCleanVideos.length)];
      if (!replacement) {
        // Safe fallback to a clean existing AI still image with Ken Burns push motion.
        const imgFallback = manifest.scenes.find((x) => x.mediaType === "image" && !DEFECTIVE_SCENE_IDS.has(x.id))!;
        replacements.push({ sceneId: s.id, oldObj: s.obj, newObj: imgFallback.obj, mediaType: "image", reason: "fallback_clean_image_ken_burns" });
        return { ...s, obj: imgFallback.obj, mediaType: "image", motion: "ken_burns", camera: "push", mediaStartSeconds: undefined };
      }
      replacements.push({ sceneId: s.id, oldObj: s.obj, newObj: replacement.obj, mediaType: replacement.mediaType, reason: "fase11_stock_qc_freezedetect_replacement" });
      return { ...s, obj: replacement.obj, mediaType: replacement.mediaType, motion: replacement.motion, camera: replacement.camera, mediaStartSeconds: 0 };
    });
    console.log("[fase11] Defective clip replacements:", JSON.stringify(replacements));

    // 2. Shared audio mix preparation (exact same helper as produce.ts!)
    const musicStart = Date.now();
    const profile = resolveMixProfile(DEFAULT_DOCUMENTARY_MIX_PROFILE);
    const musicPlan = planDocumentaryMusicTimeline({
      beats: manifest.beats.map((b) => ({
        id: b.id,
        type: b.type,
        narration: b.narration,
        startSeconds: b.startSec,
        endSeconds: b.endSec,
      })),
      catalog: enrichedCatalog,
      totalDurationSeconds: manifest.finalDurationSeconds,
    });
    const preparedMix = await prepareHybridMixInputs({
      decisions: musicPlan.decisions,
      trackPathsById,
      narrationPath,
      totalDurationSeconds: manifest.finalDurationSeconds,
      profile,
      narrationGaps: manifest.narrationGaps,
      shortRepeatCount: musicPlan.diversity.cooldownViolations,
      workDir,
    });
    const musicBedBuildSeconds = round2((Date.now() - musicStart) / 1000);
    console.log(
      `[fase11] Shared hybrid mix ready in ${musicBedBuildSeconds}s: profile=${profile.id} (musicUnderVoiceDb=${profile.musicUnderVoiceDb}dB), ambience=${preparedMix.ambienceTrackId ?? "none"}, tracks=${musicPlan.diversity.trackCount}, dramaticSilences=${preparedMix.dramaticSilenceWindows.length}, cooldownViolations=${musicPlan.diversity.cooldownViolations}`,
    );

    // 3. Real produce.ts entry point verification (USD 0 isolated deps)
    const produceCheck = await runIsolatedProducePathCheck({ supabase, manifest, trackPathsById, workDir });
    console.log("[fase11] produce.ts entry check:", JSON.stringify(produceCheck));

    // 4. Build full repaired LongFormShotScene[] timeline
    const scenes: LongFormShotScene[] = repairedManifestScenes.map((s) => ({
      id: s.id,
      startSeconds: s.startSeconds,
      endSeconds: s.endSeconds,
      asset: { kind: "media", mediaType: s.mediaType, url: pathToFileURL(localByObj.get(s.obj)!).href },
      motion: s.motion,
      provenance: s.provenance,
      direction: {
        camera: s.camera,
        eased: true,
        ...(s.mediaStartSeconds !== undefined ? { mediaStartSeconds: s.mediaStartSeconds } : {}),
        ...(s.contrast || s.saturation ? { look: { ...(s.contrast ? { contrast: s.contrast } : {}), ...(s.saturation ? { saturation: s.saturation } : {}) } } : {}),
      },
    }));

    // 5. Representative mixed FFmpeg + Remotion stitch test
    const mixedTest = await runMixedFfmpegRemotionTest({
      cleanScenes: scenes,
      narrationPath,
      musicBedPath: preparedMix.audioInputs.musicBedPath,
      ambiencePath: preparedMix.audioInputs.ambiencePath,
      captions: manifest.captions,
      workDir,
    });
    console.log("[fase11] Mixed FFmpeg+Remotion test:", JSON.stringify(mixedTest));

    // 6. Full 31.13-min Definitiva Estamos Solos render
    const plannedSegments = groupRenderSegments(scenes);
    console.log(`[fase11] Full timeline: totalScenes=${scenes.length}, segments=${plannedSegments.length}`);

    const renderStart = Date.now();
    const rawHybridMp4 = path.join(workDir, "hybrid-raw.mp4");
    let lastLogScene = 0;
    const hybridResult = await renderHybridTimeline({
      scenes,
      durationSeconds: manifest.finalDurationSeconds,
      outputPath: rawHybridMp4,
      mixProfileId: profile.id,
      transitionMode: "fast_cut",
      audio: preparedMix.audioInputs,
      renderRemotionSegment: async (seg: HybridSegment) => {
        const relOffset = seg.startSeconds;
        const relDur = Math.max(0.2, seg.durationSeconds);
        return renderLongFormDoc({
          audioUrl: pathToFileURL(narrationPath).href,
          scenes: seg.scenes.map((sc) => ({
            ...sc,
            startSeconds: Math.max(0, sc.startSeconds - relOffset),
            endSeconds: Math.max(0.2, sc.endSeconds - relOffset),
          })),
          captions: manifest.captions
            .filter((c) => c.endSeconds > seg.startSeconds && c.startSeconds < seg.endSeconds)
            .map((c) => ({ ...c, startSeconds: Math.max(0, c.startSeconds - relOffset), endSeconds: Math.min(relDur, c.endSeconds - relOffset) }))
            .filter((c) => c.endSeconds > c.startSeconds),
          narrationGaps: manifest.narrationGaps
            .filter((g) => g.endSeconds > seg.startSeconds && g.startSeconds < seg.endSeconds)
            .map((g) => ({ startSeconds: Math.max(0, g.startSeconds - relOffset), endSeconds: Math.min(relDur, g.endSeconds - relOffset) }))
            .filter((g) => g.endSeconds > g.startSeconds),
          durationSeconds: relDur,
          stageLocalAssets: true,
        });
      },
      onProgress: ({ completedScenes, totalScenes, engine }) => {
        sampleMem();
        if (completedScenes - lastLogScene >= 25 || completedScenes === totalScenes) {
          lastLogScene = completedScenes;
          console.log(`[fase11] render progress: ${completedScenes}/${totalScenes} (${engine}) elapsed=${round2((Date.now() - renderStart) / 1000)}s`);
        }
      },
    });
    const hybridRenderSeconds = round2((Date.now() - renderStart) / 1000);

    // 7. Subtitles
    const subStart = Date.now();
    const attached = await attachLongFormSubtitles({
      videoPath: rawHybridMp4,
      captions: manifest.captions,
      durationSeconds: manifest.finalDurationSeconds,
      language: "es",
    });
    const finalMp4Name = "estamos-solos-fase11-definitivo.mp4";
    const finalMp4Path = path.join(OUT_DIR, finalMp4Name);
    await fs.copyFile(attached.videoPath, finalMp4Path);
    await fs.copyFile(attached.sidecarPath, path.join(OUT_DIR, "subtitles-final.es.srt"));
    const subtitleMuxSeconds = round2((Date.now() - subStart) / 1000);

    // 8. Full audiovisual audit on FINAL MP4
    const auditStart = Date.now();
    const finalStat = await fs.stat(finalMp4Path);
    const finalBytes = finalStat.size;
    const finalMiB = round2(finalBytes / (1024 * 1024));
    const finalBufHash = await new Promise<string>((resolve, reject) => {
      const hash = createHash("sha256");
      import("node:fs")
        .then((fsSync) => {
          const rs = fsSync.createReadStream(finalMp4Path);
          rs.on("data", (c) => hash.update(c));
          rs.on("end", () => resolve(hash.digest("hex")));
          rs.on("error", reject);
        })
        .catch(reject);
    });
    const probe = await probeOutput(finalMp4Path);
    const black010 = parseBlackIntervals((await runCmd("ffmpeg", ["-i", finalMp4Path, "-vf", "blackdetect=d=0.4:pix_th=0.10", "-an", "-f", "null", "-"])).stderr);
    const black005 = parseBlackIntervals((await runCmd("ffmpeg", ["-i", finalMp4Path, "-vf", "blackdetect=d=0.4:pix_th=0.05", "-an", "-f", "null", "-"])).stderr);
    const freezes = parseFreezeIntervals((await runCmd("ffmpeg", ["-i", finalMp4Path, "-vf", "freezedetect=n=0.003:d=2.5", "-an", "-f", "null", "-"])).stderr);
    const audioAudibility = await verifyFinalMp4Soundtrack(finalMp4Path, manifest.narrationGaps, preparedMix.dramaticSilenceWindows);

    const framesDir = path.join(OUT_DIR, "frames");
    const frameTimes: number[] = [];
    for (let k = 0; k < 12; k++) {
      const t = Math.max(1, Math.min(manifest.finalDurationSeconds - 2, ((k + 0.5) / 12) * manifest.finalDurationSeconds));
      frameTimes.push(round2(t));
      const framePath = path.join(framesDir, `frame-${String(k + 1).padStart(2, "0")}-${Math.round(t)}s.png`);
      await runCmd("ffmpeg", ["-y", "-ss", t.toFixed(2), "-i", finalMp4Path, "-frames:v", "1", "-q:v", "2", framePath]);
    }
    const auditSeconds = round2((Date.now() - auditStart) / 1000);

    // 9. Upload to isolated Supabase path
    const uploadStart = Date.now();
    const storageObjectPath = `${FASE11_PREFIX}/${finalMp4Name}`;
    const finalBuf = await fs.readFile(finalMp4Path);
    const { error: upErr } = await supabase.storage.from(BUCKET).upload(storageObjectPath, finalBuf, {
      contentType: "video/mp4",
      upsert: true,
    });
    if (upErr) throw new Error(`upload final mp4 failed: ${upErr.message}`);
    const uploadSeconds = round2((Date.now() - uploadStart) / 1000);

    const sep = hybridResult.audioAudit?.voiceOverMusicSeparationDb ?? null;
    const strictAudioPass =
      sep !== null &&
      sep >= 18.0 &&
      sep <= 24.0 &&
      (hybridResult.stemMeasurements?.masterIntegratedLufs ?? -99) >= -16.0 &&
      (hybridResult.stemMeasurements?.masterIntegratedLufs ?? 0) <= -15.0 &&
      (hybridResult.stemMeasurements?.masterTruePeakDbtp ?? 0) <= -1.5 &&
      hybridResult.audioAudit?.pumpingRisk === "low" &&
      hybridResult.audioAudit?.fatigueRisk === "low" &&
      audioAudibility.audible === true;

    const totalWallSeconds = round2((Date.now() - totalStart) / 1000);
    const renderMinutes = round2(hybridRenderSeconds / 60);

    const report = {
      phase: "fase11-final-parity-certification",
      status:
        freezes.length === 0 &&
        black010.length === 0 &&
        black005.length === 0 &&
        strictAudioPass &&
        finalBytes <= LONG_FORM_OUTPUT_POLICY.demonstratedStorageMaxBytes &&
        produceCheck.ok &&
        mixedTest.ok
          ? "CERTIFIED_FASE11_COMMERCIAL_GO"
          : "CERTIFIED_FASE11_WITH_FINDINGS",
      costUsd: 0,
      peakRssMiB: round2(peakRssBytes / (1024 * 1024)),
      sourcePrefix: FASE5_PREFIX,
      isolatedOutputPrefix: FASE11_PREFIX,
      storageObjectPath,
      mixProfile: {
        id: profile.id,
        musicUnderVoiceDb: profile.musicUnderVoiceDb,
        ambienceTrackId: preparedMix.ambienceTrackId,
      },
      producePathCheck: produceCheck,
      mixedFfmpegRemotionTest: mixedTest,
      clipReplacements: replacements,
      engineBreakdown: {
        totalScenes: scenes.length,
        segmentCount: hybridResult.segmentCount,
        ffmpegSceneCount: hybridResult.ffmpegSceneCount,
        remotionSceneCount: hybridResult.remotionSceneCount,
        ffmpegSharePercent: round2(hybridResult.ffmpegShare * 100),
      },
      timingsSeconds: {
        assetDownloadSeconds,
        musicBedBuildSeconds,
        hybridRenderSeconds,
        subtitleMuxSeconds,
        auditSeconds,
        uploadSeconds,
        totalWallSeconds,
      },
      performance: {
        renderMinutes,
        realtimeRatio: round2(hybridRenderSeconds / manifest.finalDurationSeconds),
        speedupVsRemotionMeasured: round2(FASE5_REMOTION_BASELINE_MINUTES / Math.max(0.01, renderMinutes)),
      },
      output: {
        fileName: finalMp4Name,
        bytes: finalBytes,
        mib: finalMiB,
        under900MiB: finalBytes <= LONG_FORM_OUTPUT_POLICY.demonstratedStorageMaxBytes,
        sha256: finalBufHash,
        probe,
      },
      visualQc: {
        blackIntervals010: black010.length,
        blackIntervals005: black005.length,
        freezeIntervals: freezes.length,
        freezeDetails: freezes,
      },
      audioQc: {
        strictAudioPass,
        ambienceTrackId: preparedMix.ambienceTrackId,
        musicDiversity: {
          trackCount: musicPlan.diversity.trackCount,
          cooldownViolations: musicPlan.diversity.cooldownViolations,
          minTrackReuseGapSeconds: musicPlan.diversity.minTrackReuseGapSeconds,
        },
        stemMeasurements: hybridResult.stemMeasurements ?? null,
        perceptualAudit: hybridResult.audioAudit ?? null,
        finalMp4Audibility: audioAudibility,
      },
    };

    await fs.writeFile(path.join(OUT_DIR, "fase11-cert-report.json"), JSON.stringify(report, null, 2));
    console.log("[fase11] FINAL REPORT:", JSON.stringify(report, null, 2));
  } finally {
    clearInterval(memTimer);
    await fs.rm(workDir, { recursive: true, force: true }).catch(() => {});
  }
}

main().catch((err) => {
  console.error("[fase11] FAILED:", err);
  process.exit(1);
});
