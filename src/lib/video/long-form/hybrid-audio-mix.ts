/**
 * ATOMIVID Fase 11 — Preparación Compartida de Mezcla Híbrida (Paridad Producción / Certificación).
 *
 * Única fuente de verdad para construir `HybridTimelineAudioInputs` tanto desde
 * `src/lib/video/long-form/produce.ts` como desde los runners de certificación
 * (`scripts/v6-fase9-hybrid-cert.ts` / `scripts/v6-fase11-produce-cert.ts`).
 *
 * Garantiza que un cliente reciba EXACTAMENTE la misma arquitectura de 5 buses que
 * el documental certificado:
 *   1. Cama musical normalizada por pista (`-18 LUFS`) con `acrossfade` superpuesto.
 *   2. Bus de ambiente continuo contextual (`elevenlabs-minimal-1` o pista `minimal`).
 *   3. Ventanas de silencio dramático intencional (`narrative_silence`) idénticas.
 *   4. Contador de repeticiones cortas (`cooldownViolations`).
 */
import { spawn } from "node:child_process";
import path from "node:path";
import { redactSignedUrl } from "@/lib/delivery/review-stream";
import { MUSIC_MANIFEST } from "@/lib/providers/music/manifest";
type MusicManifestEntry = (typeof MUSIC_MANIFEST)[number];
import type { AudioMixProfileConfig } from "./audio-engineering";
import { buildNormalizedMusicBed, type HybridTimelineAudioInputs } from "./hybrid-render";

export const DEFAULT_AMBIENCE_TRACK_ID = "elevenlabs-minimal-1";

export type MusicDecisionLike = {
  startSeconds: number;
  endSeconds: number;
  kind: "music" | "ambience_rest" | "narrative_silence";
  trackId: string | null;
  sourceStartSeconds: number;
};

export type SilenceWindow = {
  startSeconds: number;
  endSeconds: number;
};

export type PreparedHybridMix = {
  audioInputs: HybridTimelineAudioInputs;
  bedStats: { normalizedTracks: number; cueSegments: number };
  ambienceTrackId: string | null;
  dramaticSilenceWindows: SilenceWindow[];
};

function runFfmpeg(args: string[]): Promise<void> {
  return new Promise((resolve, reject) => {
    const p = spawn("ffmpeg", args);
    let stderr = "";
    p.stderr.on("data", (d) => (stderr += d));
    p.on("error", (err) => reject(new Error(redactSignedUrl(err.message))));
    p.on("close", (code) => {
      if (code === 0) resolve();
      else reject(new Error(`ffmpeg ambience exited ${code}: ${redactSignedUrl(stderr.slice(-1200))}`));
    });
  });
}

/**
 * Selecciona la pista licenciada para el bus de ambiente continuo.
 * Prioriza `elevenlabs-minimal-1` y cae a cualquier pista con tono `"minimal"` disponible.
 */
export function resolveAmbienceTrackEntry(
  availableTrackIds: ReadonlySet<string>,
  manifest: readonly MusicManifestEntry[] = MUSIC_MANIFEST,
): MusicManifestEntry | null {
  return (
    manifest.find((t) => t.id === DEFAULT_AMBIENCE_TRACK_ID && availableTrackIds.has(t.id)) ??
    manifest.find((t) => t.tones.includes("minimal") && availableTrackIds.has(t.id)) ??
    null
  );
}

/**
 * Extrae las ventanas de silencio dramático intencional directamente del plan musical.
 * Única fuente para evitar que certificación y producción evalúen ventanas distintas.
 */
export function extractDramaticSilenceWindows(
  decisions: readonly MusicDecisionLike[],
  extraWindows: readonly SilenceWindow[] = [],
): SilenceWindow[] {
  const combined: SilenceWindow[] = [
    ...decisions
      .filter((d) => d.kind === "narrative_silence" && d.endSeconds > d.startSeconds)
      .map((d) => ({ startSeconds: d.startSeconds, endSeconds: d.endSeconds })),
    ...extraWindows.filter((w) => w.endSeconds > w.startSeconds),
  ];
  combined.sort((a, b) => a.startSeconds - b.startSeconds || a.endSeconds - b.endSeconds);
  const deduped: SilenceWindow[] = [];
  for (const w of combined) {
    const last = deduped.at(-1);
    if (last && Math.abs(last.startSeconds - w.startSeconds) < 0.05 && Math.abs(last.endSeconds - w.endSeconds) < 0.05) {
      continue;
    }
    deduped.push({ startSeconds: w.startSeconds, endSeconds: w.endSeconds });
  }
  return deduped;
}

/**
 * Construye una cama ambiental continua normalizada (48 kHz estéreo PCM, `-18 LUFS`)
 * a partir de una pista licenciada de `MUSIC_MANIFEST` (USD 0).
 */
export async function buildContinuousAmbienceBed(input: {
  sourcePath: string;
  totalDurationSeconds: number;
  outputWavPath: string;
  targetLufs?: number;
}): Promise<string> {
  const targetLufs = input.targetLufs ?? -18.0;
  await runFfmpeg([
    "-y",
    "-stream_loop",
    "-1",
    "-i",
    input.sourcePath,
    "-t",
    Math.max(1, input.totalDurationSeconds).toFixed(3),
    "-af",
    `aresample=48000,loudnorm=I=${targetLufs}:TP=-2.0:LRA=11`,
    "-ar",
    "48000",
    "-ac",
    "2",
    "-c:a",
    "pcm_s16le",
    input.outputWavPath,
  ]);
  return input.outputWavPath;
}

/**
 * Prepara de forma idéntica para producción y certificación todos los inputs de audio
 * requeridos por `renderHybridTimeline()`.
 */
export async function prepareHybridMixInputs(input: {
  decisions: MusicDecisionLike[];
  trackPathsById: Map<string, string>;
  narrationPath: string;
  totalDurationSeconds: number;
  profile: AudioMixProfileConfig;
  narrationGaps: SilenceWindow[];
  extraDramaticSilenceWindows?: SilenceWindow[];
  shortRepeatCount: number;
  workDir: string;
  sfxPath?: string;
  buildMusicBed?: typeof buildNormalizedMusicBed;
  buildAmbienceBed?: typeof buildContinuousAmbienceBed;
}): Promise<PreparedHybridMix> {
  const musicBedPath = path.join(input.workDir, "music-bed.wav");
  const bedBuilder = input.buildMusicBed ?? buildNormalizedMusicBed;
  const bedStats = await bedBuilder({
    decisions: input.decisions,
    trackPathsById: input.trackPathsById,
    totalDurationSeconds: input.totalDurationSeconds,
    targetTrackLufs: input.profile.perTrackMusicLufs,
    outputWavPath: musicBedPath,
  });

  const ambienceEntry = resolveAmbienceTrackEntry(new Set(input.trackPathsById.keys()));
  let ambiencePath: string | undefined;
  if (ambienceEntry) {
    const sourcePath = input.trackPathsById.get(ambienceEntry.id);
    if (sourcePath) {
      const ambOut = path.join(input.workDir, "ambience-bed.wav");
      const ambBuilder = input.buildAmbienceBed ?? buildContinuousAmbienceBed;
      ambiencePath = await ambBuilder({
        sourcePath,
        totalDurationSeconds: input.totalDurationSeconds,
        outputWavPath: ambOut,
        targetLufs: input.profile.perTrackMusicLufs,
      });
    }
  }

  const dramaticSilenceWindows = extractDramaticSilenceWindows(
    input.decisions,
    input.extraDramaticSilenceWindows ?? [],
  );

  const audioInputs: HybridTimelineAudioInputs = {
    narrationPath: input.narrationPath,
    musicBedPath,
    ...(ambiencePath ? { ambiencePath } : {}),
    ...(input.sfxPath ? { sfxPath: input.sfxPath } : {}),
    narrationGaps: input.narrationGaps,
    dramaticSilenceWindows,
    shortRepeatCount: input.shortRepeatCount,
  };

  return {
    audioInputs,
    bedStats,
    ambienceTrackId: ambiencePath && ambienceEntry ? ambienceEntry.id : null,
    dramaticSilenceWindows,
  };
}
