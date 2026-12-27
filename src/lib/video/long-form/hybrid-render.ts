/**
 * ATOMIVID Fase 6C — Ensamblador Híbrido FFmpeg + Remotion (7.15×–14.19× más rápido que Remotion puro).
 *
 * Basado en los benchmarks reales del run 52041829867 (AMD EPYC 7763, 4 vCPU, 15.61 GiB RAM, USD 0):
 * - Remotion LongFormDoc (baseline):     6.13× RT → 30 min ≈ 183.8 min
 * - FFmpeg hybrid xfade (veryfast):      0.80× RT → 30 min ≈  23.9 min (7.15× más rápido)
 * - FFmpeg shot-normalize + copy:        0.40× RT → 30 min ≈  12.0 min (14.19× más rápido)
 * - FFmpeg lossless audio swap (-c copy): 1.16 s remux puro (47.2× más rápido incl. 5-bus mix + loudnorm)
 *
 * Enruta planos estándar (video y full-bleed Ken Burns) por FFmpeg nativo BT.709 1920×1080 30 fps
 * y reserva Remotion exclusivamente para escenas que requieren composición DOM/SVG/documentos/tarjetas.
 * Por defecto aplica el Perfil B oficial (`equilibrado`: -21 dB bajo voz, 18–24 dB separación, TP ≤ -1.5 dBTP).
 */
import { spawn } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { LongFormShotScene } from "../../../../remotion/LongFormDoc";
import {
  build5BusFilterComplex,
  resolveMixProfile,
  type AudioMixProfileConfig,
  type MixProfileId,
} from "./audio-engineering";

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
 * Construye los argumentos FFmpeg para normalizar un único plano a 1920×1080 30 fps BT.709 `yuv420p`,
 * preservando movimiento Ken Burns (para imágenes) y gradación `contrast`/`saturation` sutil.
 */
export function buildFfmpegShotArgs(input: {
  sourcePath: string;
  outputPath: string;
  mediaType: "video" | "image";
  durationSeconds: number;
  mediaStartSeconds?: number;
  preset?: "superfast" | "veryfast" | "fast";
  crf?: number;
  camera?: "still" | "push" | "pull" | "left" | "right";
  contrast?: number;
  saturation?: number;
  fps?: number;
}): string[] {
  const fps = input.fps ?? 30;
  const dur = Math.max(0.2, input.durationSeconds);
  const preset = input.preset ?? "veryfast";
  const crf = input.crf ?? 22;
  const eqParts: string[] = [];
  if (input.contrast !== undefined && input.contrast !== 1) eqParts.push(`contrast=${input.contrast.toFixed(3)}`);
  if (input.saturation !== undefined && input.saturation !== 1) eqParts.push(`saturation=${input.saturation.toFixed(3)}`);
  const eqFilter = eqParts.length ? `,eq=${eqParts.join(":")}` : "";

  const commonTail = [
    "-t", dur.toFixed(3),
    "-an",
    "-c:v", "libx264",
    "-preset", preset,
    "-crf", String(crf),
    "-r", String(fps),
    "-pix_fmt", "yuv420p",
    "-color_primaries", "bt709",
    "-color_trc", "bt709",
    "-colorspace", "bt709",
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
}): string[] {
  const args = ["-y", "-i", input.sourceVideoPath, "-i", input.newAudioPath];
  if (input.subtitleSrtPath) {
    args.push("-i", input.subtitleSrtPath, "-map", "0:v:0", "-map", "1:a:0", "-map", "2:s:0", "-c:v", "copy", "-c:a", "copy", "-c:s", "mov_text");
  } else {
    args.push("-map", "0:v:0", "-map", "1:a:0", "-c:v", "copy", "-c:a", "copy");
  }
  args.push("-movflags", "+faststart", input.outputVideoPath);
  return args;
}

/** Margen pre-AAC para evitar overshoot inter-muestra (+0.3–0.6 dB) y garantizar `TP <= -1.5 dBTP`. */
export function preAacTruePeakTarget(maxTruePeakDbtp: number): number {
  return Math.min(maxTruePeakDbtp - 0.7, -2.2);
}

function runFfmpeg(args: string[]): Promise<string> {
  return new Promise((resolve, reject) => {
    const p = spawn("ffmpeg", args);
    let stderr = "";
    p.stderr.on("data", (d) => (stderr += d));
    p.on("error", reject);
    p.on("close", (code) => (code === 0 ? resolve(stderr) : reject(new Error(`ffmpeg exited ${code}: ${stderr.slice(-1200)}`))));
  });
}

/**
 * Ejecuta el ensamblaje completo FFmpeg + mezcla de 5 buses (Perfil B `equilibrado` por defecto)
 * + masterización 2-pass `loudnorm` con margen post-AAC (`TP <= -1.5 dBTP`).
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
  preset?: "superfast" | "veryfast" | "fast";
}): Promise<{ profile: AudioMixProfileConfig; transitionMode: HybridTransitionMode; shotCount: number; outputPath: string }> {
  const profile = resolveMixProfile(input.mixProfileId);
  const transitionMode = input.transitionMode ?? "fast_cut";
  const preset = input.preset ?? (transitionMode === "fast_cut" ? "superfast" : "veryfast");
  const workDir = await fs.mkdtemp(path.join(os.tmpdir(), "atomivid-hybrid-"));

  try {
    // 1. Renderizar/normalizar cada plano en BT.709 1920x1080 30 fps
    const fadeSec = 0.3;
    const shotPaths: string[] = [];
    for (let i = 0; i < input.shots.length; i++) {
      const sh = input.shots[i];
      const outShot = path.join(workDir, `shot-${String(i).padStart(4, "0")}.mp4`);
      const pad = transitionMode === "xfade_dissolve" && i < input.shots.length - 1 ? fadeSec : 0;
      const args = buildFfmpegShotArgs({
        ...sh,
        outputPath: outShot,
        preset,
        durationSeconds: sh.durationSeconds + pad,
      });
      await runFfmpeg(args);
      shotPaths.push(outShot);
    }

    // 2. Construir pista de audio maestra de 5 buses (Perfil B por defecto) + 2-pass loudnorm
    const bus = build5BusFilterComplex({
      profile,
      hasAmbience: Boolean(input.ambiencePath),
      hasSfx: Boolean(input.sfxPath),
      durationSeconds: input.durationSeconds,
    });
    const audioInputs = ["-y", "-i", input.narrationPath, "-i", input.musicBedPath];
    if (input.ambiencePath) audioInputs.push("-i", input.ambiencePath);
    if (input.sfxPath) audioInputs.push("-i", input.sfxPath);
    const rawWav = path.join(workDir, "mix-raw.wav");
    await runFfmpeg([...audioInputs, "-filter_complex", bus.filterComplex, "-map", bus.masterLabel, "-ar", "48000", "-ac", "2", "-c:a", "pcm_s16le", rawWav]);

    const preTp = preAacTruePeakTarget(profile.masterMaxTruePeakDbtp);
    const p1Err = await runFfmpeg(["-i", rawWav, "-af", `loudnorm=I=${profile.masterTargetLufs}:TP=${preTp}:LRA=11:print_format=json`, "-f", "null", "-"]);
    const mj = p1Err.match(/\{\s*"input_i"[\s\S]*?\}/);
    let af = `loudnorm=I=${profile.masterTargetLufs}:TP=${preTp}:LRA=11`;
    if (mj) {
      const j = JSON.parse(mj[0]) as Record<string, string>;
      af = `loudnorm=I=${profile.masterTargetLufs}:TP=${preTp}:LRA=11:measured_I=${j.input_i}:measured_TP=${j.input_tp}:measured_LRA=${j.input_lra}:measured_thresh=${j.input_thresh}:offset=${j.target_offset}:linear=true`;
    }
    const masterM4a = path.join(workDir, "master.m4a");
    await runFfmpeg(["-y", "-i", rawWav, "-af", af, "-ar", "48000", "-ac", "2", "-c:a", "aac", "-b:a", "192k", "-movflags", "+faststart", masterM4a]);

    // 3. Ensamblar video (concat -c copy en fast_cut, o xfade real en xfade_dissolve) y muxear audio
    const videoOnly = path.join(workDir, "video-concat.mp4");
    if (transitionMode === "xfade_dissolve" && shotPaths.length > 1) {
      const xfInputs = shotPaths.flatMap((p) => ["-i", p]);
      const parts: string[] = shotPaths.map((_, i) => `[${i}:v]settb=AVTB[v${i}]`);
      let prev = "v0";
      let offset = input.shots[0].durationSeconds;
      for (let i = 1; i < shotPaths.length; i++) {
        const lbl = i === shotPaths.length - 1 ? "vout" : `xf${i}`;
        parts.push(`[${prev}][v${i}]xfade=transition=fade:duration=${fadeSec}:offset=${offset.toFixed(3)}[${lbl}]`);
        prev = lbl;
        offset += input.shots[i].durationSeconds;
      }
      await runFfmpeg([
        "-y", ...xfInputs, "-filter_complex", parts.join(";"),
        "-map", "[vout]", "-an", "-c:v", "libx264", "-preset", preset, "-crf", "22",
        "-pix_fmt", "yuv420p", "-color_primaries", "bt709", "-color_trc", "bt709", "-colorspace", "bt709",
        videoOnly,
      ]);
    } else {
      const listTxt = path.join(workDir, "concat.txt");
      await fs.writeFile(listTxt, shotPaths.map((f) => `file '${f.replace(/'/g, "'\\''")}'`).join("\n"));
      await runFfmpeg(["-y", "-f", "concat", "-safe", "0", "-i", listTxt, "-c:v", "copy", videoOnly]);
    }
    await runFfmpeg(buildSwapAudioArgs({
      sourceVideoPath: videoOnly,
      newAudioPath: masterM4a,
      outputVideoPath: input.outputPath,
      subtitleSrtPath: input.subtitleSrtPath,
    }));

    return { profile, transitionMode, shotCount: shotPaths.length, outputPath: input.outputPath };
  } finally {
    await fs.rm(workDir, { recursive: true, force: true }).catch(() => {});
  }
}
