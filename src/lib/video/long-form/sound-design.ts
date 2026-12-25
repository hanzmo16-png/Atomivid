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

export type EntertainmentSfxMap = Partial<Record<"riser" | "impact" | "sub_drop" | "whoosh" | "mystery_pulse", string>>;

export type DramaticSilenceWindow = {
  id: string;
  startSeconds: number;
  endSeconds: number;
  beforeBeatId: string;
  reason: string;
};

export type EntertainmentSoundScore = {
  cues: SoundCue[];
  silenceWindows: DramaticSilenceWindow[];
  diagnostics: SoundDesignDiagnostics & {
    effectCueCount: number;
    dramaticSilenceCount: number;
    dramaticSilenceSeconds: number;
  };
};

/**
 * Partitura de entretenimiento y suspenso sobre el contrato existente `SoundCue[]` de Remotion:
 * - Construye los arcos musicales acotados a `sourceDurationSeconds`.
 * - Inserta silencios dramáticos (caída breve 0.8–1.6 s) justo antes de giros/revelaciones clave
 *   (`twist`, `payoff`, `insight`) para amplificar tensión y sorpresa.
 * - Añade cues `role: "effect"` únicamente para los SFX licenciados provistos en `sfxUrls`
 *   (nunca inventa URLs rotas ni agrega costos).
 */
export function buildEntertainmentSoundScore(input: {
  musicUrl: string;
  durationSeconds: number;
  sourceDurationSeconds?: number;
  beats: SoundDesignBeat[];
  topic: string;
  niche?: DocumentaryNiche | null;
  sfxUrls?: EntertainmentSfxMap;
}): EntertainmentSoundScore {
  const baseMusic = buildDocumentarySoundCues({
    musicUrl: input.musicUrl,
    durationSeconds: input.durationSeconds,
    sourceDurationSeconds: input.sourceDurationSeconds,
    beats: input.beats,
    topic: input.topic,
    niche: input.niche,
  });

  const totalDuration = Math.max(0, input.durationSeconds);
  const silenceWindows: DramaticSilenceWindow[] = [];
  const musicCues: SoundCue[] = [];
  const eventTypes = new Set(["twist", "payoff", "insight"]);

  for (let i = 1; i < input.beats.length; i++) {
    const b = input.beats[i];
    if (!b.type || !eventTypes.has(b.type)) continue;
    const pivot = Math.max(0, Math.min(totalDuration, b.startSeconds));
    const silenceLen = b.type === "payoff" ? 1.4 : 1.0;
    if (pivot < silenceLen + 2) continue;
    const start = round3(pivot - silenceLen);
    const end = round3(pivot);
    const last = silenceWindows[silenceWindows.length - 1];
    if (last && start - last.endSeconds < 20) continue; // espaciar silencios dramáticos >= 20 s
    silenceWindows.push({
      id: `silence-${i + 1}`,
      startSeconds: start,
      endSeconds: end,
      beforeBeatId: b.id,
      reason: `pausa dramática previa a ${b.type}`,
    });
  }

  // Tallar las ventanas de silencio sobre los arcos musicales existentes para que Remotion baje la música a 0.
  let musicIdx = 0;
  for (const cue of baseMusic) {
    let segments: Array<{ start: number; end: number; first: boolean; last: boolean }> = [
      { start: cue.startSeconds, end: cue.endSeconds, first: true, last: true },
    ];
    for (const sw of silenceWindows) {
      const next: typeof segments = [];
      for (const seg of segments) {
        if (sw.endSeconds <= seg.start || sw.startSeconds >= seg.end) {
          next.push(seg);
          continue;
        }
        if (sw.startSeconds - seg.start > 0.25) {
          next.push({ start: seg.start, end: sw.startSeconds, first: seg.first, last: false });
        }
        if (seg.end - sw.endSeconds > 0.25) {
          next.push({ start: sw.endSeconds, end: seg.end, first: false, last: seg.last });
        }
      }
      segments = next;
    }
    for (const seg of segments) {
      musicIdx += 1;
      const span = seg.end - seg.start;
      musicCues.push({
        ...cue,
        id: segments.length === 1 ? cue.id : `${cue.id}-p${musicIdx}`,
        startSeconds: round3(seg.start),
        endSeconds: round3(seg.end),
        fadeInSeconds: round3(Math.min(seg.first ? (cue.fadeInSeconds ?? 1.2) : 0.18, span / 3)),
        fadeOutSeconds: round3(Math.min(seg.last ? (cue.fadeOutSeconds ?? 1.2) : 0.32, span / 3)),
      });
    }
  }

  // Efectos sonoros (SFX) vinculados únicamente a eventos clave y URLs reales provistas.
  const effectCues: SoundCue[] = [];
  const sfx = input.sfxUrls ?? {};
  const addSfx = (key: keyof EntertainmentSfxMap, id: string, start: number, dur: number, gain: number) => {
    const src = sfx[key]?.trim();
    if (!src) return;
    const s = round3(Math.max(0, start));
    const e = round3(Math.min(totalDuration, s + dur));
    if (e - s <= 0.1) return;
    effectCues.push({
      id,
      src,
      role: "effect",
      startSeconds: s,
      endSeconds: e,
      gain: round3(Math.min(1.6, Math.max(0.2, gain))),
      fadeInSeconds: 0.02,
      fadeOutSeconds: 0.12,
      loop: false,
    });
  };

  if (input.beats.length > 0) {
    // Golpe de apertura en los primeros 5 s (gancho cinematográfico).
    addSfx("sub_drop", "sfx-hook-open", 0.2, 2.2, 0.95);
    addSfx("mystery_pulse", "sfx-hook-pulse", 3.5, 2.5, 0.7);
  }
  for (const sw of silenceWindows) {
    addSfx("riser", `sfx-riser-${sw.id}`, Math.max(0, sw.startSeconds - 2.2), 2.2, 0.85);
    addSfx("impact", `sfx-impact-${sw.id}`, sw.endSeconds, 1.8, 1.0);
  }
  for (let i = 1; i < input.beats.length; i++) {
    const b = input.beats[i];
    if (b.type === "context" || b.type === "setup") {
      if (i % 3 === 0) addSfx("whoosh", `sfx-whoosh-${i + 1}`, b.startSeconds - 0.3, 0.9, 0.65);
    }
  }

  const baseDiag = buildSoundDesignDiagnostics(baseMusic, input.durationSeconds);
  const dramaticSilenceSeconds = round3(silenceWindows.reduce((s, w) => s + (w.endSeconds - w.startSeconds), 0));

  return {
    cues: [...musicCues, ...effectCues],
    silenceWindows,
    diagnostics: {
      ...baseDiag,
      effectCueCount: effectCues.length,
      dramaticSilenceCount: silenceWindows.length,
      dramaticSilenceSeconds,
    },
  };
}

function round3(n: number): number {
  return Math.round(n * 1000) / 1000;
}
