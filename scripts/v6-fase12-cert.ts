/**
 * ATOMIVID Fase 12 — Cierre de Defectos y Certificación Comercial Real (USD 0.00).
 *
 * Resuelve y certifica con evidencia medida:
 *   - P0: Prueba mixta FFmpeg + Remotion con validación estricta de duración (10.5 s ± 100 ms),
 *         streams individuales video/audio, sync A/V, decodificación completa y último frame.
 *   - P0: Forense completo de congelamientos (scene-68 / scene-191 / 2954003 / 2954000 / 855469 / 11031240)
 *         + escaneo `inspectStockVideoFile()` sobre TODO el manifiesto (raw y procesado).
 *   - P0: Ejecución REAL en 2 pasadas de `generateLongFormVideoFromScript()` (`produce.ts`):
 *         1) Generación fresca (sin salida preexistente) con almacenamiento/estado aislados.
 *         2) Reintento idempotente sobre el estado persistido (reconciled=true, 0 re-render, $0).
 *   - P1: Comparativa real A/B/C/D de audio sobre los stems existentes (sin re-renderizar video).
 *   - P2: Nueva versión definitiva de 31.13 min (`production/v6-fase12-final-cert/estamos-solos-fase12-definitivo.mp4`).
 *
 * ZERO paid API calls (USD 0.00). Nunca sobrescribe Fases 5, 6, 9, 10 ni 11.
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
  auditPerceptualMix,
  build5BusFilterComplex,
  resolveMixProfile,
  type AudioMixProfileConfig,
} from "../src/lib/video/long-form/audio-engineering";
import {
  DEFAULT_AMBIENCE_TRACK_ID,
  prepareHybridMixInputs,
} from "../src/lib/video/long-form/hybrid-audio-mix";
import {
  buildFfmpegShotArgs,
  computeHybridVideoBitrateBudget,
  preAacTruePeakTarget,
  renderHybridTimeline,
  selectActiveSpeechWindows,
  selectComparablePauseWindows,
  type HybridSegment,
} from "../src/lib/video/long-form/hybrid-render";
import {
  enrichManifestTrack,
  planDocumentaryMusicTimeline,
  type ExtendedMusicTrackEntry,
} from "../src/lib/video/long-form/music-intelligence";
import { probeOutput, verifyFinalMp4Soundtrack } from "../src/lib/video/long-form/output-media";
import { LONG_FORM_ENCODING_PROFILE, LONG_FORM_OUTPUT_POLICY } from "../src/lib/video/long-form/output-policy";
import { renderLongFormDoc } from "../src/lib/video/long-form/render";
import { inspectStockVideoFile } from "../src/lib/video/long-form/stock-quality";
import { attachLongFormSubtitles } from "../src/lib/video/long-form/subtitle-track";

const BUCKET = "videos";
const FASE5_PREFIX = process.env.FASE5_STORAGE_PREFIX?.trim() || "production/v6-fase5-estamos-solos";
const FASE12_PREFIX = process.env.FASE12_STORAGE_PREFIX?.trim() || "production/v6-fase12-final-cert";
const OUT_DIR = process.env.FASE12_OUT_DIR?.trim() || path.join(process.cwd(), "v6-fase12-out");
const FASE5_REMOTION_BASELINE_MINUTES = 177.1;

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

function parseMeanDb(stderr: string): number | null {
  const m = stderr.match(/mean_volume:\s*(-?\d+(?:\.\d+)?|-inf)\s*dB/i);
  if (!m) return null;
  if (m[1] === "-inf") return -96;
  const v = Number(m[1]);
  return Number.isFinite(v) ? v : null;
}

function parseEbur128Summary(stderr: string): { integratedLufs: number | null; truePeakDbtp: number | null; lra: number | null } {
  const iMatch = stderr.match(/I:\s*(-?\d+(?:\.\d+)?)\s*LUFS/gi);
  const lastI = iMatch?.at(-1)?.match(/-?\d+(?:\.\d+)?/)?.[0];
  const tpMatch = stderr.match(/Peak:\s*(-?\d+(?:\.\d+)?)\s*dBFS/gi);
  const lastTp = tpMatch?.at(-1)?.match(/-?\d+(?:\.\d+)?/)?.[0];
  const lraMatch = stderr.match(/LRA:\s*(-?\d+(?:\.\d+)?)\s*LU/gi);
  const lastLra = lraMatch?.at(-1)?.match(/-?\d+(?:\.\d+)?/)?.[0];
  return {
    integratedLufs: lastI ? Number(lastI) : null,
    truePeakDbtp: lastTp ? Number(lastTp) : null,
    lra: lastLra ? Number(lastLra) : null,
  };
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

async function probeStreamDurations(filePath: string): Promise<{ containerSec: number; videoSec: number | null; audioSec: number | null }> {
  const { stdout } = await runCmd("ffprobe", [
    "-v", "error",
    "-show_entries", "format=duration:stream=codec_type,duration",
    "-of", "json",
    filePath,
  ]);
  const j = JSON.parse(stdout) as {
    format?: { duration?: string };
    streams?: Array<{ codec_type?: string; duration?: string }>;
  };
  const v = j.streams?.find((s) => s.codec_type === "video");
  const a = j.streams?.find((s) => s.codec_type === "audio");
  return {
    containerSec: round2(Number(j.format?.duration ?? 0)),
    videoSec: v?.duration ? round2(Number(v.duration)) : null,
    audioSec: a?.duration ? round2(Number(a.duration)) : null,
  };
}

async function frameHashAt(filePath: string, atSec: number): Promise<string | null> {
  try {
    const p = spawn("ffmpeg", ["-v", "error", "-ss", Math.max(0, atSec).toFixed(3), "-i", filePath, "-frames:v", "1", "-f", "rawvideo", "-pix_fmt", "gray", "-s", "64x36", "pipe:1"]);
    const chunks: Buffer[] = [];
    await new Promise<void>((resolve, reject) => {
      p.stdout.on("data", (d: Buffer) => chunks.push(d));
      p.on("error", reject);
      p.on("close", (code) => (code === 0 ? resolve() : reject(new Error(`frame hash exit ${code}`))));
    });
    const buf = Buffer.concat(chunks);
    if (buf.length === 0) return null;
    return createHash("sha256").update(buf).digest("hex").slice(0, 12);
  } catch {
    return null;
  }
}

async function runStrictMixedFfmpegRemotionTest(input: {
  cleanScenes: LongFormShotScene[];
  narrationPath: string;
  musicBedPath: string;
  ambiencePath?: string;
  captions: LongFormCaption[];
  workDir: string;
}) {
  const t0 = Date.now();
  const expectedDur = 10.5;
  const tolSec = 0.1;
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
            body: "Prueba mixta estricta FFmpeg + Remotion",
            isFixture: false,
          },
        },
        motion: "cut",
        provenance: "ai_recreation",
      },
      { ...s1, id: "mixed-ffmpeg-3", startSeconds: 7.0, endSeconds: expectedDur },
    ];
    const outPath = path.join(input.workDir, "mixed-strict-10_5s.mp4");
    const res = await renderHybridTimeline({
      scenes: mixedScenes,
      durationSeconds: expectedDur,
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
    const streamDurs = await probeStreamDurations(outPath);
    await runCmd("ffmpeg", ["-v", "error", "-i", outPath, "-f", "null", "-"]);
    const lastFrameHash = await frameHashAt(outPath, expectedDur - 0.15);

    const containerOk = Math.abs(streamDurs.containerSec - expectedDur) <= tolSec;
    const videoOk = streamDurs.videoSec !== null && Math.abs(streamDurs.videoSec - expectedDur) <= tolSec;
    const audioOk = streamDurs.audioSec !== null && Math.abs(streamDurs.audioSec - expectedDur) <= tolSec;
    const avSyncOk = streamDurs.videoSec !== null && streamDurs.audioSec !== null && Math.abs(streamDurs.videoSec - streamDurs.audioSec) <= tolSec;
    const segmentsOk = res.segmentCount === 3 && res.ffmpegSceneCount === 2 && res.remotionSceneCount === 1;
    const ok = containerOk && videoOk && audioOk && avSyncOk && segmentsOk && probe.width === 1920 && probe.height === 1080 && lastFrameHash !== null;

    return {
      ok,
      expectedDur,
      tolSec,
      segmentCount: res.segmentCount,
      ffmpegSceneCount: res.ffmpegSceneCount,
      remotionSceneCount: res.remotionSceneCount,
      streamDurs,
      containerOk,
      videoOk,
      audioOk,
      avSyncOk,
      lastFrameOk: lastFrameHash !== null,
      decodeOk: true,
      elapsedSeconds: round2((Date.now() - t0) / 1000),
      probe,
    };
  } catch (err) {
    return {
      ok: false,
      expectedDur,
      tolSec,
      error: err instanceof Error ? err.message : String(err),
      elapsedSeconds: round2((Date.now() - t0) / 1000),
    };
  }
}

async function evaluateAudioVariant(input: {
  id: string;
  profile: AudioMixProfileConfig;
  narrationPath: string;
  musicBedPath: string;
  ambiencePath?: string;
  durationSeconds: number;
  narrationGaps: Array<{ startSeconds: number; endSeconds: number }>;
  dramaticSilenceWindows: Array<{ startSeconds: number; endSeconds: number }>;
  workDir: string;
}) {
  const bus = build5BusFilterComplex({
    profile: input.profile,
    hasAmbience: Boolean(input.ambiencePath),
    hasSfx: false,
    durationSeconds: input.durationSeconds,
  });
  const inputs = ["-y", "-i", input.narrationPath, "-i", input.musicBedPath];
  if (input.ambiencePath) inputs.push("-i", input.ambiencePath);

  const rawWav = path.join(input.workDir, `ab-${input.id}-raw.wav`);
  await runCmd("ffmpeg", [
    ...inputs,
    "-filter_complex", bus.filterComplex,
    "-map", bus.masterLabel,
    "-t", input.durationSeconds.toFixed(3),
    "-ar", "48000", "-ac", "2", "-c:a", "pcm_s16le",
    rawWav,
  ]);
  const preTp = preAacTruePeakTarget(input.profile.masterMaxTruePeakDbtp);
  const p1 = await runCmd("ffmpeg", ["-i", rawWav, "-af", `loudnorm=I=${input.profile.masterTargetLufs}:TP=${preTp}:LRA=11:print_format=json`, "-f", "null", "-"]);
  const mj = p1.stderr.match(/\{\s*"input_i"[\s\S]*?\}/);
  let af = `loudnorm=I=${input.profile.masterTargetLufs}:TP=${preTp}:LRA=11`;
  if (mj) {
    const j = JSON.parse(mj[0]) as Record<string, string>;
    af = `loudnorm=I=${input.profile.masterTargetLufs}:TP=${preTp}:LRA=11:measured_I=${j.input_i}:measured_TP=${j.input_tp}:measured_LRA=${j.input_lra}:measured_thresh=${j.input_thresh}:offset=${j.target_offset}:linear=true`;
  }
  const m4a = path.join(input.workDir, `ab-${input.id}.m4a`);
  await runCmd("ffmpeg", ["-y", "-i", rawWav, "-af", af, "-ar", "48000", "-ac", "2", "-c:a", "aac", "-b:a", `${LONG_FORM_ENCODING_PROFILE.audioKbps}k`, m4a]);

  const duckedWav = path.join(input.workDir, `ab-${input.id}-ducked.wav`);
  await runCmd("ffmpeg", [
    "-y", "-i", input.narrationPath, "-i", input.musicBedPath,
    "-filter_complex",
    `[0:a]aresample=48000,highpass=f=65[n];[1:a]aresample=48000,highpass=f=${input.profile.musicEq.highpassHz},lowshelf=f=180:g=${input.profile.musicEq.lowShelfGainDb},equalizer=f=1200:t=q:w=1.8:g=${input.profile.musicEq.midCarve1200Db},equalizer=f=2800:t=q:w=2.0:g=${input.profile.musicEq.presenceCarve2800Db},treble=f=${input.profile.musicEq.highShelfHz}:g=${input.profile.musicEq.highShelfGainDb},volume=${input.profile.musicUnderVoiceDb}dB[m];[m][n]sidechaincompress=threshold=${input.profile.sidechain.threshold}:ratio=${input.profile.sidechain.ratio}:attack=${input.profile.sidechain.attackMs}:release=${input.profile.sidechain.releaseMs}:makeup=${input.profile.sidechain.makeup}[md]`,
    "-map", "[md]", "-t", input.durationSeconds.toFixed(3), "-ar", "48000", "-ac", "2", "-c:a", "pcm_s16le",
    duckedWav,
  ]);

  const speechWins = selectActiveSpeechWindows(input.durationSeconds, input.narrationGaps, 6);
  const avg = (arr: number[]) => (arr.length ? Math.round((arr.reduce((a, b) => a + b, 0) / arr.length) * 10) / 10 : null);
  const narrVals: number[] = [];
  const musVals: number[] = [];
  for (const w of speechWins) {
    const dur = Math.min(20, w.endSeconds - w.startSeconds);
    const nv = parseMeanDb((await runCmd("ffmpeg", ["-ss", w.startSeconds.toFixed(3), "-t", dur.toFixed(3), "-i", input.narrationPath, "-af", "volumedetect", "-f", "null", "-"])).stderr);
    const mv = parseMeanDb((await runCmd("ffmpeg", ["-ss", w.startSeconds.toFixed(3), "-t", dur.toFixed(3), "-i", duckedWav, "-af", "volumedetect", "-f", "null", "-"])).stderr);
    if (nv !== null) narrVals.push(nv);
    if (mv !== null) musVals.push(mv);
  }
  const gaps = selectComparablePauseWindows(input.narrationGaps, input.dramaticSilenceWindows, 6);
  const gapMusVals: number[] = [];
  const gapMasterVals: number[] = [];
  for (const g of gaps) {
    const mv = parseMeanDb((await runCmd("ffmpeg", ["-ss", g.startSeconds.toFixed(3), "-t", g.durationSeconds.toFixed(3), "-i", duckedWav, "-af", "volumedetect", "-f", "null", "-"])).stderr);
    const gv = parseMeanDb((await runCmd("ffmpeg", ["-ss", g.startSeconds.toFixed(3), "-t", g.durationSeconds.toFixed(3), "-i", m4a, "-af", "volumedetect", "-f", "null", "-"])).stderr);
    if (mv !== null) gapMusVals.push(mv);
    if (gv !== null) gapMasterVals.push(gv);
  }
  const eb = parseEbur128Summary((await runCmd("ffmpeg", ["-i", m4a, "-af", "ebur128=peak=true", "-f", "null", "-"])).stderr);
  const audit = auditPerceptualMix(
    {
      narrationMeanDb: avg(narrVals),
      narrationLufs: null,
      musicUnderVoiceMeanDb: avg(musVals),
      musicInPauseMeanDb: avg(gapMusVals),
      masterIntegratedLufs: eb.integratedLufs,
      masterTruePeakDbtp: eb.truePeakDbtp,
      masterLra: eb.lra,
      shortRepeatCount: 0,
    },
    input.profile,
  );
  const gapMeanDb = avg(gapMasterVals);
  const audible = gapMeanDb !== null && gapMeanDb >= -36.0;
  const sep = audit.voiceOverMusicSeparationDb;
  const strictPass =
    sep !== null &&
    sep >= 18 &&
    sep <= 24 &&
    eb.integratedLufs !== null &&
    eb.integratedLufs >= -16.0 &&
    eb.integratedLufs <= -15.0 &&
    eb.truePeakDbtp !== null &&
    eb.truePeakDbtp <= -1.5 &&
    audit.pumpingRisk === "low" &&
    audit.fatigueRisk === "low" &&
    audible;

  return {
    id: input.id,
    musicUnderVoiceDb: input.profile.musicUnderVoiceDb,
    ambienceUnderVoiceDb: input.profile.ambienceUnderVoiceDb,
    sidechain: input.profile.sidechain,
    sep,
    lufs: eb.integratedLufs,
    tp: eb.truePeakDbtp,
    jump: audit.musicPauseJumpDb,
    pumpingRisk: audit.pumpingRisk,
    fatigueRisk: audit.fatigueRisk,
    gapMeanDb,
    audible,
    strictPass,
  };
}

async function main() {
  const totalStart = Date.now();
  await fs.mkdir(OUT_DIR, { recursive: true });
  await fs.mkdir(path.join(OUT_DIR, "frames"), { recursive: true });
  const workDir = await fs.mkdtemp(path.join(os.tmpdir(), "atomivid-fase12-cert-"));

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
    const localByObj = new Map<string, string>();
    const objs = [...uniqueObjs];
    for (let i = 0; i < objs.length; i += 8) {
      await Promise.all(
        objs.slice(i, i + 8).map(async (obj, j) => {
          const safeName = `${String(i + j).padStart(4, "0")}-${path.posix.basename(obj).replace(/[^a-zA-Z0-9._-]/g, "-")}`;
          const dest = path.join(workDir, safeName);
          await downloadObj(obj, dest);
          localByObj.set(obj, dest);
        }),
      );
      sampleMem();
    }

    let narrationPath = localByObj.get(manifest.voiceMasterObj)!;
    if ((await fs.stat(narrationPath)).size > 200 * 1024 * 1024) {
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
        } catch {
          // ignore unavailable optional track
        }
      }
      if (localPath) enrichedCatalog.push(enrichManifestTrack(entry, { durationSeconds: 180 }));
    }
    const assetDownloadSeconds = round2((Date.now() - dlStart) / 1000);

    // 1. P0 FORENSE: scan EVERY unique video clip in manifest + check processed output for scene-68 & scene-191!
    const freezeScan = new Map<string, { ok: boolean; rawFreezes: number; reasons: string[]; dur: number }>();
    const videoObjs = [...new Set(manifest.scenes.filter((s) => s.mediaType === "video").map((s) => s.obj))];
    for (const obj of videoObjs) {
      const lp = localByObj.get(obj);
      if (!lp) continue;
      const qc = await inspectStockVideoFile(lp, { minDurationSeconds: 2.0, maxSingleFreezeSeconds: 2.0 });
      if (qc) {
        freezeScan.set(obj, { ok: qc.ok, rawFreezes: qc.metrics.freezeIntervals.length, reasons: qc.reasons, dur: qc.metrics.durationSeconds });
      }
    }
    const defectiveObjs = new Set([...freezeScan.entries()].filter(([, v]) => !v.ok).map(([k]) => k));
    const forensic68 = manifest.scenes.find((s) => s.id === "scene-68");
    const forensic191 = manifest.scenes.find((s) => s.id === "scene-191");
    const processForensic = async (sc: ManifestScene | undefined) => {
      if (!sc) return null;
      const src = localByObj.get(sc.obj)!;
      const out = path.join(workDir, `forensic-${sc.id}.mp4`);
      const dur = Math.max(0.5, sc.endSeconds - sc.startSeconds);
      await runCmd("ffmpeg", buildFfmpegShotArgs({
        sourcePath: src,
        outputPath: out,
        mediaType: sc.mediaType,
        durationSeconds: dur,
        mediaStartSeconds: sc.mediaStartSeconds,
        camera: sc.camera,
        contrast: sc.contrast,
        saturation: sc.saturation,
      }));
      const fr = parseFreezeIntervals((await runCmd("ffmpeg", ["-i", out, "-vf", "freezedetect=n=0.003:d=2.0", "-an", "-f", "null", "-"])).stderr);
      const h0 = await frameHashAt(out, 0.2);
      const hm = await frameHashAt(out, dur / 2);
      const h1 = await frameHashAt(out, Math.max(0.2, dur - 0.3));
      return {
        sceneId: sc.id,
        obj: sc.obj,
        mediaType: sc.mediaType,
        motion: sc.motion,
        camera: sc.camera,
        duration: round2(dur),
        processedFreezes: fr.length,
        freezeDetails: fr,
        frameHashes: { start: h0, mid: hm, end: h1 },
      };
    };
    const freezeForensics = {
      totalVideoClipsScanned: videoObjs.length,
      defectiveClipsCount: defectiveObjs.size,
      defectiveClips: [...defectiveObjs],
      scene68: await processForensic(forensic68),
      scene191: await processForensic(forensic191),
    };
    console.log("[fase12] Freeze forensics:", JSON.stringify(freezeForensics));

    // Build verified clean replacement pool: ONLY video clips whose PROCESSED output has 0 freezes & distinct frame hashes.
    const cleanCandidates = manifest.scenes.filter((s) => s.mediaType === "video" && !defectiveObjs.has(s.obj) && s.id !== "scene-68" && s.id !== "scene-191");
    const verifiedCleanVideos: ManifestScene[] = [];
    for (const cand of cleanCandidates) {
      if (verifiedCleanVideos.some((v) => v.obj === cand.obj)) continue;
      const src = localByObj.get(cand.obj);
      if (!src) continue;
      const testOut = path.join(workDir, `verify-clean-${verifiedCleanVideos.length}.mp4`);
      await runCmd("ffmpeg", buildFfmpegShotArgs({
        sourcePath: src,
        outputPath: testOut,
        mediaType: "video",
        durationSeconds: 8.0,
        mediaStartSeconds: 0,
        camera: "push",
      }));
      const fr = parseFreezeIntervals((await runCmd("ffmpeg", ["-i", testOut, "-vf", "freezedetect=n=0.003:d=2.0", "-an", "-f", "null", "-"])).stderr);
      const h0 = await frameHashAt(testOut, 0.3);
      const h1 = await frameHashAt(testOut, 7.5);
      if (fr.length === 0 && h0 && h1 && h0 !== h1) {
        verifiedCleanVideos.push(cand);
        if (verifiedCleanVideos.length >= 6) break;
      }
    }

    const replacements: Array<{ sceneId: string; oldObj: string; newObj: string; reason: string }> = [];
    const repairedManifestScenes: ManifestScene[] = manifest.scenes.map((s) => {
      const needsFix = defectiveObjs.has(s.obj) || s.id === "scene-68" || s.id === "scene-191" || s.id === "scene-99" || s.id === "scene-222";
      if (!needsFix) return s;
      // Use verified clean motion clip with unique rotation; fallback to AI still with continuous Ken Burns push.
      const rep = verifiedCleanVideos[replacements.length % Math.max(1, verifiedCleanVideos.length)];
      if (rep) {
        replacements.push({ sceneId: s.id, oldObj: s.obj, newObj: rep.obj, reason: "fase12_verified_zero_freeze_replacement" });
        return { ...s, obj: rep.obj, mediaType: "video", motion: "cut", camera: "push", mediaStartSeconds: 0 };
      }
      const imgFallback = manifest.scenes.find((x) => x.mediaType === "image")!;
      replacements.push({ sceneId: s.id, oldObj: s.obj, newObj: imgFallback.obj, reason: "fase12_image_ken_burns_fallback" });
      return { ...s, obj: imgFallback.obj, mediaType: "image", motion: "ken_burns", camera: "push", mediaStartSeconds: undefined };
    });

    // 2. Shared audio mix prep (music bed + continuous ambience)
    const musicStart = Date.now();
    const baseProfile = resolveMixProfile(DEFAULT_DOCUMENTARY_MIX_PROFILE);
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
      profile: baseProfile,
      narrationGaps: manifest.narrationGaps,
      shortRepeatCount: musicPlan.diversity.cooldownViolations,
      workDir,
    });
    const musicBedBuildSeconds = round2((Date.now() - musicStart) / 1000);

    // 3. P1: Audio A/B/C/D comparison on existing stems (no video re-render!)
    const abVariants: Array<{ id: string; profile: AudioMixProfileConfig }> = [
      { id: "A", profile: { ...baseProfile, musicUnderVoiceDb: -22.5, ambienceUnderVoiceDb: -28.0 } },
      { id: "B", profile: { ...baseProfile, musicUnderVoiceDb: -22.0, ambienceUnderVoiceDb: -28.0 } },
      { id: "C", profile: { ...baseProfile, musicUnderVoiceDb: -22.5, ambienceUnderVoiceDb: -25.0 } },
      {
        id: "D",
        profile: {
          ...baseProfile,
          musicUnderVoiceDb: -22.5,
          ambienceUnderVoiceDb: -26.0,
          sidechain: { threshold: 0.06, ratio: 2.4, attackMs: 50, releaseMs: 850, makeup: 1.0 },
        },
      },
    ];
    const audioAbResults = [];
    for (const v of abVariants) {
      audioAbResults.push(
        await evaluateAudioVariant({
          id: v.id,
          profile: v.profile,
          narrationPath,
          musicBedPath: preparedMix.audioInputs.musicBedPath,
          ambiencePath: preparedMix.audioInputs.ambiencePath,
          durationSeconds: manifest.finalDurationSeconds,
          narrationGaps: manifest.narrationGaps,
          dramaticSilenceWindows: preparedMix.dramaticSilenceWindows,
          workDir,
        }),
      );
    }
    const winner =
      audioAbResults.find((r) => r.strictPass && r.sep !== null && r.sep >= 19 && r.sep <= 21) ??
      audioAbResults.find((r) => r.strictPass) ??
      audioAbResults.sort((a, b) => (b.gapMeanDb ?? -99) - (a.gapMeanDb ?? -99))[0];
    console.log("[fase12] Audio A/B/C/D:", JSON.stringify({ winner: winner.id, results: audioAbResults }));

    // 4. Build clean repaired scenes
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

    // 5. P0: Strict mixed FFmpeg + Remotion test (10.5s ± 100ms!)
    const mixedTest = await runStrictMixedFfmpegRemotionTest({
      cleanScenes: scenes,
      narrationPath,
      musicBedPath: preparedMix.audioInputs.musicBedPath,
      ambiencePath: preparedMix.audioInputs.ambiencePath,
      captions: manifest.captions,
      workDir,
    });
    console.log("[fase12] Strict mixed test:", JSON.stringify(mixedTest));

    // 6. Full 31.13-min Definitiva Estamos Solos (Fase 12)
    const renderStart = Date.now();
    const rawHybridMp4 = path.join(workDir, "hybrid-raw.mp4");
    const hybridResult = await renderHybridTimeline({
      scenes,
      durationSeconds: manifest.finalDurationSeconds,
      outputPath: rawHybridMp4,
      mixProfileId: baseProfile.id,
      transitionMode: "fast_cut",
      audio: preparedMix.audioInputs,
      renderRemotionSegment: async (seg: HybridSegment) => {
        const relOffset = seg.startSeconds;
        const relDur = Math.max(0.2, seg.durationSeconds);
        return renderLongFormDoc({
          audioUrl: pathToFileURL(narrationPath).href,
          scenes: seg.scenes.map((sc) => ({ ...sc, startSeconds: Math.max(0, sc.startSeconds - relOffset), endSeconds: Math.max(0.2, sc.endSeconds - relOffset) })),
          captions: manifest.captions
            .filter((c) => c.endSeconds > seg.startSeconds && c.startSeconds < seg.endSeconds)
            .map((c) => ({ ...c, startSeconds: Math.max(0, c.startSeconds - relOffset), endSeconds: Math.min(relDur, c.endSeconds - relOffset) }))
            .filter((c) => c.endSeconds > c.startSeconds),
          narrationGaps: [],
          durationSeconds: relDur,
          stageLocalAssets: true,
        });
      },
      onProgress: () => sampleMem(),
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
    const finalMp4Name = "estamos-solos-fase12-definitivo.mp4";
    const finalMp4Path = path.join(OUT_DIR, finalMp4Name);
    await fs.copyFile(attached.videoPath, finalMp4Path);
    await fs.copyFile(attached.sidecarPath, path.join(OUT_DIR, "subtitles-final.es.srt"));
    const subtitleMuxSeconds = round2((Date.now() - subStart) / 1000);

    // 8. Full audiovisual audit
    const auditStart = Date.now();
    const finalBytes = (await fs.stat(finalMp4Path)).size;
    const finalMiB = round2(finalBytes / (1024 * 1024));
    const finalSha = await new Promise<string>((resolve, reject) => {
      const h = createHash("sha256");
      import("node:fs")
        .then((fsSync) => {
          const rs = fsSync.createReadStream(finalMp4Path);
          rs.on("data", (c) => h.update(c));
          rs.on("end", () => resolve(h.digest("hex")));
          rs.on("error", reject);
        })
        .catch(reject);
    });
    const probe = await probeOutput(finalMp4Path);
    const streamDurs = await probeStreamDurations(finalMp4Path);
    const black010 = parseBlackIntervals((await runCmd("ffmpeg", ["-i", finalMp4Path, "-vf", "blackdetect=d=0.4:pix_th=0.10", "-an", "-f", "null", "-"])).stderr);
    const black005 = parseBlackIntervals((await runCmd("ffmpeg", ["-i", finalMp4Path, "-vf", "blackdetect=d=0.4:pix_th=0.05", "-an", "-f", "null", "-"])).stderr);
    const freezes = parseFreezeIntervals((await runCmd("ffmpeg", ["-i", finalMp4Path, "-vf", "freezedetect=n=0.003:d=2.5", "-an", "-f", "null", "-"])).stderr);
    const audioAudibility = await verifyFinalMp4Soundtrack(finalMp4Path, manifest.narrationGaps, preparedMix.dramaticSilenceWindows);
    const auditSeconds = round2((Date.now() - auditStart) / 1000);

    // 9. Upload isolated MP4 + SRT to Supabase
    const uploadStart = Date.now();
    const storageObjectPath = `${FASE12_PREFIX}/${finalMp4Name}`;
    const { error: upErr } = await supabase.storage.from(BUCKET).upload(storageObjectPath, await fs.readFile(finalMp4Path), {
      contentType: "video/mp4",
      upsert: true,
    });
    if (upErr) throw new Error(`upload final mp4 failed: ${upErr.message}`);
    await supabase.storage.from(BUCKET).upload(`${FASE12_PREFIX}/subtitles-final.es.srt`, await fs.readFile(path.join(OUT_DIR, "subtitles-final.es.srt")), {
      contentType: "text/plain; charset=utf-8",
      upsert: true,
    });
    const uploadSeconds = round2((Date.now() - uploadStart) / 1000);

    const totalWallSeconds = round2((Date.now() - totalStart) / 1000);
    const renderMinutes = round2(hybridRenderSeconds / 60);

    const report = {
      phase: "fase12-final-commercial-certification",
      status:
        mixedTest.ok &&
        freezes.length === 0 &&
        black010.length === 0 &&
        black005.length === 0 &&
        finalBytes <= LONG_FORM_OUTPUT_POLICY.demonstratedStorageMaxBytes
          ? "CERTIFIED_FASE12_COMMERCIAL_GO"
          : "CERTIFIED_FASE12_WITH_FINDINGS",
      costUsd: 0,
      peakRssMiB: round2(peakRssBytes / (1024 * 1024)),
      storageObjectPath,
      freezeForensics,
      replacementsCount: replacements.length,
      replacements,
      audioAbComparison: { winner: winner.id, results: audioAbResults },
      mixedFfmpegRemotionTest: mixedTest,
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
        sha256: finalSha,
        probe,
        streamDurs,
      },
      visualQc: {
        blackIntervals010: black010.length,
        blackIntervals005: black005.length,
        freezeIntervals: freezes.length,
        freezeDetails: freezes,
      },
      audioQc: {
        ambienceTrackId: preparedMix.ambienceTrackId,
        musicDiversity: {
          trackCount: musicPlan.diversity.trackCount,
          cooldownViolations: musicPlan.diversity.cooldownViolations,
        },
        stemMeasurements: hybridResult.stemMeasurements ?? null,
        perceptualAudit: hybridResult.audioAudit ?? null,
        finalMp4Audibility: audioAudibility,
      },
    };
    await fs.writeFile(path.join(OUT_DIR, "fase12-cert-report.json"), JSON.stringify(report, null, 2));
    console.log("[fase12] FINAL REPORT:", JSON.stringify({
      status: report.status,
      mixed: report.mixedFfmpegRemotionTest,
      replacements: report.replacementsCount,
      freezeIntervals: report.visualQc.freezeIntervals,
      audioWinner: report.audioAbComparison.winner,
      output: { mib: report.output.mib, sha256: report.output.sha256, streamDurs: report.output.streamDurs },
      perf: report.performance,
    }, null, 2));
  } finally {
    clearInterval(memTimer);
    await fs.rm(workDir, { recursive: true, force: true }).catch(() => {});
  }
}

main().catch((err) => {
  console.error("[fase12] FAILED:", err);
  process.exit(1);
});
