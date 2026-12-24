/**
 * Cinematic Engine V6 — Diseño Sonoro Documental por Capítulos (USD 0).
 *
 * Convierte la pista curada existente en una partitura estructurada `SoundCue[]`
 * (compatible con `remotion/long-form-direction.ts` y `validateDirection()`):
 * - Modula la intensidad musical por capítulo/acto según `tension` (`rise`/`release`/`reflection`)
 *   y `emotionalTone` del guion aprobado, sin superar el tope seguro de Remotion (`<= 0.28`).
 * - Aplica crossfades suaves y desplaza `sourceStartSeconds` entre capítulos largos
 *   para romper la monotonía de un loop plano en documentales de 10–30 minutos.
 * - Zero costos adicionales: reutiliza exclusivamente la pista ya obtenida.
 */
import type { SoundCue } from "../../../../remotion/long-form-direction";
import { getNicheProfile, type DocumentaryNiche } from "./niche-profiles";

export type SoundDesignBeat = {
  id: string;
  startSeconds: number;
  endSeconds: number;
  type?: string;
  emotionalTone?: string;
  tension?: "rise" | "release" | "reflection";
};

export function selectNicheMusicStyle(topic: string, niche?: DocumentaryNiche | null): string {
  return getNicheProfile(niche, topic).music.styleHint;
}

function gainForBeat(
  beat: SoundDesignBeat,
  index: number,
  total: number,
  music: ReturnType<typeof getNicheProfile>["music"],
): number {
  const tone = (beat.emotionalTone ?? "").toLowerCase();
  if (index === 0 || beat.type === "hook") {
    return clampGain(music.baseGain * 1.08);
  }
  if (index === total - 1 || beat.type === "payoff" || beat.type === "outro") {
    return clampGain(music.climaxGain * 0.96);
  }
  if (beat.tension === "rise" || beat.type === "twist" || tone === "dramatic" || tone === "tense" || tone === "wonder") {
    return clampGain(music.climaxGain);
  }
  if (beat.tension === "reflection" || beat.tension === "release" || tone === "reflective" || tone === "calm") {
    return clampGain(music.reflectionGain);
  }
  return clampGain(music.baseGain);
}

function clampGain(v: number): number {
  return Math.round(Math.min(1.6, Math.max(0.45, v)) * 1000) / 1000;
}

/**
 * Construye `SoundCue[]` chapter-aware para Remotion a partir de la pista curada y
 * los tiempos reales (medidos con ffprobe) de los beats del documental.
 *
 * Garantías de contrato (`validateDirection` en `remotion/long-form-direction.ts`):
 * - `0 <= startSeconds < endSeconds <= durationSeconds`
 * - `0 <= gain <= 2`, `fadeInSeconds >= 0`, `fadeOutSeconds >= 0`, `sourceStartSeconds >= 0`
 * - IDs únicos y `loop: true` para cubrir capítulos largos sin silencios abruptos.
 */
export function buildDocumentarySoundCues(input: {
  musicUrl: string;
  durationSeconds: number;
  /** Real duration of the music source file (measured with ffprobe); wraps offsets safely inside the track. */
  sourceDurationSeconds?: number;
  beats: SoundDesignBeat[];
  topic: string;
  niche?: DocumentaryNiche | null;
}): SoundCue[] {
  const src = input.musicUrl.trim();
  const totalDuration = Math.max(0, input.durationSeconds);
  if (!src || totalDuration <= 0) return [];

  const profile = getNicheProfile(input.niche, input.topic);
  const validBeats = input.beats
    .map((b) => ({
      ...b,
      startSeconds: Math.max(0, Math.min(totalDuration, b.startSeconds)),
      endSeconds: Math.max(0, Math.min(totalDuration, b.endSeconds)),
    }))
    .filter((b) => b.endSeconds - b.startSeconds >= 1);

  if (validBeats.length < 2) {
    const fade = Math.min(profile.music.crossfadeSeconds, totalDuration / 3);
    return [
      {
        id: "score-main",
        src,
        role: "music",
        startSeconds: 0,
        endSeconds: round3(totalDuration),
        sourceStartSeconds: 0,
        gain: clampGain(profile.music.baseGain),
        fadeInSeconds: round3(fade),
        fadeOutSeconds: round3(fade),
        loop: true,
      },
    ];
  }

  // Agrupa beats consecutivos con el mismo nivel energético (o capítulos cortos < 30s)
  // para crear arcos musicales naturales de 30–180 s en vez de cortar cada pocos segundos.
  type ChapterArc = {
    startSeconds: number;
    endSeconds: number;
    gain: number;
    weightedDuration: number;
    chapterIndex: number;
  };
  const arcs: ChapterArc[] = [];
  for (let i = 0; i < validBeats.length; i++) {
    const beat = validBeats[i];
    const beatDur = Math.max(1, beat.endSeconds - beat.startSeconds);
    const gain = gainForBeat(beat, i, validBeats.length, profile.music);
    const prev = arcs[arcs.length - 1];
    const isBoundary = i === 0 || i === validBeats.length - 1;
    const sameEnergy = prev && Math.abs(prev.gain - gain) < 0.08;
    const prevTooShort = prev && prev.endSeconds - prev.startSeconds < 30;
    if (prev && !isBoundary && (sameEnergy || prevTooShort)) {
      const totalDur = prev.weightedDuration + beatDur;
      prev.gain = round3((prev.gain * prev.weightedDuration + gain * beatDur) / totalDur);
      prev.weightedDuration = totalDur;
      prev.endSeconds = beat.endSeconds;
    } else {
      arcs.push({
        startSeconds: prev ? prev.endSeconds : 0,
        endSeconds: beat.endSeconds,
        gain,
        weightedDuration: beatDur,
        chapterIndex: arcs.length,
      });
    }
  }
  if (arcs.length > 0) {
    arcs[0].startSeconds = 0;
    arcs[arcs.length - 1].endSeconds = totalDuration;
  }

  const baseCrossfade = Math.min(2.4, Math.max(0.8, profile.music.crossfadeSeconds));
  const cues: SoundCue[] = [];

  for (let i = 0; i < arcs.length; i++) {
    const arc = arcs[i];
    const prevArc = i > 0 ? arcs[i - 1] : undefined;
    const nextArc = i < arcs.length - 1 ? arcs[i + 1] : undefined;
    const crossfadeForDelta = (other: ChapterArc | undefined) => {
      if (!other) return baseCrossfade;
      const delta = Math.abs(arc.gain - other.gain);
      // Pivotes emocionales fuertes (p. ej. clímax → reflexión, delta >= 0.35) usan fundido más largo y orgánico.
      const factor = delta >= 0.35 ? 1.65 : delta >= 0.2 ? 1.25 : 1.0;
      return Math.min(4.0, baseCrossfade * factor);
    };
    const inCrossfade = crossfadeForDelta(prevArc);
    const outCrossfade = crossfadeForDelta(nextArc);
    const startSeconds = i === 0 ? 0 : Math.max(0, arc.startSeconds - inCrossfade / 2);
    const endSeconds = i === arcs.length - 1 ? totalDuration : Math.min(totalDuration, arc.endSeconds + outCrossfade / 2);
    const span = endSeconds - startSeconds;
    if (span <= 0.1) continue;

    const fadeIn = Math.min(i === 0 ? Math.min(1.4, baseCrossfade) : inCrossfade, span / 3);
    const fadeOut = Math.min(i === arcs.length - 1 ? Math.min(2.0, baseCrossfade) : outCrossfade, span / 3);
    // Desplaza el punto de entrada en la pista con paso amplio (37 s), siempre acotado a la duración REAL
    // del archivo de audio con margen >= min(10 s, 20%) para que Remotion <Audio loop trimBefore> nunca
    // reciba un <Loop durationInFrames <= 0>. Si sourceDurationSeconds se pasa inválido/0, usa 0 seguro.
    let sourceStartSeconds: number;
    if (input.sourceDurationSeconds === undefined) {
      sourceStartSeconds = (i * 37) % 120;
    } else if (!Number.isFinite(input.sourceDurationSeconds) || input.sourceDurationSeconds <= 0) {
      sourceStartSeconds = 0;
    } else {
      const reserveTail = Math.min(10, input.sourceDurationSeconds * 0.2);
      const safeWindow = Math.max(0, input.sourceDurationSeconds - reserveTail);
      sourceStartSeconds = safeWindow > 1 ? round3((i * 37) % safeWindow) : 0;
    }

    cues.push({
      id: `score-arc-${i + 1}`,
      src,
      role: "music",
      startSeconds: round3(startSeconds),
      endSeconds: round3(endSeconds),
      sourceStartSeconds,
      gain: arc.gain,
      fadeInSeconds: round3(fadeIn),
      fadeOutSeconds: round3(fadeOut),
      loop: true,
    });
  }

  return cues;
}

export type SoundDesignDiagnostics = {
  arcCount: number;
  minArcSeconds: number;
  maxArcSeconds: number;
  maxGainDelta: number;
  maxFadeInSeconds: number;
  maxFadeOutSeconds: number;
  distinctSourceStarts: number;
  continuousCoverage: boolean;
  uncoveredGapSeconds: number;
  abruptPivotCount: number;
};

/** Métricas objetivas de continuidad musical y suavidad de transiciones emocionales. */
export function buildSoundDesignDiagnostics(cues: SoundCue[], durationSeconds: number): SoundDesignDiagnostics {
  if (cues.length === 0) {
    return {
      arcCount: 0,
      minArcSeconds: 0,
      maxArcSeconds: 0,
      maxGainDelta: 0,
      maxFadeInSeconds: 0,
      maxFadeOutSeconds: 0,
      distinctSourceStarts: 0,
      continuousCoverage: false,
      uncoveredGapSeconds: round3(Math.max(0, durationSeconds)),
      abruptPivotCount: 0,
    };
  }
  const spans = cues.map((c) => Math.max(0, c.endSeconds - c.startSeconds));
  let maxGainDelta = 0;
  let uncoveredGapSeconds = 0;
  if (cues[0].startSeconds > 0.05) uncoveredGapSeconds += cues[0].startSeconds;
  if (durationSeconds - cues[cues.length - 1].endSeconds > 0.05) uncoveredGapSeconds += durationSeconds - cues[cues.length - 1].endSeconds;
  let abruptPivotCount = 0;
  for (let i = 1; i < cues.length; i++) {
    const delta = Math.abs((cues[i].gain ?? 1) - (cues[i - 1].gain ?? 1));
    maxGainDelta = Math.max(maxGainDelta, delta);
    const gap = cues[i].startSeconds - cues[i - 1].endSeconds;
    if (gap > 0.05) uncoveredGapSeconds += gap;
    const minTransitionFade = Math.min(cues[i].fadeInSeconds ?? 0, cues[i - 1].fadeOutSeconds ?? 0);
    if (delta >= 0.35 && minTransitionFade < 2.5) abruptPivotCount += 1;
  }
  return {
    arcCount: cues.length,
    minArcSeconds: round3(Math.min(...spans)),
    maxArcSeconds: round3(Math.max(...spans)),
    maxGainDelta: round3(maxGainDelta),
    maxFadeInSeconds: round3(Math.max(...cues.map((c) => c.fadeInSeconds ?? 0))),
    maxFadeOutSeconds: round3(Math.max(...cues.map((c) => c.fadeOutSeconds ?? 0))),
    distinctSourceStarts: new Set(cues.map((c) => c.sourceStartSeconds ?? 0)).size,
    continuousCoverage: uncoveredGapSeconds <= 0.05,
    uncoveredGapSeconds: round3(uncoveredGapSeconds),
    abruptPivotCount,
  };
}

function round3(n: number): number {
  return Math.round(n * 1000) / 1000;
}
