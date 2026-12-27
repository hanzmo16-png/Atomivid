/**
 * ATOMIVID Fase 6B — Ingeniería Profesional de Mezcla de 5 Buses y Auditoría Perceptual.
 *
 * Resuelve las causas raíz identificadas por la evaluación humana de Fase 5:
 * - Música demasiado alta (`effectiveMusicDbUnderVoice: -15 dB` con `gapLift: 1.15` → pumping).
 * - Elevación automática de la música en cada respiración o pausa gramatical (`>= 0.40 s`).
 * - Ausencia de normalización individual LUFS por pista antes de mezclar.
 * - Falta de ecualización dinámica / recorte de banda vocal (`300 Hz – 3.5 kHz`).
 * - Calificación 100/100 sustentada en parámetros teóricos en lugar de stems reales.
 *
 * Arquitectura de 5 buses independientes:
 *   1. `narration` (prioridad absoluta — voz Brian preservada íntegra)
 *   2. `music`     (normalizada por pista, -5 a -7 dB respecto de Fase 5, recorte vocal + control graves)
 *   3. `ambience`  (cama sutil y continua para descanso auditivo)
 *   4. `sfx`       (efectos discretos y pertinentes, ducked bajo voz)
 *   5. `master`    (-16 a -14 LUFS integrados, TP <= -1.5 dBTP, limitador suave)
 */
export type MixProfileId = "sobrio" | "equilibrado" | "inmersivo";

export type AudioBusName = "narration" | "music" | "ambience" | "sfx" | "master";

export type PauseKind =
  | "breath"
  | "grammatical_pause"
  | "dramatic_pause"
  | "scene_transition"
  | "chapter_transition"
  | "narrative_close";

export type ClassifiedPause = {
  startSeconds: number;
  endSeconds: number;
  durationSeconds: number;
  kind: PauseKind;
  /** Incremento máximo permitido (dB) sobre el nivel de música bajo voz. 0 en respiraciones/comas. */
  maxMusicLiftDb: number;
  attackSeconds: number;
  releaseSeconds: number;
};

export type AudioMixProfileConfig = {
  id: MixProfileId;
  label: string;
  description: string;
  /** Nivel de música relativo a voz (dB negativos; Fase 5 usaba -15 dB). */
  musicUnderVoiceDb: number;
  /** Rango objetivo de separación perceptual voz-sobre-música durante narración. */
  targetSeparationDbMin: number;
  targetSeparationDbMax: number;
  /** Nivel de ambiente relativo a voz (dB). */
  ambienceUnderVoiceDb: number;
  /** Nivel de SFX relativo a voz (dB). */
  sfxUnderVoiceDb: number;
  /** Tope absoluto de recuperación musical durante pausas dramáticas/transiciones (dB). */
  maxPauseLiftDb: number;
  /** Loudness objetivo para normalizar CADA pista musical ANTES de mezclar. */
  perTrackMusicLufs: number;
  /** Objetivo integrado del master final (YouTube/documental). */
  masterTargetLufs: number;
  /** True peak máximo permitido del master final. */
  masterMaxTruePeakDbtp: number;
  /** Parámetros de compresión sidechain (natural, sin pumping). */
  sidechain: {
    threshold: number;
    ratio: number;
    attackMs: number;
    releaseMs: number;
    makeup: number;
  };
  /** Recorte suave en banda vocal del bus musical (evita competir con Brian). */
  musicEq: {
    highpassHz: number;
    lowShelfGainDb: number;
    midCarve1200Db: number;
    presenceCarve2800Db: number;
    highShelfHz: number;
    highShelfGainDb: number;
  };
};

/**
 * Tres perfiles calibrados A/B/C:
 * - A (`sobrio`):      -24 dB bajo voz (-9 dB vs Fase 5), máximo descanso, mínima fatiga.
 * - B (`equilibrado`): -23 dB bajo voz (-8 dB vs Fase 5; calibrado tras Fase 10: -21 dB midió 17.7 dB, -23 dB apunta a ~19.7–20 dB en [18, 24] dB), emocional y variado, Brian dominante.
 * - C (`inmersivo`):   -19.5 dB bajo voz (-4.5 dB vs Fase 5), más atmósfera y profundidad, sin competir.
 */
export const AUDIO_MIX_PROFILES: Record<MixProfileId, AudioMixProfileConfig> = {
  sobrio: {
    id: "sobrio",
    label: "A — Documental Sobrio",
    description: "Música muy discreta, narración completamente dominante, mayor uso de silencios y mínimo cansancio auditivo.",
    musicUnderVoiceDb: -24.0,
    targetSeparationDbMin: 21,
    targetSeparationDbMax: 26,
    ambienceUnderVoiceDb: -31.0,
    sfxUnderVoiceDb: -18.0,
    maxPauseLiftDb: 2.5,
    perTrackMusicLufs: -18.0,
    masterTargetLufs: -16.0,
    masterMaxTruePeakDbtp: -1.5,
    sidechain: { threshold: 0.025, ratio: 4.5, attackMs: 45, releaseMs: 650, makeup: 1.0 },
    musicEq: { highpassHz: 95, lowShelfGainDb: -2.0, midCarve1200Db: -4.5, presenceCarve2800Db: -3.5, highShelfHz: 9000, highShelfGainDb: -1.5 },
  },
  equilibrado: {
    id: "equilibrado",
    label: "B — Cinematográfica Equilibrada",
    description: "Música emocional y variada con presencia sutil, transiciones naturales y narración de Brian claramente dominante.",
    musicUnderVoiceDb: -22.5,
    targetSeparationDbMin: 18,
    targetSeparationDbMax: 24,
    ambienceUnderVoiceDb: -26.0,
    sfxUnderVoiceDb: -15.5,
    maxPauseLiftDb: 3.5,
    perTrackMusicLufs: -18.0,
    masterTargetLufs: -15.5,
    masterMaxTruePeakDbtp: -1.5,
    sidechain: { threshold: 0.06, ratio: 2.4, attackMs: 50, releaseMs: 850, makeup: 1.0 },
    musicEq: { highpassHz: 85, lowShelfGainDb: -1.5, midCarve1200Db: -3.5, presenceCarve2800Db: -2.5, highShelfHz: 10000, highShelfGainDb: -1.0 },
  },
  inmersivo: {
    id: "inmersivo",
    label: "C — Cinematográfica Inmersiva",
    description: "Mayor riqueza ambiental y diseño sonoro selectivo manteniendo la voz siempre inteligible y libre de fatiga.",
    musicUnderVoiceDb: -19.5,
    targetSeparationDbMin: 17,
    targetSeparationDbMax: 22,
    ambienceUnderVoiceDb: -25.0,
    sfxUnderVoiceDb: -14.0,
    maxPauseLiftDb: 4.5,
    perTrackMusicLufs: -18.0,
    masterTargetLufs: -15.0,
    masterMaxTruePeakDbtp: -1.5,
    sidechain: { threshold: 0.035, ratio: 3.4, attackMs: 35, releaseMs: 480, makeup: 1.0 },
    musicEq: { highpassHz: 75, lowShelfGainDb: -1.0, midCarve1200Db: -3.0, presenceCarve2800Db: -2.2, highShelfHz: 11000, highShelfGainDb: -0.5 },
  },
};

/** Perfil comercial oficial aprobado por el propietario (2026-12-27): Perfil B — Cinematográfica Equilibrada. */
export const DEFAULT_DOCUMENTARY_MIX_PROFILE: MixProfileId = "equilibrado";

/** Resuelve un perfil de mezcla por id, cayendo al default oficial Perfil B (`equilibrado`). */
export function resolveMixProfile(id?: MixProfileId | null): AudioMixProfileConfig {
  if (id && id in AUDIO_MIX_PROFILES) return AUDIO_MIX_PROFILES[id];
  return AUDIO_MIX_PROFILES[DEFAULT_DOCUMENTARY_MIX_PROFILE];
}

/** Conversión dB → amplitud lineal. */
export function dbToLinear(db: number): number {
  return Math.pow(10, db / 20);
}

/** Conversión amplitud lineal → dB (clamped). */
export function linearToDb(lin: number): number {
  if (!Number.isFinite(lin) || lin <= 0) return -96;
  return Math.round(20 * Math.log10(lin) * 10) / 10;
}

/**
 * Clasifica cada hueco narrativo en una de 6 categorías para impedir
 * que la música suba en respiraciones o comas breves (causa principal de pumping en Fase 5).
 */
export function classifyNarrationPause(input: {
  startSeconds: number;
  endSeconds: number;
  totalDurationSeconds: number;
  isSceneBoundary?: boolean;
  isChapterBoundary?: boolean;
  profile?: AudioMixProfileConfig;
}): ClassifiedPause {
  const dur = Math.max(0, input.endSeconds - input.startSeconds);
  const maxLift = input.profile?.maxPauseLiftDb ?? AUDIO_MIX_PROFILES.equilibrado.maxPauseLiftDb;

  if (input.totalDurationSeconds - input.endSeconds <= 0.15 && dur >= 0.8) {
    return { startSeconds: input.startSeconds, endSeconds: input.endSeconds, durationSeconds: dur, kind: "narrative_close", maxMusicLiftDb: Math.min(maxLift + 1.0, 5.0), attackSeconds: 0.45, releaseSeconds: 1.0 };
  }
  if (input.isChapterBoundary && dur >= 0.7) {
    return { startSeconds: input.startSeconds, endSeconds: input.endSeconds, durationSeconds: dur, kind: "chapter_transition", maxMusicLiftDb: maxLift, attackSeconds: 0.35, releaseSeconds: 0.7 };
  }
  if (input.isSceneBoundary && dur >= 1.0) {
    return { startSeconds: input.startSeconds, endSeconds: input.endSeconds, durationSeconds: dur, kind: "scene_transition", maxMusicLiftDb: Math.min(maxLift, 3.0), attackSeconds: 0.35, releaseSeconds: 0.65 };
  }
  if (dur >= 0.95) {
    return { startSeconds: input.startSeconds, endSeconds: input.endSeconds, durationSeconds: dur, kind: "dramatic_pause", maxMusicLiftDb: Math.min(maxLift * 0.75, 2.5), attackSeconds: 0.3, releaseSeconds: 0.55 };
  }
  if (dur >= 0.45) {
    // Pausa gramatical: NO elevar música automáticamente.
    return { startSeconds: input.startSeconds, endSeconds: input.endSeconds, durationSeconds: dur, kind: "grammatical_pause", maxMusicLiftDb: 0, attackSeconds: 0.25, releaseSeconds: 0.45 };
  }
  // Respiración: NO tocar el nivel musical.
  return { startSeconds: input.startSeconds, endSeconds: input.endSeconds, durationSeconds: dur, kind: "breath", maxMusicLiftDb: 0, attackSeconds: 0.2, releaseSeconds: 0.4 };
}

/**
 * Construye la cadena de filtros FFmpeg para el bus musical + ducking sidechain + EQ vocal + master final.
 * Input 0: narración (`[0:a]`). Input 1: bus de música ya pre-normalizado (`[1:a]`).
 * Input 2 (opcional): bus de ambiente (`[2:a]`). Input 3 (opcional): bus de SFX (`[3:a]`).
 */
export function build5BusFilterComplex(input: {
  profile: AudioMixProfileConfig;
  hasAmbience: boolean;
  hasSfx: boolean;
  durationSeconds: number;
  fadeInSeconds?: number;
  fadeOutSeconds?: number;
}): { filterComplex: string; masterLabel: string; musicBusGainDb: number; ambienceBusGainDb: number; sfxBusGainDb: number } {
  const p = input.profile;
  const fadeIn = Math.max(0.2, input.fadeInSeconds ?? 1.2);
  const fadeOut = Math.max(0.4, input.fadeOutSeconds ?? 2.2);
  const fadeOutStart = Math.max(0, input.durationSeconds - fadeOut);

  const parts: string[] = [
    // Bus 1: Narración limpia (preserva naturalidad y pronunciación de Brian; control suave de sub-graves)
    `[0:a]aresample=48000,highpass=f=65,asplit=2[narr_mix][narr_sc]`,

    // Bus 2: Música normalizada → control de graves + recorte dinámico en banda vocal + sidechain natural
    `[1:a]aresample=48000,highpass=f=${p.musicEq.highpassHz},lowshelf=f=180:g=${p.musicEq.lowShelfGainDb},equalizer=f=1200:t=q:w=1.8:g=${p.musicEq.midCarve1200Db},equalizer=f=2800:t=q:w=2.0:g=${p.musicEq.presenceCarve2800Db},treble=f=${p.musicEq.highShelfHz}:g=${p.musicEq.highShelfGainDb},volume=${p.musicUnderVoiceDb}dB,afade=t=in:st=0:d=${fadeIn.toFixed(2)},afade=t=out:st=${fadeOutStart.toFixed(2)}:d=${fadeOut.toFixed(2)}[mus_pre]`,
    `[mus_pre][narr_sc]sidechaincompress=threshold=${p.sidechain.threshold}:ratio=${p.sidechain.ratio}:attack=${p.sidechain.attackMs}:release=${p.sidechain.releaseMs}:makeup=${p.sidechain.makeup}[mus_ducked]`,
  ];

  const mixLabels = ["[narr_mix]", "[mus_ducked]"];
  if (input.hasAmbience) {
    parts.push(`[2:a]aresample=48000,highpass=f=110,lowpass=f=6500,volume=${p.ambienceUnderVoiceDb}dB,afade=t=in:st=0:d=1.5,afade=t=out:st=${fadeOutStart.toFixed(2)}:d=${fadeOut.toFixed(2)}[amb_bus]`);
    mixLabels.push("[amb_bus]");
  }
  if (input.hasSfx) {
    const sfxIdx = input.hasAmbience ? 3 : 2;
    parts.push(`[${sfxIdx}:a]aresample=48000,highpass=f=45,volume=${p.sfxUnderVoiceDb}dB[sfx_bus]`);
    mixLabels.push("[sfx_bus]");
  }

  // Bus 5: Suma controlada + limitador de picos (el loudness final se fija con 2-pass loudnorm sin subir música artificialmente)
  const limitLinear = dbToLinear(p.masterMaxTruePeakDbtp).toFixed(4);
  parts.push(`${mixLabels.join("")}amix=inputs=${mixLabels.length}:normalize=0:dropout_transition=0,alimiter=limit=${limitLinear}:attack=5:release=60[master_out]`);

  return {
    filterComplex: parts.join(";"),
    masterLabel: "[master_out]",
    musicBusGainDb: p.musicUnderVoiceDb,
    ambienceBusGainDb: p.ambienceUnderVoiceDb,
    sfxBusGainDb: p.sfxUnderVoiceDb,
  };
}

export type PerceptualStemMeasurements = {
  /** Medición real sobre el stem de narración solo (dBFS / LUFS). */
  narrationMeanDb: number | null;
  narrationLufs: number | null;
  /** Medición real sobre el stem de música ya duckeada durante voz (dBFS). */
  musicUnderVoiceMeanDb: number | null;
  /** Medición real sobre el stem de música en pausas (dBFS). */
  musicInPauseMeanDb: number | null;
  /** Medición real sobre el master final (LUFS y dBTP). */
  masterIntegratedLufs: number | null;
  masterTruePeakDbtp: number | null;
  /** Rango dinámico real (LRA) del master. */
  masterLra: number | null;
  /** Número de reutilizaciones de pista con intervalo < 8 min. */
  shortRepeatCount: number;
};

export type PerceptualMixAuditResult = {
  passed: boolean;
  /** Separación real medida voz-sobre-música durante narración (dB). */
  voiceOverMusicSeparationDb: number | null;
  /** Salto real de la música entre voz y pausas (dB). Evita pumping. */
  musicPauseJumpDb: number | null;
  pumpingRisk: "low" | "moderate" | "high" | "unmeasured";
  fatigueRisk: "low" | "moderate" | "high" | "unmeasured";
  findings: string[];
  source: "measured_stems" | "partial_unverified";
};

/**
 * Audita la mezcla real con mediciones de stems — **nunca** otorga 100/100 por valores teóricos.
 */
export function auditPerceptualMix(m: PerceptualStemMeasurements, profile: AudioMixProfileConfig): PerceptualMixAuditResult {
  const findings: string[] = [];
  const hasStems = m.narrationMeanDb !== null && m.musicUnderVoiceMeanDb !== null;
  const sep = hasStems ? round1(m.narrationMeanDb! - m.musicUnderVoiceMeanDb!) : null;
  const pauseJump = m.musicInPauseMeanDb !== null && m.musicUnderVoiceMeanDb !== null
    ? round1(m.musicInPauseMeanDb - m.musicUnderVoiceMeanDb)
    : null;

  let pumpingRisk: PerceptualMixAuditResult["pumpingRisk"] = "unmeasured";
  if (pauseJump !== null) {
    if (pauseJump <= profile.maxPauseLiftDb + 0.8) pumpingRisk = "low";
    else if (pauseJump <= profile.maxPauseLiftDb + 2.5) {
      pumpingRisk = "moderate";
      findings.push(`Salto musical en pausas moderado (+${pauseJump} dB > +${profile.maxPauseLiftDb} dB).`);
    } else {
      pumpingRisk = "high";
      findings.push(`Riesgo alto de pumping: la música salta +${pauseJump} dB en pausas.`);
    }
  }

  let fatigueRisk: PerceptualMixAuditResult["fatigueRisk"] = "unmeasured";
  if (sep !== null) {
    const lowSep = sep < profile.targetSeparationDbMin - 1.5;
    if (!lowSep && m.shortRepeatCount === 0 && pumpingRisk !== "high") fatigueRisk = "low";
    else if (sep < 14 || m.shortRepeatCount >= 2 || pumpingRisk === "high") fatigueRisk = "high";
    else fatigueRisk = "moderate";
  }

  if (sep === null) {
    findings.push("No hay stems medidos: no puede certificarse la separación voz/música solo con parámetros teóricos.");
  } else if (sep < profile.targetSeparationDbMin - 1.5) {
    findings.push(`Separación voz/música insuficiente (${sep} dB < ${profile.targetSeparationDbMin} dB objetivo en perfil ${profile.id}).`);
  }
  if (m.masterTruePeakDbtp !== null && m.masterTruePeakDbtp > profile.masterMaxTruePeakDbtp + 0.1) {
    findings.push(`True peak excede el techo (${m.masterTruePeakDbtp} dBTP > ${profile.masterMaxTruePeakDbtp} dBTP).`);
  }
  if (m.masterIntegratedLufs !== null && (m.masterIntegratedLufs < -17.0 || m.masterIntegratedLufs > -13.5)) {
    findings.push(`Loudness integrado fuera de rango documental (${m.masterIntegratedLufs} LUFS; objetivo -16 a -14 LUFS).`);
  }
  if (m.shortRepeatCount > 0) {
    findings.push(`${m.shortRepeatCount} reutilizaciones musicales con separación inferior a 8 minutos.`);
  }

  return {
    passed: hasStems && findings.length === 0,
    voiceOverMusicSeparationDb: sep,
    musicPauseJumpDb: pauseJump,
    pumpingRisk,
    fatigueRisk,
    findings,
    source: hasStems ? "measured_stems" : "partial_unverified",
  };
}

function round1(v: number): number {
  return Math.round(v * 10) / 10;
}
