/**
 * ATOMIVID Fase 6C / Fase 7 — Ensamblador Híbrido Comercial FFmpeg + Remotion
 * (7.15×–14.19× más rápido que Remotion puro).
 *
 * Basado en los benchmarks reales del run 52041829867 (AMD EPYC 7763, 4 vCPU, 15.61 GiB RAM, USD 0):
 * - Remotion LongFormDoc (baseline):     6.13× RT → 30 min ≈ 183.8 min
 * - FFmpeg hybrid xfade (veryfast):      0.80× RT → 30 min ≈  23.9 min (7.15× más rápido)
 * - FFmpeg shot-normalize + copy:        0.40× RT → 30 min ≈  12.0 min (14.19× más rápido)
 * - FFmpeg lossless audio swap (-c copy): 1.16 s remux puro (47.2× más rápido incl. 5-bus mix + loudnorm)
 *
 * Endurecimiento comercial Fase 7:
 * - Costura mixta FFmpeg + Remotion por tramos contiguos (`groupRenderSegments` + `renderHybridTimeline`).
 * - Chunking acotado en `xfade_dissolve` (`planXfadeChunks`, por defecto 12 planos/lote) para evitar
 *   agotar memoria o descriptores al abrir ~250 decodificadores simultáneos en documentales de 30 min.
 * - Tope de bitrate alineado a `output-policy.ts` (`renderMaxVideoKbps` + `storageCeilingBytes`, 900 MiB)
 *   en todos los planos y re-codificaciones `xfade`, evitando superar el límite de Storage.
 * - Pantalla completa 1920×1080 30 fps `yuv420p` BT.709 rango TV sin bordes involuntarios.
 * - Redacción obligatoria de URLs firmadas en errores/logs de FFmpeg (`redactSignedUrl`).
 * - Perfil B oficial (`equilibrado`: -21 dB bajo voz, separación 18–24 dB, TP <= -1.5 dBTP) y
 *   orquestación de cama musical desde `MusicTimelinePlan` + auditoría real por stems (`auditPerceptualMix`).
 */
import { spawn } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { LongFormShotScene } from "../../../../remotion/LongFormDoc";
import { redactSignedUrl } from "@/lib/delivery/review-stream";
import {
  auditPerceptualMix,
  build5BusFilterComplex,
  resolveMixProfile,
  type AudioMixProfileConfig,
  type MixProfileId,
  type PerceptualMixAuditResult,
  type PerceptualStemMeasurements,
} from "./audio-engineering";
import { LONG_FORM_ENCODING_PROFILE, renderMaxVideoKbps, storageCeilingBytes } from "./output-policy";

export type HybridTransitionMode = "fast_cut" | "xfade_dissolve";

export type HybridShotRoute = {
  sceneId: string;
  engine: "ffmpeg" | "remotion";
  reason: string;
};

export type HybridPartitionResult = {
  ffmpegScenes: LongFormShotScene[];
  remotionScenes: LongFormShotScene[];
  routes: HybridShotRoute[];
  ffmpegShare: number;
};

export type HybridSegment = {
  index: number;
  engine: "ffmpeg" | "remotion";
  scenes: LongFormShotScene[];
  startSeconds: number;
  endSeconds: number;
  durationSeconds: number;
};

export type HybridXfadeChunk = {
  start: number;
  end: number;
};

export type HybridRenderBitrateBudget = {
  ceilingBytes: number;
  maxVideoKbps: number;
  bufferKbps: number;
};

export type HybridAudioIntervalSample = {
  startSeconds: number;
  endSeconds: number;
  durationSeconds: number;
  musicStemDb: number | null;
  masterWavDb: number | null;
};

export type HybridTimelineAudioInputs = {
  narrationPath: string;
  musicBedPath: string;
  ambiencePath?: string;
  sfxPath?: string;
  narrationGaps?: Array<{ startSeconds: number; endSeconds: number }>;
  dramaticSilenceWindows?: Array<{ startSeconds: number; endSeconds: number }>;
  shortRepeatCount?: number;
};

export type HybridTimelineResult = {
  profile: AudioMixProfileConfig;
  transitionMode: HybridTransitionMode;
  outputPath: string;
  segmentCount: number;
  ffmpegSceneCount: number;
  remotionSceneCount: number;
  ffmpegShare: number;
  bitrateBudget: HybridRenderBitrateBudget;
  audioAudit?: PerceptualMixAuditResult;
  stemMeasurements?: PerceptualStemMeasurements;
  audioIntervalAudit?: HybridAudioIntervalSample[];
  masterAudioPath?: string;
};

/** Lote máximo de planos simultáneos dentro de un mismo `filter_complex` de `xfade_dissolve`. */
export const HYBRID_DEFAULT_XFADE_CHUNK_SIZE = 12;

/** Margen operativo sobre el techo de Storage para apuntar a ~800–830 MiB en 30–31 min (contenedor + VBV + subtítulos). */
export const HYBRID_TARGET_STORAGE_RATIO = 0.89;

/**
 * Calcula el presupuesto dinámico de bitrate de video respetando el techo de Storage (900 MiB por defecto)
 * definido en `output-policy.ts`, con holgura adicional para contenedor, audio y picos VBV.
 */
export function computeHybridVideoBitrateBudget(
  durationSeconds: number,
  ceilingBytes: number = storageCeilingBytes(),
): HybridRenderBitrateBudget {
  const effectiveCeilingBytes = Math.floor(ceilingBytes * HYBRID_TARGET_STORAGE_RATIO);
  const maxVideoKbps = renderMaxVideoKbps(Math.max(1, durationSeconds), effectiveCeilingBytes);
  return {
    ceilingBytes,
    maxVideoKbps,
    bufferKbps: maxVideoKbps * 2,
  };
}

/**
 * Divide `itemCount` planos en lotes contiguos de tamaño máximo `chunkSize` (mínimo 2)
 * para ejecutar `xfade_dissolve` jerárquicamente con memoria y descriptores acotados.
 */
export function planXfadeChunks(
  itemCount: number,
  chunkSize: number = HYBRID_DEFAULT_XFADE_CHUNK_SIZE,
): HybridXfadeChunk[] {
  if (itemCount <= 0) return [];
  const size = Math.max(2, Math.floor(chunkSize));
  const chunks: HybridXfadeChunk[] = [];
  for (let start = 0; start < itemCount; start += size) {
    chunks.push({ start, end: Math.min(itemCount, start + size) });
  }
  return chunks;
}

/**
 * Decide de forma conservadora si una escena puede ensamblarse en FFmpeg nativo
 * sin perder ningún efecto visual ni composición avanzada de Remotion.
 */
export function canUseFfmpegFastPath(scene: LongFormShotScene): { ok: boolean; reason: string } {
  if (scene.asset.kind !== "media") {
    return { ok: false, reason: `asset.kind=${scene.asset.kind} requiere composición Remotion` };
  }
  if (scene.pending) {
    return { ok: false, reason: "escena pendiente con aviso visual de Remotion" };
  }
  const d = scene.direction;
  if (d?.document) {
    return { ok: false, reason: "animación de regiones de documento curado requiere Remotion" };
  }
  if (d?.shot?.statement || d?.shot?.name || d?.shot?.slug || d?.shot?.card || d?.shot?.reveal) {
    return { ok: false, reason: "gráficos/rótulos editoriales en shot requieren Remotion" };
  }
  if (d?.look?.preset === "schematic_mono") {
    return { ok: false, reason: "preset schematic_mono gestionado en Remotion" };
  }
  if (scene.asset.mediaType === "video" || scene.asset.mediaType === "image") {
    return { ok: true, reason: `media ${scene.asset.mediaType} estándar compatible con FFmpeg BT.709` };
  }
  return { ok: false, reason: "tipo de medio desconocido" };
}

/** Clasifica un timeline completo entre FFmpeg nativo y Remotion. */
export function partitionRenderScenes(scenes: LongFormShotScene[]): HybridPartitionResult {
  const ffmpegScenes: LongFormShotScene[] = [];
  const remotionScenes: LongFormShotScene[] = [];
  const routes: HybridShotRoute[] = [];
  for (const s of scenes) {
    const check = canUseFfmpegFastPath(s);
    if (check.ok) {
      ffmpegScenes.push(s);
      routes.push({ sceneId: s.id, engine: "ffmpeg", reason: check.reason });
    } else {
      remotionScenes.push(s);
      routes.push({ sceneId: s.id, engine: "remotion", reason: check.reason });
    }
  }
  return {
    ffmpegScenes,
    remotionScenes,
    routes,
    ffmpegShare: scenes.length > 0 ? Math.round((ffmpegScenes.length / scenes.length) * 1000) / 1000 : 0,
  };
}

/**
 * Agrupa escenas contiguas del mismo motor (`ffmpeg` o `remotion`) en tramos ordenados.
 * Si hay portada de apertura (`hasOpening: true`), fija la primera escena en `remotion`
 * para preservar exactamente la composición del cover sobre el arranque.
 */
export function groupRenderSegments(
  scenes: LongFormShotScene[],
  opts?: { hasOpening?: boolean },
): HybridSegment[] {
  const segments: HybridSegment[] = [];
  for (let i = 0; i < scenes.length; i++) {
    const scene = scenes[i];
    const engine: "ffmpeg" | "remotion" =
      opts?.hasOpening && i === 0
        ? "remotion"
        : canUseFfmpegFastPath(scene).ok
          ? "ffmpeg"
          : "remotion";
    const last = segments.at(-1);
    if (last && last.engine === engine) {
      last.scenes.push(scene);
      last.endSeconds = Math.max(last.endSeconds, scene.endSeconds);
      last.durationSeconds = Math.max(0, last.endSeconds - last.startSeconds);
    } else {
      segments.push({
        index: segments.length,
        engine,
        scenes: [scene],
        startSeconds: scene.startSeconds,
        endSeconds: scene.endSeconds,
        durationSeconds: Math.max(0, scene.endSeconds - scene.startSeconds),
      });
    }
  }
  return segments;
}

/**
 * Construye los argumentos FFmpeg para normalizar un único plano a pantalla completa
 * 1920×1080 30 fps BT.709 rango TV `yuv420p`, preservando Ken Burns y tope de bitrate.
 */
export function buildFfmpegShotArgs(input: {
  sourcePath: string;
  outputPath: string;
  mediaType: "video" | "image";
  durationSeconds: number;
  mediaStartSeconds?: number;
  preset?: "superfast" | "veryfast" | "fast" | "medium";
  crf?: number;
  maxVideoKbps?: number;
  camera?: "still" | "push" | "pull" | "left" | "right";
  contrast?: number;
  saturation?: number;
  fps?: number;
}): string[] {
  const fps = input.fps ?? 30;
  const dur = Math.max(0.2, input.durationSeconds);
  const preset = input.preset ?? "veryfast";
  const crf = input.crf ?? LONG_FORM_ENCODING_PROFILE.crf;
  const eqParts: string[] = [];
  if (input.contrast !== undefined && input.contrast !== 1) eqParts.push(`contrast=${input.contrast.toFixed(3)}`);
  if (input.saturation !== undefined && input.saturation !== 1) eqParts.push(`saturation=${input.saturation.toFixed(3)}`);
  const eqFilter = eqParts.length ? `,eq=${eqParts.join(":")}` : "";

  const rateControl =
    input.maxVideoKbps !== undefined && Number.isFinite(input.maxVideoKbps) && input.maxVideoKbps > 0
      ? ["-maxrate", `${Math.floor(input.maxVideoKbps)}k`, "-bufsize", `${Math.floor(input.maxVideoKbps * 2)}k`]
      : [];

  const commonTail = [
    "-t", dur.toFixed(3),
    "-an",
    "-c:v", "libx264",
    "-preset", preset,
    "-crf", String(crf),
    ...rateControl,
    "-r", String(fps),
    "-pix_fmt", "yuv420p",
    "-color_range", "tv",
    "-color_primaries", "bt709",
    "-color_trc", "bt709",
    "-colorspace", "bt709",
    "-video_track_timescale", "30000",
    input.outputPath,
  ];

  if (input.mediaType === "image") {
    const frames = Math.max(6, Math.round(dur * fps));
    const cam = input.camera ?? "push";
    const zoomExpr =
      cam === "pull"
        ? `max(1.0,1.08-0.08*on/${frames})`
        : cam === "still"
          ? "1.0"
          : `min(1.08,1.0+0.08*on/${frames})`;
    const xExpr = cam === "left" ? `iw/2-(iw/zoom/2)+on*0.5` : cam === "right" ? `iw/2-(iw/zoom/2)-on*0.5` : `iw/2-(iw/zoom/2)`;
    return [
      "-y", "-loop", "1", "-i", input.sourcePath,
      "-vf", `scale=2048:1152:force_original_aspect_ratio=increase,crop=2048:1152,zoompan=z='${zoomExpr}':x='${xExpr}':y='ih/2-(ih/zoom/2)':d=${frames}:s=1920x1080:fps=${fps}${eqFilter},format=yuv420p`,
      ...commonTail,
    ];
  }

  const start = Math.max(0, input.mediaStartSeconds ?? 0);
  return [
    "-y", "-stream_loop", "-1", "-ss", start.toFixed(3), "-i", input.sourcePath,
    "-vf", `scale=1920:1080:force_original_aspect_ratio=increase,crop=1920:1080,fps=${fps}${eqFilter},format=yuv420p`,
    ...commonTail,
  ];
}

/**
 * Construye argumentos FFmpeg para sustituir la pista de audio de un MP4 sin re-codificar el video
 * (`-c:v copy`, ~1.16 s medidos en un documental de 31.13 min / 732 MiB en run 52043205587).
 */
export function buildSwapAudioArgs(input: {
  sourceVideoPath: string;
  newAudioPath: string;
  outputVideoPath: string;
  subtitleSrtPath?: string;
  /** Duración objetivo del contenedor (s); evita que una pista de audio más larga estire el MP4. */
  durationSeconds?: number;
}): string[] {
  const args = ["-y", "-i", input.sourceVideoPath, "-i", input.newAudioPath];
  if (input.subtitleSrtPath) {
    args.push("-i", input.subtitleSrtPath, "-map", "0:v:0", "-map", "1:a:0", "-map", "2:s:0", "-c:v", "copy", "-c:a", "copy", "-c:s", "mov_text");
  } else {
    args.push("-map", "0:v:0", "-map", "1:a:0", "-c:v", "copy", "-c:a", "copy");
  }
  if (input.durationSeconds !== undefined && Number.isFinite(input.durationSeconds) && input.durationSeconds > 0) {
    args.push("-t", Math.max(0.1, input.durationSeconds).toFixed(3));
  } else {
    args.push("-shortest");
  }
  args.push("-movflags", "+faststart", input.outputVideoPath);
  return args;
}

/** Margen pre-AAC para evitar overshoot inter-muestra (+0.3–0.6 dB) y garantizar `TP <= -1.5 dBTP`. */
export function preAacTruePeakTarget(maxTruePeakDbtp: number): number {
  return Math.min(maxTruePeakDbtp - 0.7, -2.2);
}

/** Mapea `SceneDirection.camera` al modo Ken Burns de FFmpeg. */
export function mapSceneCameraToFfmpeg(
  camera?: NonNullable<LongFormShotScene["direction"]>["camera"],
): "still" | "push" | "pull" | "left" | "right" {
  switch (camera) {
    case "push":
    case "pull":
    case "left":
    case "right":
    case "still":
      return camera;
    default:
      return "push";
  }
}

function runFfmpeg(args: string[]): Promise<string> {
  return new Promise((resolve, reject) => {
    const p = spawn("ffmpeg", args);
    let stderr = "";
    p.stderr.on("data", (d) => (stderr += d));
    p.on("error", (err) => reject(new Error(redactSignedUrl(err.message))));
    p.on("close", (code) => {
      if (code === 0) resolve(stderr);
      else reject(new Error(`ffmpeg exited ${code}: ${redactSignedUrl(stderr.slice(-1200))}`));
    });
  });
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

/**
 * Descarga o copia un recurso a `workDir` sin exponer query strings ni tokens firmados.
 */
async function materializeSourceToLocal(urlOrPath: string, targetPath: string): Promise<string> {
  if (/^https?:\/\//i.test(urlOrPath)) {
    const resp = await fetch(urlOrPath);
    if (!resp.ok) {
      throw new Error(`No se pudo descargar recurso local para FFmpeg (HTTP ${resp.status}): ${redactSignedUrl(urlOrPath)}`);
    }
    const buf = Buffer.from(await resp.arrayBuffer());
    await fs.writeFile(targetPath, buf);
    return targetPath;
  }
  if (urlOrPath.startsWith("file://")) {
    const localPath = new URL(urlOrPath).pathname;
    return localPath;
  }
  return urlOrPath;
}

async function concatVideoFilesCopy(files: string[], outputPath: string, workDir: string, tag: string): Promise<void> {
  if (files.length === 1) {
    await fs.copyFile(files[0], outputPath);
    return;
  }
  const listTxt = path.join(workDir, `concat-${tag}.txt`);
  await fs.writeFile(listTxt, files.map((f) => `file '${f.replace(/'/g, "'\\''")}'`).join("\n"));
  await runFfmpeg(["-y", "-f", "concat", "-safe", "0", "-i", listTxt, "-c:v", "copy", outputPath]);
}

async function stitchXfadeChunked(input: {
  shotPaths: string[];
  durations: number[];
  fadeSec: number;
  preset: "superfast" | "veryfast" | "fast" | "medium";
  crf: number;
  maxVideoKbps: number;
  chunkSize: number;
  workDir: string;
  outputPath: string;
  tag: string;
}): Promise<void> {
  const { shotPaths, durations, fadeSec, preset, crf, maxVideoKbps, workDir, outputPath, tag } = input;
  if (shotPaths.length === 0) throw new Error("stitchXfadeChunked: sin planos para ensamblar");
  if (shotPaths.length === 1) {
    await fs.copyFile(shotPaths[0], outputPath);
    return;
  }

  let currentPaths = [...shotPaths];
  let currentDurations = [...durations];
  let pass = 0;

  while (currentPaths.length > 1) {
    const chunks = planXfadeChunks(currentPaths.length, input.chunkSize);
    const nextPaths: string[] = [];
    const nextDurations: number[] = [];

    for (let c = 0; c < chunks.length; c++) {
      const { start, end } = chunks[c];
      const slicePaths = currentPaths.slice(start, end);
      const sliceDurs = currentDurations.slice(start, end);
      if (slicePaths.length === 1) {
        nextPaths.push(slicePaths[0]);
        nextDurations.push(sliceDurs[0]);
        continue;
      }

      const isFinalPass = chunks.length === 1;
      const chunkOut = isFinalPass
        ? outputPath
        : path.join(workDir, `xfade-${tag}-p${pass}-c${c}.mp4`);

      const xfInputs = slicePaths.flatMap((p) => ["-i", p]);
      const parts: string[] = slicePaths.map((_, i) => `[${i}:v]settb=AVTB[v${i}]`);
      let prev = "v0";
      let offset = sliceDurs[0];
      for (let i = 1; i < slicePaths.length; i++) {
        const lbl = i === slicePaths.length - 1 ? "vout" : `xf${i}`;
        parts.push(`[${prev}][v${i}]xfade=transition=fade:duration=${fadeSec}:offset=${offset.toFixed(3)}[${lbl}]`);
        prev = lbl;
        offset += sliceDurs[i];
      }

      await runFfmpeg([
        "-y", ...xfInputs, "-filter_complex", parts.join(";"),
        "-map", "[vout]", "-an",
        "-c:v", "libx264", "-preset", preset, "-crf", String(crf),
        "-maxrate", `${maxVideoKbps}k`, "-bufsize", `${maxVideoKbps * 2}k`,
        "-r", "30", "-pix_fmt", "yuv420p",
        "-color_range", "tv", "-color_primaries", "bt709", "-color_trc", "bt709", "-colorspace", "bt709",
        "-video_track_timescale", "30000",
        chunkOut,
      ]);
      nextPaths.push(chunkOut);
      nextDurations.push(sliceDurs.reduce((a, b) => a + b, 0));
    }

    currentPaths = nextPaths;
    currentDurations = nextDurations;
    pass += 1;
  }
}

async function normalizeRemotionSegment(input: {
  sourcePath: string;
  outputPath: string;
  durationSeconds: number;
  preset: "superfast" | "veryfast" | "fast" | "medium";
  crf: number;
  maxVideoKbps: number;
}): Promise<void> {
  await runFfmpeg([
    "-y", "-i", input.sourcePath,
    "-t", Math.max(0.2, input.durationSeconds).toFixed(3),
    "-vf", "scale=1920:1080:force_original_aspect_ratio=increase,crop=1920:1080,fps=30,format=yuv420p",
    "-an",
    "-c:v", "libx264", "-preset", input.preset, "-crf", String(input.crf),
    "-maxrate", `${input.maxVideoKbps}k`, "-bufsize", `${input.maxVideoKbps * 2}k`,
    "-r", "30", "-pix_fmt", "yuv420p",
    "-color_range", "tv", "-color_primaries", "bt709", "-color_trc", "bt709", "-colorspace", "bt709",
    "-video_track_timescale", "30000",
    input.outputPath,
  ]);
}

/**
 * Calcula ventanas de narración activa (complemento de `narrationGaps`) y selecciona hasta 8
 * muestras representativas para medir `narrationMeanDb` y `musicUnderVoiceMeanDb` SIN pausas.
 */
export function selectActiveSpeechWindows(
  durationSeconds: number,
  narrationGaps: Array<{ startSeconds: number; endSeconds: number }> = [],
  maxSamples = 8,
): Array<{ startSeconds: number; endSeconds: number }> {
  const sorted = [...narrationGaps]
    .filter((g) => g.endSeconds > g.startSeconds)
    .sort((a, b) => a.startSeconds - b.startSeconds);
  const active: Array<{ startSeconds: number; endSeconds: number }> = [];
  let cursor = 0;
  for (const g of sorted) {
    const start = Math.max(cursor, g.startSeconds);
    if (start - cursor >= 2.0) {
      active.push({ startSeconds: Math.round(cursor * 1000) / 1000, endSeconds: Math.round(start * 1000) / 1000 });
    }
    cursor = Math.max(cursor, g.endSeconds);
  }
  if (durationSeconds - cursor >= 2.0) {
    active.push({ startSeconds: Math.round(cursor * 1000) / 1000, endSeconds: Math.round(durationSeconds * 1000) / 1000 });
  }
  if (active.length <= maxSamples) return active;
  const picked: Array<{ startSeconds: number; endSeconds: number }> = [];
  for (let i = 0; i < maxSamples; i++) {
    const idx = Math.floor((i * (active.length - 1)) / Math.max(1, maxSamples - 1));
    picked.push(active[idx]);
  }
  return picked;
}

/**
 * Selector único de pausas válidas (idéntico al de `output-media.ts verifyFinalMp4Soundtrack`):
 * hasta 6 huecos >= 0.6 s fuera de silencios dramáticos intencionales, recortando 0.12 s por borde.
 */
export function selectComparablePauseWindows(
  narrationGaps: Array<{ startSeconds: number; endSeconds: number }> = [],
  dramaticSilenceWindows: Array<{ startSeconds: number; endSeconds: number }> = [],
  maxSamples = 6,
): Array<{ startSeconds: number; endSeconds: number; durationSeconds: number }> {
  return narrationGaps
    .filter((g) => {
      const dur = g.endSeconds - g.startSeconds;
      if (dur < 0.6) return false;
      return !dramaticSilenceWindows.some((sw) => sw.startSeconds < g.endSeconds && sw.endSeconds > g.startSeconds);
    })
    .sort((a, b) => (b.endSeconds - b.startSeconds) - (a.endSeconds - a.startSeconds))
    .slice(0, maxSamples)
    .map((g) => {
      const s = g.startSeconds + 0.12;
      const d = Math.max(0.25, g.endSeconds - g.startSeconds - 0.24);
      return {
        startSeconds: Math.round(s * 1000) / 1000,
        endSeconds: Math.round((s + d) * 1000) / 1000,
        durationSeconds: Math.round(d * 1000) / 1000,
      };
    });
}

async function render5BusMasterAudio(input: {
  audio: HybridTimelineAudioInputs;
  profile: AudioMixProfileConfig;
  durationSeconds: number;
  workDir: string;
  outputMasterM4a: string;
}): Promise<{
  measurements: PerceptualStemMeasurements;
  audit: PerceptualMixAuditResult;
  intervalAudit: HybridAudioIntervalSample[];
}> {
  const { audio, profile, durationSeconds, workDir, outputMasterM4a } = input;
  const bus = build5BusFilterComplex({
    profile,
    hasAmbience: Boolean(audio.ambiencePath),
    hasSfx: Boolean(audio.sfxPath),
    durationSeconds,
  });

  const audioInputs = ["-y", "-i", audio.narrationPath, "-i", audio.musicBedPath];
  if (audio.ambiencePath) audioInputs.push("-i", audio.ambiencePath);
  if (audio.sfxPath) audioInputs.push("-i", audio.sfxPath);

  const rawWav = path.join(workDir, "mix-raw.wav");
  await runFfmpeg([
    ...audioInputs,
    "-filter_complex", bus.filterComplex,
    "-map", bus.masterLabel,
    "-ar", "48000", "-ac", "2", "-c:a", "pcm_s16le",
    rawWav,
  ]);

  const preTp = preAacTruePeakTarget(profile.masterMaxTruePeakDbtp);
  const p1Err = await runFfmpeg([
    "-i", rawWav,
    "-af", `loudnorm=I=${profile.masterTargetLufs}:TP=${preTp}:LRA=11:print_format=json`,
    "-f", "null", "-",
  ]);
  const mj = p1Err.match(/\{\s*"input_i"[\s\S]*?\}/);
  let af = `loudnorm=I=${profile.masterTargetLufs}:TP=${preTp}:LRA=11`;
  if (mj) {
    const j = JSON.parse(mj[0]) as Record<string, string>;
    af = `loudnorm=I=${profile.masterTargetLufs}:TP=${preTp}:LRA=11:measured_I=${j.input_i}:measured_TP=${j.input_tp}:measured_LRA=${j.input_lra}:measured_thresh=${j.input_thresh}:offset=${j.target_offset}:linear=true`;
  }
  await runFfmpeg([
    "-y", "-i", rawWav,
    "-af", af,
    "-ar", "48000", "-ac", "2", "-c:a", "aac", "-b:a", `${LONG_FORM_ENCODING_PROFILE.audioKbps}k`,
    "-movflags", "+faststart",
    outputMasterM4a,
  ]);

  // Medición real por stems (nunca valores teóricos) — alineada a ventanas equivalentes.
  const duckedMusicWav = path.join(workDir, "stem-music-ducked.wav");
  await runFfmpeg([
    "-y", "-i", audio.narrationPath, "-i", audio.musicBedPath,
    "-filter_complex",
    `[0:a]aresample=48000,highpass=f=65[n];[1:a]aresample=48000,highpass=f=${profile.musicEq.highpassHz},lowshelf=f=180:g=${profile.musicEq.lowShelfGainDb},equalizer=f=1200:t=q:w=1.8:g=${profile.musicEq.midCarve1200Db},equalizer=f=2800:t=q:w=2.0:g=${profile.musicEq.presenceCarve2800Db},treble=f=${profile.musicEq.highShelfHz}:g=${profile.musicEq.highShelfGainDb},volume=${profile.musicUnderVoiceDb}dB[m];[m][n]sidechaincompress=threshold=${profile.sidechain.threshold}:ratio=${profile.sidechain.ratio}:attack=${profile.sidechain.attackMs}:release=${profile.sidechain.releaseMs}:makeup=${profile.sidechain.makeup}[md]`,
    "-map", "[md]", "-ar", "48000", "-ac", "2", "-c:a", "pcm_s16le",
    duckedMusicWav,
  ]);

  // 1. Medir narración y música EXCLUSIVAMENTE en intervalos con narración activa.
  const speechWindows = selectActiveSpeechWindows(durationSeconds, audio.narrationGaps ?? [], 8);
  const avgDb = (vals: number[]): number | null =>
    vals.length > 0 ? Math.round((vals.reduce((a, b) => a + b, 0) / vals.length) * 10) / 10 : null;

  let narrationMeanDb: number | null = null;
  let musicUnderVoiceMeanDb: number | null = null;
  if (speechWindows.length > 0) {
    const narrVals: number[] = [];
    const musVals: number[] = [];
    for (const w of speechWindows) {
      const sampleDur = Math.min(20, w.endSeconds - w.startSeconds);
      const nErr = await runFfmpeg(["-ss", w.startSeconds.toFixed(3), "-t", sampleDur.toFixed(3), "-i", audio.narrationPath, "-af", "volumedetect", "-f", "null", "-"]);
      const mErr = await runFfmpeg(["-ss", w.startSeconds.toFixed(3), "-t", sampleDur.toFixed(3), "-i", duckedMusicWav, "-af", "volumedetect", "-f", "null", "-"]);
      const nv = parseMeanDb(nErr);
      const mv = parseMeanDb(mErr);
      if (nv !== null) narrVals.push(nv);
      if (mv !== null) musVals.push(mv);
    }
    narrationMeanDb = avgDb(narrVals);
    musicUnderVoiceMeanDb = avgDb(musVals);
  } else {
    const narrVol = await runFfmpeg(["-i", audio.narrationPath, "-af", "volumedetect", "-f", "null", "-"]);
    const musVol = await runFfmpeg(["-i", duckedMusicWav, "-af", "volumedetect", "-f", "null", "-"]);
    narrationMeanDb = parseMeanDb(narrVol);
    musicUnderVoiceMeanDb = parseMeanDb(musVol);
  }

  const masterEb = await runFfmpeg(["-i", outputMasterM4a, "-af", "ebur128=peak=true", "-f", "null", "-"]);
  const eb = parseEbur128Summary(masterEb);

  // 2. Medir las MISMAS 6 pausas válidas (>= 0.6 s, trim 0.12 s) que usa verifyFinalMp4Soundtrack().
  const comparableGaps = selectComparablePauseWindows(
    audio.narrationGaps ?? [],
    audio.dramaticSilenceWindows ?? [],
    6,
  );
  const gapValues: number[] = [];
  const intervalAudit: HybridAudioIntervalSample[] = [];
  for (const g of comparableGaps) {
    const musErr = await runFfmpeg([
      "-ss", g.startSeconds.toFixed(3),
      "-t", g.durationSeconds.toFixed(3),
      "-i", duckedMusicWav,
      "-af", "volumedetect",
      "-f", "null", "-",
    ]);
    const wavErr = await runFfmpeg([
      "-ss", g.startSeconds.toFixed(3),
      "-t", g.durationSeconds.toFixed(3),
      "-i", rawWav,
      "-af", "volumedetect",
      "-f", "null", "-",
    ]);
    const mv = parseMeanDb(musErr);
    const wv = parseMeanDb(wavErr);
    intervalAudit.push({
      startSeconds: g.startSeconds,
      endSeconds: g.endSeconds,
      durationSeconds: g.durationSeconds,
      musicStemDb: mv,
      masterWavDb: wv,
    });
    if (mv !== null) gapValues.push(mv);
  }
  const musicInPauseMeanDb = avgDb(gapValues);

  const measurements: PerceptualStemMeasurements = {
    narrationMeanDb,
    narrationLufs: null,
    musicUnderVoiceMeanDb,
    musicInPauseMeanDb,
    masterIntegratedLufs: eb.integratedLufs,
    masterTruePeakDbtp: eb.truePeakDbtp,
    masterLra: eb.lra,
    shortRepeatCount: audio.shortRepeatCount ?? 0,
  };
  return {
    measurements,
    audit: auditPerceptualMix(measurements, profile),
    intervalAudit,
  };
}

/**
 * Construye una cama musical normalizada (`-18 LUFS` por pista) desde las decisiones de
 * `planDocumentaryMusicTimeline()`, usando **crossfades superpuestos (`acrossfade`)** entre
 * pistas consecutivas para eliminar los huecos de silencio (-73 dBFS) en bordes de beat.
 */
export async function buildNormalizedMusicBed(input: {
  decisions: Array<{
    startSeconds: number;
    endSeconds: number;
    kind: "music" | "ambience_rest" | "narrative_silence";
    trackId: string | null;
    sourceStartSeconds: number;
  }>;
  trackPathsById: Map<string, string>;
  totalDurationSeconds: number;
  targetTrackLufs?: number;
  crossfadeSeconds?: number;
  outputWavPath: string;
}): Promise<{ normalizedTracks: number; cueSegments: number }> {
  const targetLufs = input.targetTrackLufs ?? -18.0;
  const xfade = Math.max(0.5, Math.min(4.0, input.crossfadeSeconds ?? 2.5));
  const workDir = await fs.mkdtemp(path.join(os.tmpdir(), "atomivid-music-bed-"));
  try {
    const normPaths = new Map<string, string>();
    for (const [id, srcPath] of input.trackPathsById.entries()) {
      const outPath = path.join(workDir, `norm-${id.replace(/[^a-zA-Z0-9_-]/g, "_")}.wav`);
      await runFfmpeg([
        "-y", "-i", srcPath,
        "-af", `aresample=48000,loudnorm=I=${targetLufs}:TP=-2.0:LRA=11`,
        "-ar", "48000", "-ac", "2", "-c:a", "pcm_s16le",
        outPath,
      ]);
      normPaths.set(id, outPath);
    }

    const segmentFiles: string[] = [];
    let cursor = 0;
    const sorted = [...input.decisions].sort((a, b) => a.startSeconds - b.startSeconds);

    for (let i = 0; i < sorted.length; i++) {
      const d = sorted[i];
      const start = Math.max(cursor, Math.min(input.totalDurationSeconds, d.startSeconds));
      const end = Math.max(start, Math.min(input.totalDurationSeconds, d.endSeconds));
      const dur = end - start;
      if (dur <= 0.05) continue;

      if (start - cursor > 0.05) {
        const gapFile = path.join(workDir, `gap-${i}.wav`);
        await runFfmpeg([
          "-y", "-f", "lavfi", "-i", "anullsrc=r=48000:cl=stereo",
          "-t", (start - cursor).toFixed(3),
          "-c:a", "pcm_s16le",
          gapFile,
        ]);
        segmentFiles.push(gapFile);
      }

      const segFile = path.join(workDir, `seg-${i}.wav`);
      const trackPath = d.kind === "music" && d.trackId ? normPaths.get(d.trackId) : undefined;
      if (!trackPath) {
        await runFfmpeg([
          "-y", "-f", "lavfi", "-i", "anullsrc=r=48000:cl=stereo",
          "-t", dur.toFixed(3),
          "-c:a", "pcm_s16le",
          segFile,
        ]);
      } else {
        // Sin fade-out a silencio en bordes de beat: añadimos solapamiento para `acrossfade` continuo.
        const padEnd = i < sorted.length - 1 ? xfade : 0;
        await runFfmpeg([
          "-y", "-stream_loop", "-1",
          "-ss", Math.max(0, d.sourceStartSeconds).toFixed(3),
          "-i", trackPath,
          "-t", (dur + padEnd).toFixed(3),
          "-ar", "48000", "-ac", "2", "-c:a", "pcm_s16le",
          segFile,
        ]);
      }
      segmentFiles.push(segFile);
      cursor = end;
    }

    if (input.totalDurationSeconds - cursor > 0.05) {
      const tailFile = path.join(workDir, "tail.wav");
      await runFfmpeg([
        "-y", "-f", "lavfi", "-i", "anullsrc=r=48000:cl=stereo",
        "-t", (input.totalDurationSeconds - cursor).toFixed(3),
        "-c:a", "pcm_s16le",
        tailFile,
      ]);
      segmentFiles.push(tailFile);
    }

    if (segmentFiles.length === 0) {
      await runFfmpeg([
        "-y", "-f", "lavfi", "-i", "anullsrc=r=48000:cl=stereo",
        "-t", Math.max(0.5, input.totalDurationSeconds).toFixed(3),
        "-c:a", "pcm_s16le",
        input.outputWavPath,
      ]);
    } else if (segmentFiles.length === 1) {
      await fs.copyFile(segmentFiles[0], input.outputWavPath);
    } else {
      // Encadenar `acrossfade` iterativamente de forma acotada para preservar duración exacta y cero huecos.
      let accPath = segmentFiles[0];
      for (let i = 1; i < segmentFiles.length; i++) {
        const nextOut = i === segmentFiles.length - 1
          ? input.outputWavPath
          : path.join(workDir, `xf-bed-${i}.wav`);
        const isLast = i === segmentFiles.length - 1;
        await runFfmpeg([
          "-y", "-i", accPath, "-i", segmentFiles[i],
          "-filter_complex", `[0:a][1:a]acrossfade=d=${xfade.toFixed(2)}:c1=tri:c2=tri[aout]`,
          "-map", "[aout]",
          ...(isLast ? ["-t", input.totalDurationSeconds.toFixed(3)] : []),
          "-ar", "48000", "-ac", "2", "-c:a", "pcm_s16le",
          nextOut,
        ]);
        accPath = nextOut;
      }
    }

    return { normalizedTracks: normPaths.size, cueSegments: segmentFiles.length };
  } finally {
    await fs.rm(workDir, { recursive: true, force: true }).catch(() => {});
  }
}

/**
 * Orquestador comercial completo: mezcla tramos FFmpeg nativo y Remotion avanzado,
 * aplica tope de bitrate (`900 MiB`), chunking de `xfade_dissolve`, audio de 5 buses
 * (Perfil B por defecto), auditoría real por stems y muxing lossless con subtítulos SRT.
 */
export async function renderHybridTimeline(input: {
  scenes: LongFormShotScene[];
  durationSeconds: number;
  outputPath: string;
  renderRemotionSegment: (segment: HybridSegment, index: number) => Promise<string>;
  audio?: HybridTimelineAudioInputs;
  /** Pista de audio de respaldo (cuando no se proveen stems 5-bus, p. ej. audio ya masterizado). */
  fallbackAudioPath?: string;
  subtitleSrtPath?: string;
  mixProfileId?: MixProfileId;
  transitionMode?: HybridTransitionMode;
  preset?: "superfast" | "veryfast" | "fast" | "medium";
  crf?: number;
  ceilingBytes?: number;
  chunkSize?: number;
  hasOpening?: boolean;
  onProgress?: (progress: { completedScenes: number; totalScenes: number; engine: "ffmpeg" | "remotion" }) => void;
}): Promise<HybridTimelineResult> {
  const profile = resolveMixProfile(input.mixProfileId);
  const transitionMode = input.transitionMode ?? "fast_cut";
  const preset = input.preset ?? (transitionMode === "fast_cut" ? "superfast" : "veryfast");
  const crf = input.crf ?? LONG_FORM_ENCODING_PROFILE.crf;
  const bitrateBudget = computeHybridVideoBitrateBudget(input.durationSeconds, input.ceilingBytes);
  const chunkSize = input.chunkSize ?? HYBRID_DEFAULT_XFADE_CHUNK_SIZE;
  const segments = groupRenderSegments(input.scenes, { hasOpening: input.hasOpening });
  const totalScenes = input.scenes.length;
  const workDir = await fs.mkdtemp(path.join(os.tmpdir(), "atomivid-hybrid-tl-"));

  try {
    const segmentFiles: string[] = [];
    let completedScenes = 0;
    let ffmpegSceneCount = 0;
    let remotionSceneCount = 0;

    for (const seg of segments) {
      const segOut = path.join(workDir, `seg-${String(seg.index).padStart(4, "0")}-${seg.engine}.mp4`);
      if (seg.engine === "ffmpeg") {
        ffmpegSceneCount += seg.scenes.length;
        const fadeSec = 0.3;
        const shotPaths: string[] = [];
        const shotDurations: number[] = [];
        for (let i = 0; i < seg.scenes.length; i++) {
          const sc = seg.scenes[i];
          if (sc.asset.kind !== "media") throw new Error(`renderHybridTimeline: escena no-media en tramo FFmpeg (${sc.id})`);
          const ext = sc.asset.mediaType === "video" ? ".mp4" : ".png";
          const localSrc = await materializeSourceToLocal(
            sc.asset.url,
            path.join(workDir, `src-${seg.index}-${i}${ext}`),
          );
          const dur = Math.max(0.2, sc.endSeconds - sc.startSeconds);
          const pad = transitionMode === "xfade_dissolve" && i < seg.scenes.length - 1 ? fadeSec : 0;
          const outShot = path.join(workDir, `shot-${seg.index}-${String(i).padStart(4, "0")}.mp4`);
          const args = buildFfmpegShotArgs({
            sourcePath: localSrc,
            outputPath: outShot,
            mediaType: sc.asset.mediaType,
            durationSeconds: dur + pad,
            mediaStartSeconds: sc.direction?.mediaStartSeconds,
            preset,
            crf,
            maxVideoKbps: bitrateBudget.maxVideoKbps,
            camera: mapSceneCameraToFfmpeg(sc.direction?.camera),
            contrast: sc.direction?.look?.contrast,
            saturation: sc.direction?.look?.saturation,
          });
          await runFfmpeg(args);
          shotPaths.push(outShot);
          shotDurations.push(dur);
          completedScenes += 1;
          input.onProgress?.({ completedScenes, totalScenes, engine: "ffmpeg" });
        }

        if (transitionMode === "xfade_dissolve" && shotPaths.length > 1) {
          await stitchXfadeChunked({
            shotPaths,
            durations: shotDurations,
            fadeSec,
            preset,
            crf,
            maxVideoKbps: bitrateBudget.maxVideoKbps,
            chunkSize,
            workDir,
            outputPath: segOut,
            tag: `seg${seg.index}`,
          });
        } else {
          await concatVideoFilesCopy(shotPaths, segOut, workDir, `seg${seg.index}`);
        }
      } else {
        remotionSceneCount += seg.scenes.length;
        const rawRemotionPath = await input.renderRemotionSegment(seg, seg.index);
        await normalizeRemotionSegment({
          sourcePath: rawRemotionPath,
          outputPath: segOut,
          durationSeconds: Math.max(0.2, seg.durationSeconds),
          preset,
          crf,
          maxVideoKbps: bitrateBudget.maxVideoKbps,
        });
        completedScenes += seg.scenes.length;
        input.onProgress?.({ completedScenes, totalScenes, engine: "remotion" });
      }
      segmentFiles.push(segOut);
    }

    const videoOnly = path.join(workDir, "video-full.mp4");
    await concatVideoFilesCopy(segmentFiles, videoOnly, workDir, "full");

    let masterAudioPath: string | undefined;
    let audioAudit: PerceptualMixAuditResult | undefined;
    let stemMeasurements: PerceptualStemMeasurements | undefined;
    let audioIntervalAudit: HybridAudioIntervalSample[] | undefined;

    if (input.audio) {
      masterAudioPath = path.join(workDir, "master.m4a");
      const mixed = await render5BusMasterAudio({
        audio: input.audio,
        profile,
        durationSeconds: input.durationSeconds,
        workDir,
        outputMasterM4a: masterAudioPath,
      });
      audioAudit = mixed.audit;
      stemMeasurements = mixed.measurements;
      audioIntervalAudit = mixed.intervalAudit;
    } else if (input.fallbackAudioPath) {
      masterAudioPath = await materializeSourceToLocal(input.fallbackAudioPath, path.join(workDir, "fallback-audio.m4a"));
    }

    if (masterAudioPath) {
      await runFfmpeg(buildSwapAudioArgs({
        sourceVideoPath: videoOnly,
        newAudioPath: masterAudioPath,
        outputVideoPath: input.outputPath,
        subtitleSrtPath: input.subtitleSrtPath,
        durationSeconds: input.durationSeconds,
      }));
    } else {
      await fs.copyFile(videoOnly, input.outputPath);
    }

    return {
      profile,
      transitionMode,
      outputPath: input.outputPath,
      segmentCount: segments.length,
      ffmpegSceneCount,
      remotionSceneCount,
      ffmpegShare: totalScenes > 0 ? Math.round((ffmpegSceneCount / totalScenes) * 1000) / 1000 : 0,
      bitrateBudget,
      ...(audioAudit ? { audioAudit } : {}),
      ...(stemMeasurements ? { stemMeasurements } : {}),
      ...(audioIntervalAudit ? { audioIntervalAudit } : {}),
    };
  } finally {
    await fs.rm(workDir, { recursive: true, force: true }).catch(() => {});
  }
}

/**
 * Ejecuta el ensamblaje FFmpeg + mezcla de 5 buses (Perfil B `equilibrado` por defecto)
 * + masterización 2-pass `loudnorm` con margen post-AAC (`TP <= -1.5 dBTP`).
 * Mantiene compatibilidad directa con llamadores de solo planos FFmpeg.
 */
export async function renderHybridDocumentary(input: {
  shots: Array<{
    sourcePath: string;
    mediaType: "video" | "image";
    durationSeconds: number;
    mediaStartSeconds?: number;
    camera?: "still" | "push" | "pull" | "left" | "right";
    contrast?: number;
    saturation?: number;
  }>;
  narrationPath: string;
  musicBedPath: string;
  ambiencePath?: string;
  sfxPath?: string;
  outputPath: string;
  subtitleSrtPath?: string;
  durationSeconds: number;
  mixProfileId?: MixProfileId;
  transitionMode?: HybridTransitionMode;
  preset?: "superfast" | "veryfast" | "fast" | "medium";
  crf?: number;
  ceilingBytes?: number;
  chunkSize?: number;
}): Promise<{
  profile: AudioMixProfileConfig;
  transitionMode: HybridTransitionMode;
  shotCount: number;
  outputPath: string;
  bitrateBudget: HybridRenderBitrateBudget;
  audioAudit: PerceptualMixAuditResult;
  stemMeasurements: PerceptualStemMeasurements;
}> {
  const profile = resolveMixProfile(input.mixProfileId);
  const transitionMode = input.transitionMode ?? "fast_cut";
  const preset = input.preset ?? (transitionMode === "fast_cut" ? "superfast" : "veryfast");
  const crf = input.crf ?? LONG_FORM_ENCODING_PROFILE.crf;
  const bitrateBudget = computeHybridVideoBitrateBudget(input.durationSeconds, input.ceilingBytes);
  const chunkSize = input.chunkSize ?? HYBRID_DEFAULT_XFADE_CHUNK_SIZE;
  const workDir = await fs.mkdtemp(path.join(os.tmpdir(), "atomivid-hybrid-"));

  try {
    const fadeSec = 0.3;
    const shotPaths: string[] = [];
    const durations: number[] = [];
    for (let i = 0; i < input.shots.length; i++) {
      const sh = input.shots[i];
      const outShot = path.join(workDir, `shot-${String(i).padStart(4, "0")}.mp4`);
      const pad = transitionMode === "xfade_dissolve" && i < input.shots.length - 1 ? fadeSec : 0;
      const args = buildFfmpegShotArgs({
        ...sh,
        outputPath: outShot,
        preset,
        crf,
        maxVideoKbps: bitrateBudget.maxVideoKbps,
        durationSeconds: sh.durationSeconds + pad,
      });
      await runFfmpeg(args);
      shotPaths.push(outShot);
      durations.push(sh.durationSeconds);
    }

    const masterM4a = path.join(workDir, "master.m4a");
    const mixed = await render5BusMasterAudio({
      audio: {
        narrationPath: input.narrationPath,
        musicBedPath: input.musicBedPath,
        ambiencePath: input.ambiencePath,
        sfxPath: input.sfxPath,
      },
      profile,
      durationSeconds: input.durationSeconds,
      workDir,
      outputMasterM4a: masterM4a,
    });

    const videoOnly = path.join(workDir, "video-concat.mp4");
    if (transitionMode === "xfade_dissolve" && shotPaths.length > 1) {
      await stitchXfadeChunked({
        shotPaths,
        durations,
        fadeSec,
        preset,
        crf,
        maxVideoKbps: bitrateBudget.maxVideoKbps,
        chunkSize,
        workDir,
        outputPath: videoOnly,
        tag: "doc",
      });
    } else {
      await concatVideoFilesCopy(shotPaths, videoOnly, workDir, "doc");
    }

    await runFfmpeg(buildSwapAudioArgs({
      sourceVideoPath: videoOnly,
      newAudioPath: masterM4a,
      outputVideoPath: input.outputPath,
      subtitleSrtPath: input.subtitleSrtPath,
      durationSeconds: input.durationSeconds,
    }));

    return {
      profile,
      transitionMode,
      shotCount: shotPaths.length,
      outputPath: input.outputPath,
      bitrateBudget,
      audioAudit: mixed.audit,
      stemMeasurements: mixed.measurements,
    };
  } finally {
    await fs.rm(workDir, { recursive: true, force: true }).catch(() => {});
  }
}
