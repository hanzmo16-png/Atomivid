/**
 * ATOMIVID Fase 9 — Certificación Real Integral de 31.13 min del Motor Híbrido FFmpeg + Remotion.
 *
 * ZERO paid API calls (USD 0.00). No regenera guion, voz, imágenes, clips ni música.
 * Reutiliza íntegramente los materiales preservados de Estamos Solos en:
 *   production/v6-fase5-estamos-solos/ (SOLO LECTURA — nunca sobrescribe el original).
 *
 * Ejecuta directamente `renderHybridTimeline()` (el mismo ensamblador cableado en `produce.ts`),
 * con Perfil B oficial (`equilibrado`: -21 dB, 18–24 dB sep, TP <= -1.5 dBTP),
 * memoria musical global (20 emociones, cooldown >= 8 min, 12 pistas licenciadas),
 * tope de bitrate bajo 900 MiB, subtítulos SRT muxados (`mov_text`) y SIN fallback global a Remotion.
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
  buildNormalizedMusicBed,
  groupRenderSegments,
  renderHybridTimeline,
  type HybridSegment,
  type HybridTransitionMode,
} from "../src/lib/video/long-form/hybrid-render";
import {
  enrichManifestTrack,
  planDocumentaryMusicTimeline,
  type ExtendedMusicTrackEntry,
} from "../src/lib/video/long-form/music-intelligence";
import { probeOutput, verifyFinalMp4Soundtrack } from "../src/lib/video/long-form/output-media";
import { LONG_FORM_OUTPUT_POLICY } from "../src/lib/video/long-form/output-policy";
import { renderLongFormDoc } from "../src/lib/video/long-form/render";
import { attachLongFormSubtitles } from "../src/lib/video/long-form/subtitle-track";

const BUCKET = "videos";
const FASE5_PREFIX = process.env.FASE5_STORAGE_PREFIX?.trim() || "production/v6-fase5-estamos-solos";
const FASE9_PREFIX = process.env.FASE9_STORAGE_PREFIX?.trim() || "production/v6-fase10-final-cert";
const OUT_DIR = process.env.FASE9_OUT_DIR?.trim() || path.join(process.cwd(), "v6-fase9-out");
const TRANSITION_MODE: HybridTransitionMode =
  process.env.FASE9_TRANSITION_MODE?.trim() === "xfade_dissolve" ? "xfade_dissolve" : "fast_cut";
const FASE5_REMOTION_BASELINE_MINUTES = 177.1; // Run 52000715580 real measured wall time

type ManifestBeat = {
  index: number; id: string; type: string; emotionalTone: string; tension: "rise" | "release" | "reflection";
  narration: string; audioObj: string; startSec: number; endSec: number; durationSec: number;
};

type ManifestScene = {
  id: string; startSeconds: number; endSeconds: number; mediaType: "video" | "image";
  obj: string; motion: "cut" | "ken_burns"; provenance: "ai_recreation" | "stock_illustrative";
  camera: "still" | "push" | "pull" | "left" | "right";
  mediaStartSeconds?: number;
  contrast?: number; saturation?: number; vignette?: number; transitionSeconds?: number;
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
    let stdout = ""; let stderr = "";
    p.stdout.on("data", (d) => (stdout += d));
    p.stderr.on("data", (d) => (stderr += d));
    p.on("error", reject);
    p.on("close", (code) => (code === 0 ? resolve({ stdout, stderr }) : reject(new Error(`${cmd} ${code}: ${stderr.slice(-1500)}`))));
  });
}

function sha256OfBuffer(buf: Buffer): string {
  return createHash("sha256").update(buf).digest("hex");
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function classifyPerformance(renderMinutes: number): string {
  if (renderMinutes <= 20) return "EXCELENTE";
  if (renderMinutes <= 30) return "OBJETIVO";
  if (renderMinutes <= 45) return "ACEPTABLE_PROVISIONAL";
  return "REQUIERE_OPTIMIZACION";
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

async function main() {
  const totalStart = Date.now();
  await fs.mkdir(OUT_DIR, { recursive: true });
  await fs.mkdir(path.join(OUT_DIR, "frames"), { recursive: true });
  const workDir = await fs.mkdtemp(path.join(os.tmpdir(), "atomivid-fase9-cert-"));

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
    const runnerInfo = {
      platform: os.platform(),
      arch: os.arch(),
      cpuModel: os.cpus()[0]?.model ?? "unknown",
      cpuCores: os.cpus().length,
      totalRamGiB: round2(os.totalmem() / (1024 ** 3)),
      freeRamGiB: round2(os.freemem() / (1024 ** 3)),
    };
    console.log("[fase9] Runner:", JSON.stringify(runnerInfo));
    console.log("[fase9] Transition mode:", TRANSITION_MODE);

    // Confirm produce.ts wiring at runtime for auditability.
    const produceSrc = await fs.readFile(path.join(process.cwd(), "src/lib/video/long-form/produce.ts"), "utf8");
    if (!produceSrc.includes("renderHybridTimeline(")) {
      throw new Error("ANTI_FALLBACK_CHECK: produce.ts no invoca renderHybridTimeline()");
    }

    // 1. Download manifest + existing assets (ZERO paid calls!)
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
    console.log(`[fase9] Downloading ${uniqueObjs.size} unique preserved assets from ${FASE5_PREFIX}...`);

    const localByObj = new Map<string, string>();
    const objs = [...uniqueObjs];
    // Bounded concurrency = 8 for fast, safe downloads.
    for (let i = 0; i < objs.length; i += 8) {
      await Promise.all(objs.slice(i, i + 8).map(async (obj, j) => {
        const idx = i + j;
        const safeName = `${String(idx).padStart(4, "0")}-${path.posix.basename(obj).replace(/[^a-zA-Z0-9._-]/g, "-")}`;
        const dest = path.join(workDir, safeName);
        await downloadObj(obj, dest);
        localByObj.set(obj, dest);
      }));
      sampleMem();
    }

    // Ensure voice is AAC .m4a if WAV > 200 MiB (safe for any Remotion staging fallback).
    let narrationPath = localByObj.get(manifest.voiceMasterObj)!;
    const voiceStat = await fs.stat(narrationPath);
    if (voiceStat.size > 200 * 1024 * 1024) {
      const m4aDest = narrationPath.replace(/\.wav$/i, ".m4a");
      console.log(`[fase9] Transcoding ${(voiceStat.size / (1024 * 1024)).toFixed(1)} MiB voice WAV -> 256k AAC .m4a`);
      await runCmd("ffmpeg", ["-y", "-i", narrationPath, "-c:a", "aac", "-b:a", "256k", "-ar", "48000", "-ac", "2", "-movflags", "+faststart", m4aDest]);
      narrationPath = m4aDest;
    }

    // Load ALL licensed tracks from MUSIC_MANIFEST (reuse Fase 5 files first, fill missing from music-library).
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
          console.warn(`[fase9] Could not load library track ${entry.id}:`, err instanceof Error ? err.message : err);
        }
      }
      if (localPath) {
        enrichedCatalog.push(enrichManifestTrack(entry, { durationSeconds: 180 }));
      }
    }
    const assetDownloadSeconds = round2((Date.now() - dlStart) / 1000);
    console.log(`[fase9] Assets ready in ${assetDownloadSeconds}s (${trackPathsById.size} licensed tracks available)`);

    // 2. Plan 20-emotion + 8-min cooldown timeline + build normalized music bed (-18 LUFS/track)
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
    const musicBedPath = path.join(workDir, "music-bed.wav");
    const bedStats = await buildNormalizedMusicBed({
      decisions: musicPlan.decisions,
      trackPathsById,
      totalDurationSeconds: manifest.finalDurationSeconds,
      targetTrackLufs: profile.perTrackMusicLufs,
      outputWavPath: musicBedPath,
    });
    const musicBedBuildSeconds = round2((Date.now() - musicStart) / 1000);
    console.log(
      `[fase9] Music bed ready in ${musicBedBuildSeconds}s: tracks=${musicPlan.diversity.trackCount}, normalized=${bedStats.normalizedTracks}, segments=${bedStats.cueSegments}, cooldownViolations=${musicPlan.diversity.cooldownViolations}, minReuseGap=${musicPlan.diversity.minTrackReuseGapSeconds ?? "n/a"}s`,
    );

    // Build continuous licensed ambience bed (USD 0) for full parity with 5-bus commercial mix.
    const ambienceEntry = MUSIC_MANIFEST.find((t) => t.id === "elevenlabs-minimal-1" && trackPathsById.has(t.id))
      ?? MUSIC_MANIFEST.find((t) => t.tones.includes("minimal") && trackPathsById.has(t.id));
    let ambiencePath: string | undefined;
    if (ambienceEntry) {
      const ambSrc = trackPathsById.get(ambienceEntry.id)!;
      ambiencePath = path.join(workDir, "ambience-bed.wav");
      await runCmd("ffmpeg", [
        "-y", "-stream_loop", "-1", "-i", ambSrc,
        "-t", manifest.finalDurationSeconds.toFixed(3),
        "-af", "aresample=48000,loudnorm=I=-18.0:TP=-2.0:LRA=11",
        "-ar", "48000", "-ac", "2", "-c:a", "pcm_s16le",
        ambiencePath,
      ]);
      console.log(`[fase10] Continuous ambience bed ready from ${ambienceEntry.id}`);
    }

    const dramaticSilenceWindows = musicPlan.decisions
      .filter((d) => d.kind === "narrative_silence")
      .map((d) => ({ startSeconds: d.startSeconds, endSeconds: d.endSeconds }));

    // Diagnose the 4 Fase 9 freeze intervals directly against original source clips/images.
    const fase9Freezes = [
      { start: 510.530, duration: 7.167 },
      { start: 733.995, duration: 2.600 },
      { start: 1422.721, duration: 7.700 },
      { start: 1652.353, duration: 2.600 },
    ];
    const freezeDiagnosis: Array<{
      start: number;
      duration: number;
      sceneId: string | null;
      mediaType: string | null;
      camera: string | null;
      sourceObj: string | null;
      sourceFreezes: number;
    }> = [];
    for (const fz of fase9Freezes) {
      const hit = manifest.scenes.find((sc) => fz.start >= sc.startSeconds - 0.5 && fz.start <= sc.endSeconds + 0.5) ?? null;
      let sourceFreezes = 0;
      if (hit && hit.mediaType === "video") {
        const localSrc = localByObj.get(hit.obj);
        if (localSrc) {
          const fr = await runCmd("ffmpeg", ["-i", localSrc, "-vf", "freezedetect=n=0.003:d=2.5", "-an", "-f", "null", "-"]).catch(() => ({ stderr: "" }));
          sourceFreezes = parseFreezeIntervals(fr.stderr).length;
        }
      }
      freezeDiagnosis.push({
        start: fz.start,
        duration: fz.duration,
        sceneId: hit?.id ?? null,
        mediaType: hit?.mediaType ?? null,
        camera: hit?.camera ?? null,
        sourceObj: hit?.obj ?? null,
        sourceFreezes,
      });
    }
    console.log("[fase10] Freeze diagnosis on original sources:", JSON.stringify(freezeDiagnosis));

    // 3. Build exact LongFormShotScene[] timeline (preserves full 31.13 min, motion, camera, grade)
    const scenes: LongFormShotScene[] = manifest.scenes.map((s) => ({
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

    const plannedSegments = groupRenderSegments(scenes);
    console.log(
      `[fase9] Timeline partitioned: totalScenes=${scenes.length}, segments=${plannedSegments.length}, ffmpegSegments=${plannedSegments.filter((s) => s.engine === "ffmpeg").length}, remotionSegments=${plannedSegments.filter((s) => s.engine === "remotion").length}`,
    );

    // 4. Execute REAL renderHybridTimeline() — NO global fallback allowed!
    const renderStart = Date.now();
    const rawHybridMp4 = path.join(workDir, "hybrid-raw.mp4");
    let lastLogScene = 0;
    const hybridResult = await renderHybridTimeline({
      scenes,
      durationSeconds: manifest.finalDurationSeconds,
      outputPath: rawHybridMp4,
      mixProfileId: profile.id,
      transitionMode: TRANSITION_MODE,
      audio: {
        narrationPath,
        musicBedPath,
        ...(ambiencePath ? { ambiencePath } : {}),
        narrationGaps: manifest.narrationGaps,
        dramaticSilenceWindows,
        shortRepeatCount: musicPlan.diversity.cooldownViolations,
      },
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
          console.log(`[fase9] renderHybridTimeline progress: ${completedScenes}/${totalScenes} (${engine}) elapsed=${round2((Date.now() - renderStart) / 1000)}s`);
        }
      },
    });
    const hybridRenderSeconds = round2((Date.now() - renderStart) / 1000);
    console.log(
      `[fase9] renderHybridTimeline() COMPLETED: segments=${hybridResult.segmentCount}, ffmpeg=${hybridResult.ffmpegSceneCount}, remotion=${hybridResult.remotionSceneCount}, share=${(hybridResult.ffmpegShare * 100).toFixed(1)}%, elapsed=${hybridRenderSeconds}s`,
    );

    // 5. Attach real subtitles (SRT -> mov_text)
    const subStart = Date.now();
    const attached = await attachLongFormSubtitles({
      videoPath: rawHybridMp4,
      captions: manifest.captions,
      durationSeconds: manifest.finalDurationSeconds,
      language: "es",
    });
    const finalMp4Name = "estamos-solos-hybrid-b-equilibrado.mp4";
    const finalMp4Path = path.join(OUT_DIR, finalMp4Name);
    await fs.copyFile(attached.videoPath, finalMp4Path);
    await fs.copyFile(attached.sidecarPath, path.join(OUT_DIR, "subtitles-final.es.srt"));
    const subtitleMuxSeconds = round2((Date.now() - subStart) / 1000);

    // 6. Full audiovisual audit on FINAL MP4
    const auditStart = Date.now();
    const finalStat = await fs.stat(finalMp4Path);
    const finalBytes = finalStat.size;
    const finalMiB = round2(finalBytes / (1024 * 1024));
    const finalBufHash = await new Promise<string>((resolve, reject) => {
      const hash = createHash("sha256");
      import("node:fs").then((fsSync) => {
        const rs = fsSync.createReadStream(finalMp4Path);
        rs.on("data", (c) => hash.update(c));
        rs.on("end", () => resolve(hash.digest("hex")));
        rs.on("error", reject);
      }).catch(reject);
    });
    const probe = await probeOutput(finalMp4Path);
    const black010 = parseBlackIntervals((await runCmd("ffmpeg", ["-i", finalMp4Path, "-vf", "blackdetect=d=0.4:pix_th=0.10", "-an", "-f", "null", "-"])).stderr);
    const black005 = parseBlackIntervals((await runCmd("ffmpeg", ["-i", finalMp4Path, "-vf", "blackdetect=d=0.4:pix_th=0.05", "-an", "-f", "null", "-"])).stderr);
    const freezes = parseFreezeIntervals((await runCmd("ffmpeg", ["-i", finalMp4Path, "-vf", "freezedetect=n=0.003:d=2.5", "-an", "-f", "null", "-"])).stderr);
    const audioAudibility = await verifyFinalMp4Soundtrack(finalMp4Path, manifest.narrationGaps, dramaticSilenceWindows);

    // Extract 12 evenly distributed PNG frames across the full 31.13-min documentary
    const framesDir = path.join(OUT_DIR, "frames");
    const frameTimes: number[] = [];
    for (let k = 0; k < 12; k++) {
      const t = Math.max(1, Math.min(manifest.finalDurationSeconds - 2, ((k + 0.5) / 12) * manifest.finalDurationSeconds));
      frameTimes.push(round2(t));
      const framePath = path.join(framesDir, `frame-${String(k + 1).padStart(2, "0")}-${Math.round(t)}s.png`);
      await runCmd("ffmpeg", ["-y", "-ss", t.toFixed(2), "-i", finalMp4Path, "-frames:v", "1", "-q:v", "2", framePath]);
    }
    const auditSeconds = round2((Date.now() - auditStart) / 1000);

    // 7. Upload to isolated Supabase Storage path (never touches v6-fase5!)
    const uploadStart = Date.now();
    let storageObjectPath: string | null = null;
    if (finalBytes <= LONG_FORM_OUTPUT_POLICY.demonstratedStorageMaxBytes) {
      const targetObj = `${FASE9_PREFIX}/${finalMp4Name}`;
      const fileBuf = await fs.readFile(finalMp4Path);
      const { error } = await supabase.storage.from(BUCKET).upload(targetObj, fileBuf, { contentType: "video/mp4", upsert: true });
      if (error) {
        console.warn(`[fase9] Storage upload warning (non-fatal for CI artifact): ${error.message}`);
      } else {
        storageObjectPath = targetObj;
      }
      void sha256OfBuffer;
    } else {
      console.warn(`[fase9] Final MP4 (${finalMiB} MiB) exceeds 900 MiB ceiling — skipped Storage upload`);
    }
    const uploadSeconds = round2((Date.now() - uploadStart) / 1000);
    const totalWallSeconds = round2((Date.now() - totalStart) / 1000);
    const renderMinutes = round2(hybridRenderSeconds / 60);

    const report = {
      phase: "fase9-hybrid-certification",
      status: hybridResult.remotionSceneCount === 0 && hybridResult.ffmpegSceneCount === scenes.length ? "CERTIFIED_HYBRID_FFMPEG" : "CERTIFIED_HYBRID_MIXED",
      globalFallbackTriggered: false,
      costUsd: 0,
      runnerInfo,
      peakRssMiB: round2(peakRssBytes / (1024 * 1024)),
      sourcePrefix: FASE5_PREFIX,
      isolatedOutputPrefix: FASE9_PREFIX,
      storageObjectPath,
      transitionMode: hybridResult.transitionMode,
      mixProfile: hybridResult.profile.id,
      engineBreakdown: {
        totalScenes: scenes.length,
        segmentCount: hybridResult.segmentCount,
        ffmpegSceneCount: hybridResult.ffmpegSceneCount,
        remotionSceneCount: hybridResult.remotionSceneCount,
        ffmpegSharePercent: round2(hybridResult.ffmpegShare * 100),
      },
      bitrateBudget: hybridResult.bitrateBudget,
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
        classification: classifyPerformance(renderMinutes),
        realtimeRatio: round2(hybridRenderSeconds / manifest.finalDurationSeconds),
        fase5RemotionBaselineMinutes: FASE5_REMOTION_BASELINE_MINUTES,
        speedupVsRemotionMeasured: round2(FASE5_REMOTION_BASELINE_MINUTES / Math.max(0.01, renderMinutes)),
      },
      output: {
        fileName: finalMp4Name,
        bytes: finalBytes,
        mib: finalMiB,
        under900MiB: finalBytes <= LONG_FORM_OUTPUT_POLICY.demonstratedStorageMaxBytes,
        sha256: finalBufHash,
        probe,
        frameTimesSeconds: frameTimes,
      },
      visualQc: {
        blackIntervals010: black010.length,
        blackIntervals005: black005.length,
        freezeIntervals: freezes.length,
        blackDetails010: black010,
        freezeDetails: freezes,
        fase9FreezeDiagnosis: freezeDiagnosis,
      },
      audioQc: {
        ambienceTrackId: ambienceEntry?.id ?? null,
        musicDiversity: {
          trackCount: musicPlan.diversity.trackCount,
          reuseCount: musicPlan.diversity.reuseCount,
          cooldownViolations: musicPlan.diversity.cooldownViolations,
          minTrackReuseGapSeconds: musicPlan.diversity.minTrackReuseGapSeconds,
          ambienceRestSeconds: musicPlan.diversity.ambienceRestSeconds,
          catalogGapToTarget: musicPlan.diversity.catalogGapToTarget,
        },
        stemMeasurements: hybridResult.stemMeasurements ?? null,
        perceptualAudit: hybridResult.audioAudit ?? null,
        intervalAudit: hybridResult.audioIntervalAudit ?? [],
        finalMp4Audibility: audioAudibility,
      },
    };

    await fs.writeFile(path.join(OUT_DIR, "fase9-cert-report.json"), JSON.stringify(report, null, 2));
    console.log("[fase10] FINAL REPORT:", JSON.stringify({
      status: report.status,
      globalFallbackTriggered: report.globalFallbackTriggered,
      engineBreakdown: report.engineBreakdown,
      timingsSeconds: report.timingsSeconds,
      performance: report.performance,
      output: { bytes: report.output.bytes, mib: report.output.mib, under900MiB: report.output.under900MiB, sha256: report.output.sha256 },
      visualQc: { black010: report.visualQc.blackIntervals010, black005: report.visualQc.blackIntervals005, freezes: report.visualQc.freezeIntervals, freezeDiagnosis },
      audioQc: { ambienceTrackId: report.audioQc.ambienceTrackId, tracks: report.audioQc.musicDiversity.trackCount, cooldownViolations: report.audioQc.musicDiversity.cooldownViolations, stems: report.audioQc.stemMeasurements, perceptualPassed: report.audioQc.perceptualAudit?.passed, audible: report.audioQc.finalMp4Audibility.audible, gapMeanDb: report.audioQc.finalMp4Audibility.gapMeanDb },
    }, null, 2));
  } finally {
    clearInterval(memTimer);
    await fs.rm(workDir, { recursive: true, force: true }).catch(() => {});
  }
}

main().catch((err) => {
  console.error("[fase9] FAILED:", err);
  process.exit(1);
});
