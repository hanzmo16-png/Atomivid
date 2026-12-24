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

  const crossfade = Math.min(2.4, Math.max(0.8, profile.music.crossfadeSeconds));
  const cues: SoundCue[] = [];

  for (let i = 0; i < arcs.length; i++) {
    const arc = arcs[i];
    const overlapHalf = arcs.length > 1 ? crossfade / 2 : 0;
    const startSeconds = i === 0 ? 0 : Math.max(0, arc.startSeconds - overlapHalf);
    const endSeconds = i === arcs.length - 1 ? totalDuration : Math.min(totalDuration, arc.endSeconds + overlapHalf);
    const span = endSeconds - startSeconds;
    if (span <= 0.1) continue;

    const fadeIn = Math.min(i === 0 ? Math.min(1.4, crossfade) : crossfade, span / 3);
    const fadeOut = Math.min(i === arcs.length - 1 ? Math.min(2.0, crossfade) : crossfade, span / 3);
    // Desplaza el punto de entrada en la pista con paso amplio (37 s mod 120) para evitar repetición mecánica.
    const sourceStartSeconds = (i * 37) % 120;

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

function round3(n: number): number {
  return Math.round(n * 1000) / 1000;
}
