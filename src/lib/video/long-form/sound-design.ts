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

/** Debe coincidir exactamente con `CINEMA_AUDIO_LEVELS` en `remotion/long-form-direction.ts`. */
export const CINEMA_MIX_LEVELS = {
  musicBase: 0.145,
  speechMusicGainCap: 1.15,
  ambienceBase: 0.065,
  effectBase: 0.28,
  effectSpeechDuck: 0.52,
  gapLift: 1.15,
  ambienceGapLift: 0.7,
  duckAttackSeconds: 0.18,
  duckReleaseSeconds: 0.45,
  speechBusCap: 0.28,
  busCap: 0.55,
} as const;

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

export type SoundtrackMood = "tension" | "cinematic" | "reflective" | "wonder" | "ambience";

export type SoundtrackTrackInput = {
  id: string;
  url: string;
  /** Duración real del archivo (medida con ffprobe); acota `sourceStartSeconds` para evitar `<Loop>` negativo. */
  sourceDurationSeconds: number;
  mood: SoundtrackMood;
  title?: string;
  author?: string;
  license?: string;
};

export type SoundtrackSelectionEntry = {
  id: string;
  mood: SoundtrackMood;
};

/**
 * Paleta curada de pistas reales YA licenciadas en `MUSIC_MANIFEST` (bucket `music-library`, USD 0).
 * Combina distintas identidades sonoras (tensión, épica cinematográfica, reflexión, asombro y atmósfera
 * minimalista/espacial) para eliminar la monotonía de repetir una sola pista durante todo el video.
 */
export function selectEntertainmentSoundtrackPalette(
  niche: DocumentaryNiche | null | undefined,
  topic: string,
): SoundtrackSelectionEntry[] {
  const resolved = getNicheProfile(niche, topic).id;
  if (resolved === "science_universe" || resolved === "mystery") {
    return [
      { id: "elevenlabs-tension-1", mood: "tension" },
      { id: "elevenlabs-cinematic-1", mood: "cinematic" },
      { id: "elevenlabs-reflective-1", mood: "reflective" },
      { id: "elevenlabs-tension-2", mood: "tension" },
      { id: "elevenlabs-cinematic-2", mood: "wonder" },
      { id: "elevenlabs-minimal-1", mood: "ambience" },
    ];
  }
  if (resolved === "history" || resolved === "biography") {
    return [
      { id: "elevenlabs-cinematic-1", mood: "cinematic" },
      { id: "elevenlabs-tension-1", mood: "tension" },
      { id: "elevenlabs-reflective-2", mood: "reflective" },
      { id: "elevenlabs-cinematic-2", mood: "wonder" },
      { id: "elevenlabs-minimal-2", mood: "ambience" },
    ];
  }
  if (resolved === "technology") {
    return [
      { id: "elevenlabs-technology-1", mood: "tension" },
      { id: "elevenlabs-cinematic-1", mood: "cinematic" },
      { id: "elevenlabs-technology-2", mood: "reflective" },
      { id: "elevenlabs-inspirational-2", mood: "wonder" },
      { id: "elevenlabs-minimal-2", mood: "ambience" },
    ];
  }
  return [
    { id: "elevenlabs-tension-1", mood: "tension" },
    { id: "elevenlabs-cinematic-1", mood: "cinematic" },
    { id: "elevenlabs-reflective-1", mood: "reflective" },
    { id: "pixabay-266030", mood: "wonder" },
    { id: "elevenlabs-minimal-1", mood: "ambience" },
  ];
}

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
    mixProfile: "cinema";
    effectCueCount: number;
    dramaticSilenceCount: number;
    dramaticSilenceSeconds: number;
    distinctMusicTrackCount: number;
    distinctMusicTrackIds: string[];
    ambienceCoverageShare: number;
    crescendoArcCount: number;
    crossfadeTransitionCount: number;
    /** Nivel efectivo promedio de la música bajo narración en dB relativos a voz (`0.94`). */
    effectiveMusicDbUnderVoice: number;
  };
};

function desiredMoodForBeat(beat: SoundDesignBeat, index: number, total: number): Exclude<SoundtrackMood, "ambience"> {
  const tone = (beat.emotionalTone ?? "").toLowerCase();
  if (index === 0 || beat.type === "hook") return "tension";
  if (index === total - 1 || beat.type === "payoff") return "cinematic";
  if (beat.type === "twist" || beat.tension === "rise" || tone === "tense" || tone === "dramatic") return "tension";
  if (tone === "wonder" || tone === "hopeful" || beat.type === "insight") return "wonder";
  if (beat.tension === "reflection" || beat.tension === "release" || tone === "reflective" || tone === "calm") return "reflective";
  return index % 2 === 0 ? "cinematic" : "reflective";
}

function safeSourceStart(trackIndex: number, sourceDurationSeconds: number): number {
  if (!Number.isFinite(sourceDurationSeconds) || sourceDurationSeconds <= 0) return 0;
  const reserveTail = Math.min(10, sourceDurationSeconds * 0.2);
  const safeWindow = Math.max(0, sourceDurationSeconds - reserveTail);
  return safeWindow > 1 ? round3((trackIndex * 29) % safeWindow) : 0;
}

function carveSilenceSegments(
  startSeconds: number,
  endSeconds: number,
  silenceWindows: DramaticSilenceWindow[],
): Array<{ start: number; end: number; first: boolean; last: boolean }> {
  let segments: Array<{ start: number; end: number; first: boolean; last: boolean }> = [
    { start: startSeconds, end: endSeconds, first: true, last: true },
  ];
  for (const sw of silenceWindows) {
    const next: typeof segments = [];
    for (const seg of segments) {
      if (sw.endSeconds <= seg.start || sw.startSeconds >= seg.end) {
        next.push(seg);
        continue;
      }
      if (sw.startSeconds - seg.start > 0.3) {
        next.push({ start: seg.start, end: sw.startSeconds, first: seg.first, last: false });
      }
      if (seg.end - sw.endSeconds > 0.3) {
        next.push({ start: sw.endSeconds, end: seg.end, first: false, last: seg.last });
      }
    }
    segments = next;
  }
  return segments;
}

/**
 * Partitura cinematográfica de entretenimiento sobre `SoundCue[]` (`mixProfile: "cinema"`):
 * - **Mezcla audible real**: base `0.22` bajo voz de Brian (`0.94`, ~−12.6 dB) con swell hasta
 *   `0.34` en pausas — nunca el antiguo −20 dB enterrado.
 * - **Variedad musical real**: rota múltiples pistas licenciadas de `MUSIC_MANIFEST` según la
 *   emoción de cada acto/beat (evita repetir la misma pista de forma consecutiva).
 * - **Atmósfera inmersiva**: añade un bed continuo `role: "ambience"` (textura espacial/minimalista)
 *   cuando se provee una pista de ambiente en `musicTracks`.
 * - **Dinámica y crescendos**: divide arcos largos de tensión/revelación en sub-arcos ascendentes
 *   con crossfades fluidos (2.2–3.0 s) y silencios dramáticos (1.0–1.4 s) previos a giros clave.
 */
export function buildEntertainmentSoundScore(input: {
  musicUrl: string;
  durationSeconds: number;
  sourceDurationSeconds?: number;
  beats: SoundDesignBeat[];
  topic: string;
  niche?: DocumentaryNiche | null;
  sfxUrls?: EntertainmentSfxMap;
  /** Pistas adicionales licenciadas (música por emoción + atmósfera `ambience`). USD 0 desde `MUSIC_MANIFEST`. */
  musicTracks?: SoundtrackTrackInput[];
}): EntertainmentSoundScore {
  const totalDuration = Math.max(0, input.durationSeconds);
  const profile = getNicheProfile(input.niche, input.topic);
  const silenceWindows: DramaticSilenceWindow[] = [];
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

  // Separar pistas musicales de la pista de atmósfera (`ambience`).
  const rawTracks = (input.musicTracks ?? []).filter((t) => t.url.trim().length > 0);
  const ambiencePool = rawTracks.filter((t) => t.mood === "ambience");
  const musicPool: SoundtrackTrackInput[] = rawTracks.filter((t) => t.mood !== "ambience");
  if (musicPool.length === 0 && input.musicUrl.trim()) {
    musicPool.push({
      id: "primary-track",
      url: input.musicUrl.trim(),
      sourceDurationSeconds: input.sourceDurationSeconds ?? 0,
      mood: "cinematic",
    });
  }

  // Construir arcos por beat (o bloques de ~45–60 s si un beat es largo), rotando pistas distintas.
  type PlannedArc = {
    startSeconds: number;
    endSeconds: number;
    track: SoundtrackTrackInput;
    gain: number;
    isCrescendo: boolean;
  };
  const validBeats = input.beats
    .map((b) => ({
      ...b,
      startSeconds: Math.max(0, Math.min(totalDuration, b.startSeconds)),
      endSeconds: Math.max(0, Math.min(totalDuration, b.endSeconds)),
    }))
    .filter((b) => b.endSeconds - b.startSeconds >= 1);

  const sourceBeats: SoundDesignBeat[] =
    validBeats.length > 0
      ? validBeats
      : totalDuration > 0
        ? [{ id: "full-score", startSeconds: 0, endSeconds: totalDuration, type: "context", emotionalTone: "mysterious" }]
        : [];

  const plannedArcs: PlannedArc[] = [];
  let prevTrackId: string | null = null;
  let rotationCursor = 0;

  const pickTrack = (mood: Exclude<SoundtrackMood, "ambience">): SoundtrackTrackInput => {
    const sameMood = musicPool.filter((t) => t.mood === mood);
    const candidates = sameMood.length > 0 ? sameMood : musicPool;
    // Evitar repetir la misma pista consecutivamente siempre que existan >= 2 pistas distintas.
    const nonRepeat = candidates.filter((t) => t.id !== prevTrackId);
    const pool = nonRepeat.length > 0 ? nonRepeat : musicPool.filter((t) => t.id !== prevTrackId);
    const chosenPool = pool.length > 0 ? pool : candidates;
    const chosen = chosenPool[rotationCursor % chosenPool.length];
    rotationCursor += 1;
    prevTrackId = chosen.id;
    return chosen;
  };

  for (let i = 0; i < sourceBeats.length; i++) {
    const b = sourceBeats[i];
    const mood = desiredMoodForBeat(b, i, sourceBeats.length);
    const track = pickTrack(mood);
    const baseGain = gainForBeat(b, i, sourceBeats.length, profile.music);
    const span = b.endSeconds - b.startSeconds;
    const shouldCrescendo = (b.type === "hook" || b.type === "twist" || b.type === "payoff" || b.tension === "rise") && span >= 16;

    if (shouldCrescendo) {
      // Sub-arcos ascendentes (construcción -> tensión -> clímax) para emoción progresiva real.
      const split = round3(b.startSeconds + span * 0.55);
      plannedArcs.push({
        startSeconds: b.startSeconds,
        endSeconds: split,
        track,
        gain: round3(Math.max(0.78, Math.min(1.15, baseGain * 0.88))),
        isCrescendo: false,
      });
      plannedArcs.push({
        startSeconds: split,
        endSeconds: b.endSeconds,
        track,
        gain: round3(Math.max(1.05, Math.min(1.42, baseGain * 1.16))),
        isCrescendo: true,
      });
    } else {
      plannedArcs.push({
        startSeconds: b.startSeconds,
        endSeconds: b.endSeconds,
        track,
        gain: round3(Math.max(0.78, Math.min(1.38, baseGain))),
        isCrescendo: false,
      });
    }
  }

  // Emitir cues musicales con crossfades fluidos (overlap seguro de 1.8–2.5 s) y silencios dramáticos.
  const musicCues: SoundCue[] = [];
  const usedTrackIds = new Set<string>();
  let crossfadeTransitionCount = 0;
  let crescendoArcCount = 0;
  let musicIdx = 0;
  let weightedGainSum = 0;
  let totalMusicSeconds = 0;

  for (let i = 0; i < plannedArcs.length; i++) {
    const arc = plannedArcs[i];
    const isLast = i === plannedArcs.length - 1;
    const prevDifferent = i > 0 && plannedArcs[i - 1].track.id !== arc.track.id;
    const nextDifferent = !isLast && plannedArcs[i + 1].track.id !== arc.track.id;
    const overlap = prevDifferent || nextDifferent ? 2.2 : 0;
    const extStart = i === 0 ? 0 : Math.max(0, arc.startSeconds - overlap / 2);
    const extEnd = isLast ? totalDuration : Math.min(totalDuration, arc.endSeconds + overlap / 2);
    if (nextDifferent) crossfadeTransitionCount += 1;
    if (arc.isCrescendo) crescendoArcCount += 1;
    usedTrackIds.add(arc.track.id);

    const segments = carveSilenceSegments(extStart, extEnd, silenceWindows);
    const srcStart = safeSourceStart(i, arc.track.sourceDurationSeconds);
    for (const seg of segments) {
      musicIdx += 1;
      const span = seg.end - seg.start;
      if (span <= 0.15) continue;
      const fadeIn = seg.first ? (i === 0 ? 0.8 : prevDifferent ? 2.0 : 1.0) : 0.2;
      const fadeOut = seg.last ? (isLast ? 1.8 : nextDifferent ? 2.0 : 1.0) : 0.28;
      musicCues.push({
        id: `cinema-music-${musicIdx}`,
        src: arc.track.url,
        role: "music",
        mixProfile: "cinema",
        startSeconds: round3(seg.start),
        endSeconds: round3(seg.end),
        sourceStartSeconds: srcStart,
        gain: arc.gain,
        fadeInSeconds: round3(Math.min(fadeIn, span / 3)),
        fadeOutSeconds: round3(Math.min(fadeOut, span / 3)),
        loop: true,
      });
      weightedGainSum += arc.gain * span;
      totalMusicSeconds += span;
    }
  }

  // Capa de atmósfera inmersiva (`role: "ambience"`): textura espacial continua debajo de la música.
  const ambienceCues: SoundCue[] = [];
  let ambienceSeconds = 0;
  if (ambiencePool.length > 0 && totalDuration > 0) {
    const ambSegments = carveSilenceSegments(0, totalDuration, silenceWindows);
    ambSegments.forEach((seg, idx) => {
      const span = seg.end - seg.start;
      if (span <= 0.25) return;
      const ambTrack = ambiencePool[idx % ambiencePool.length];
      ambienceCues.push({
        id: `cinema-ambience-${idx + 1}`,
        src: ambTrack.url,
        role: "ambience",
        mixProfile: "cinema",
        startSeconds: round3(seg.start),
        endSeconds: round3(seg.end),
        sourceStartSeconds: safeSourceStart(idx, ambTrack.sourceDurationSeconds),
        gain: 1.0,
        fadeInSeconds: round3(Math.min(seg.first ? 1.5 : 0.25, span / 3)),
        fadeOutSeconds: round3(Math.min(seg.last ? 2.0 : 0.35, span / 3)),
        loop: true,
      });
      ambienceSeconds += span;
    });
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
      mixProfile: "cinema",
      startSeconds: s,
      endSeconds: e,
      gain: round3(Math.min(1.6, Math.max(0.2, gain))),
      fadeInSeconds: 0.02,
      fadeOutSeconds: 0.12,
      loop: false,
    });
  };

  if (input.beats.length > 0) {
    addSfx("sub_drop", "sfx-hook-open", 0.2, 2.2, 1.0);
    addSfx("mystery_pulse", "sfx-hook-pulse", 3.5, 2.5, 0.78);
  }
  for (const sw of silenceWindows) {
    addSfx("riser", `sfx-riser-${sw.id}`, Math.max(0, sw.startSeconds - 2.2), 2.2, 0.92);
    addSfx("impact", `sfx-impact-${sw.id}`, sw.endSeconds, 1.8, 1.08);
  }
  for (let i = 1; i < input.beats.length; i++) {
    const b = input.beats[i];
    if (b.type === "context" || b.type === "setup") {
      if (i % 3 === 0) addSfx("whoosh", `sfx-whoosh-${i + 1}`, b.startSeconds - 0.3, 0.9, 0.72);
    }
  }

  const baseDiag = buildSoundDesignDiagnostics(musicCues, totalDuration);
  const dramaticSilenceSeconds = round3(silenceWindows.reduce((s, w) => s + (w.endSeconds - w.startSeconds), 0));
  const avgGain = totalMusicSeconds > 0 ? weightedGainSum / totalMusicSeconds : 0;
  // Amplitud lineal efectiva bajo voz de Brian (0.145 * min(avgGain, speechMusicGainCap)) frente a voz (0.94).
  const effectiveSpeechGain = Math.min(avgGain, CINEMA_MIX_LEVELS.speechMusicGainCap);
  const effectiveMusicDbUnderVoice =
    avgGain > 0 ? Math.round(20 * Math.log10((CINEMA_MIX_LEVELS.musicBase * effectiveSpeechGain) / 0.94) * 10) / 10 : -96;
  const nonSilenceDuration = Math.max(1, totalDuration - dramaticSilenceSeconds);
  const ambienceCoverageShare = Math.round(Math.min(1, ambienceSeconds / nonSilenceDuration) * 1000) / 1000;

  return {
    cues: [...musicCues, ...ambienceCues, ...effectCues],
    silenceWindows,
    diagnostics: {
      ...baseDiag,
      mixProfile: "cinema",
      effectCueCount: effectCues.length,
      dramaticSilenceCount: silenceWindows.length,
      dramaticSilenceSeconds,
      distinctMusicTrackCount: usedTrackIds.size,
      distinctMusicTrackIds: [...usedTrackIds],
      ambienceCoverageShare,
      crescendoArcCount,
      crossfadeTransitionCount,
      effectiveMusicDbUnderVoice,
    },
  };
}

/** Extrae `mean_volume: -XX.X dB` desde stderr de `ffmpeg -af volumedetect`. */
export function parseVolumeDetectMeanDb(stderr: string): number | null {
  const match = stderr.match(/mean_volume:\s*(-?\d+(?:\.\d+)?|-inf)\s*dB/i);
  if (!match) return null;
  if (match[1].toLowerCase() === "-inf") return -96;
  const value = Number(match[1]);
  return Number.isFinite(value) ? value : null;
}

/** Suma duraciones de silencios detectados por `ffmpeg -af silencedetect`. */
export function parseSilenceDetectTotalSeconds(stderr: string): number {
  let total = 0;
  const re = /silence_duration:\s*(\d+(?:\.\d+)?)/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(stderr)) !== null) {
    const d = Number(m[1]);
    if (Number.isFinite(d) && d > 0) total += d;
  }
  return round3(total);
}

export type FinalMp4AudioAuditResult = {
  status: "verified_audible" | "imperceptible_music" | "dead_silence_detected" | "unverified";
  audible: boolean;
  overallMeanDb: number | null;
  /** Nivel real medido dentro de huecos de narración (excluyendo silencios dramáticos intencionales). */
  gapMeanDb: number | null;
  sampledGapCount: number;
  unintendedSilenceSeconds: number | null;
  reasons: string[];
};

/**
 * Verificación objetiva directa sobre el audio REAL del MP4 final:
 * - Si no hay música (o está enterrada a < −36 dBFS), los huecos de narración caen en silencio digital (< −48 dBFS).
 * - Si la banda sonora cinematográfica es realmente audible, los huecos normales mantienen presencia entre −32 y −10 dBFS.
 * - Un video con silencios muertos no intencionales (>= 2.0 s) queda rechazado.
 */
export function evaluateFinalMp4AudioAudibility(input: {
  overallMeanDb: number | null;
  gapMeanDb: number | null;
  sampledGapCount: number;
  unintendedSilenceSeconds: number | null;
  minGapAudibleDb?: number;
  maxUnintendedSilenceSeconds?: number;
}): FinalMp4AudioAuditResult {
  const minGapDb = input.minGapAudibleDb ?? -36;
  const maxDeadSilence = input.maxUnintendedSilenceSeconds ?? 2.0;
  const reasons: string[] = [];

  if (input.overallMeanDb === null && input.gapMeanDb === null) {
    return {
      status: "unverified",
      audible: false,
      overallMeanDb: null,
      gapMeanDb: null,
      sampledGapCount: input.sampledGapCount,
      unintendedSilenceSeconds: input.unintendedSilenceSeconds,
      reasons: ["No se pudo medir el audio real del MP4 final (¿falta ffmpeg o archivo sin pista de audio?)."],
    };
  }
  if (input.unintendedSilenceSeconds !== null && input.unintendedSilenceSeconds >= maxDeadSilence) {
    reasons.push(
      `Silencio muerto no intencional detectado en el MP4 final (${input.unintendedSilenceSeconds.toFixed(2)} s >= ${maxDeadSilence} s).`,
    );
    return {
      status: "dead_silence_detected",
      audible: false,
      overallMeanDb: input.overallMeanDb,
      gapMeanDb: input.gapMeanDb,
      sampledGapCount: input.sampledGapCount,
      unintendedSilenceSeconds: input.unintendedSilenceSeconds,
      reasons,
    };
  }
  if (input.gapMeanDb === null || input.sampledGapCount === 0) {
    return {
      status: "unverified",
      audible: false,
      overallMeanDb: input.overallMeanDb,
      gapMeanDb: null,
      sampledGapCount: input.sampledGapCount,
      unintendedSilenceSeconds: input.unintendedSilenceSeconds,
      reasons: ["No había huecos de narración medibles fuera de pausas dramáticas para confirmar música de fondo en el MP4 final."],
    };
  }
  if (input.gapMeanDb < minGapDb) {
    reasons.push(
      `Música de fondo imperceptible en el MP4 final: energía en pausas de narración = ${input.gapMeanDb.toFixed(1)} dBFS (mínimo obligatorio ${minGapDb} dBFS).`,
    );
    return {
      status: "imperceptible_music",
      audible: false,
      overallMeanDb: input.overallMeanDb,
      gapMeanDb: input.gapMeanDb,
      sampledGapCount: input.sampledGapCount,
      unintendedSilenceSeconds: input.unintendedSilenceSeconds,
      reasons,
    };
  }
  return {
    status: "verified_audible",
    audible: true,
    overallMeanDb: input.overallMeanDb,
    gapMeanDb: input.gapMeanDb,
    sampledGapCount: input.sampledGapCount,
    unintendedSilenceSeconds: input.unintendedSilenceSeconds,
    reasons: [],
  };
}

function round3(n: number): number {
  return Math.round(n * 1000) / 1000;
}

// Fase 6: Perfil B oficial (`equilibrado`), ingeniería de 5 buses y memoria musical global (>= 8 min cooldown).
export {
  AUDIO_MIX_PROFILES,
  DEFAULT_DOCUMENTARY_MIX_PROFILE,
  resolveMixProfile,
  build5BusFilterComplex,
  classifyNarrationPause,
  auditPerceptualMix,
  type MixProfileId,
  type AudioMixProfileConfig,
  type PerceptualMixAuditResult,
} from "./audio-engineering";
export {
  DOCUMENTARY_EMOTIONS,
  DEFAULT_MUSIC_MEMORY_RULES,
  analyzeBeatEmotionLocal,
  acousticSimilarityScore,
  detectSimilarTracks,
  enrichManifestTrack,
  planDocumentaryMusicTimeline,
  type DocumentaryEmotion,
  type ExtendedMusicTrackEntry,
  type MusicTimelinePlan,
} from "./music-intelligence";

