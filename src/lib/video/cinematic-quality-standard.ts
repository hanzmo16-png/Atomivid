/**
 * ATOMIVID — Estándar Cinematográfico Permanente V1 (#320).
 *
 * Denominación oficial: ATOMIVID_PREMIUM_CINEMATIC_QUALITY_STANDARD_V1
 * Perfil de referencia aprobado por Hans (2-ene-2027):
 *   PREMIUM_REELS_GOLDEN_MASTER_V1 — "¿Y si la humanidad ya fue destruida seis veces?"
 *   ID: c1a00013-0000-4000-8000-000000002026 | Run: 53312182594 | CI: 53312185133
 *   SHA-256 MP4: 4fc2f71179027178a2a131222a09d32968e28c72f09fd7a8ac2551f592bbb6e4
 *
 * REGLAS INMUTABLES:
 * - Prohibido degradar silenciosamente la calidad para ahorrar costos o tiempo.
 * - Prohibido sobrescribir, eliminar o purgar en caché los originales protegidos.
 * - Solo una aprobación explícita del propietario puede sustituir esta referencia.
 * - Sin archivos multimedia pesados en Git (solo manifiesto verificable).
 */

export const STANDARD_VERSION = "ATOMIVID_PREMIUM_CINEMATIC_QUALITY_STANDARD_V1" as const;
export const QUALITY_POLICY_VERSION = "1.0.0" as const;
export const ART_DIRECTION_VERSION = "1.0.0" as const;
export const AUDIO_POLICY_VERSION = "1.0.0" as const;
export const SUBTITLE_POLICY_VERSION = "1.0.0" as const;
export const GOLDEN_MASTER_HASH = "4fc2f71179027178a2a131222a09d32968e28c72f09fd7a8ac2551f592bbb6e4" as const;

export const PROTECTED_REFERENCE_IDS = Object.freeze([
  "c1a00013-0000-4000-8000-000000002026", // PREMIUM_REELS_GOLDEN_MASTER_V1 (Seis Veces)
  "c1a0000f-0000-4000-8000-000000002026", // NEFILIM V3 Épica
  "c1a0000e-0000-4000-8000-000000002026", // NEFILIM V2
  "c1a0000d-0000-4000-8000-000000002026", // NEFILIM V1
  "c1a0000c-0000-4000-8000-000000002026", // Civilizaciones V2
  "c1a0000b-0000-4000-8000-000000002026", // Extraterrestres V2
] as const);

export function isProtectedReferenceId(id: string | null | undefined): boolean {
  if (!id) return false;
  return (PROTECTED_REFERENCE_IDS as readonly string[]).includes(id.trim());
}

export function assertNotProtectedOverwrite(id: string, operation: string): void {
  if (isProtectedReferenceId(id)) {
    throw new Error(
      `GOLDEN_MASTER_PROTECTED: operación "${operation}" bloqueada sobre referencia protegida "${id}". ` +
      `Solo una aprobación explícita del propietario puede modificar o sustituir este activo.`,
    );
  }
}

export const PREMIUM_REELS_GOLDEN_MASTER_V1 = Object.freeze({
  id: "PREMIUM_REELS_GOLDEN_MASTER_V1",
  standardVersion: STANDARD_VERSION,
  policyVersion: QUALITY_POLICY_VERSION,
  artDirectionVersion: ART_DIRECTION_VERSION,
  audioPolicyVersion: AUDIO_POLICY_VERSION,
  subtitlePolicyVersion: SUBTITLE_POLICY_VERSION,
  ownerApproved: true,
  ownerApprovedBy: "Hans Cristian Moreno Sierra",
  ownerApprovedAt: "2027-01-02",
  title: "¿Y si la humanidad ya fue destruida seis veces?",
  channel: "Crónicas y Misterios del Universo",
  requestId: "c1a00013-0000-4000-8000-000000002026",
  implementationSha: "12f94bb3fa070353dd962d602055aadd8b348667",
  productionRunId: "53312182594",
  verifyRunId: "53312185133",
  artifactId: "18470708424",
  mp4Sha256: GOLDEN_MASTER_HASH,
  mp4SizeMiB: 13.93,
  storageMp4Path: "c1a00013-0000-4000-8000-000000002026/output/final.mp4",
  storageSrtPath: "c1a00013-0000-4000-8000-000000002026/output/subtitles.es.srt",
  format: Object.freeze({
    aspect: "9:16",
    width: 1080,
    height: 1920,
    fps: 30,
    videoCodec: "h264",
    audioCodec: "aac",
    audioSampleRateHz: 48000,
  }),
  metrics: Object.freeze({
    finalDurationSeconds: 57.58,
    narrationDurationSeconds: 56.79,
    totalCompositions: 15,
    recraftV4Images: 14,
    runwayGen45HeroSeconds: 10,
    avgStillDurationSeconds: 3.4,
    hookMaxSeconds: 2,
    heygenUsed: false,
    subtitleCues: 21,
    subtitleMaxLines: 2,
    subtitleMarginBottomPct: 0.18,
    subtitlePixelVerified: true,
    negativeControlRejected: true,
    pixelDiffPct: Object.freeze({ start: 14.87, center: 16.724, end: 18.66 }),
    faceDiffPct: Object.freeze({ start: 0.01, center: 0.003, end: 0 }),
  }),
  audio: Object.freeze({
    voiceName: "Brian",
    voiceId: "nPczCjzI2devNBz1zQrb",
    language: "es",
    targetIntegratedLufs: -16,
    targetTruePeakDbtp: -1.5,
    duckingThreshold: 0.02,
    duckingRatio: 8,
    musicVolumeDb: -14,
  }),
  providers: Object.freeze({
    creativeDirector: "gemini-3.5-flash-lite",
    imageProvider: "recraft-v4-standard",
    videoProvider: "runway-gen4.5",
    voiceProvider: "elevenlabs",
  }),
  economics: Object.freeze({
    basis: "MEASURED_LEDGER",
    geminiUsd: 0,
    ttsUsd: 0.1682,
    images14Usd: 0.56,
    runwayHero10sUsd: 1.2,
    heygenUsd: 0,
    totalUsd: 1.9282,
    hardCapUsd: 2.5,
  }),
  nonReproducibleNotes: Object.freeze([
    "El SRTHash y el JSON de respuesta bruta de Gemini viven en Storage privado/artifact 18470708424 (no descargables dentro del sandbox por firewall).",
    "El loudness integrado exacto del MP4 final se controla mediante loudnorm=I=-16:TP=-1.5:LRA=11; la medición post-encode exacta queda en el archivo original de Storage.",
  ]),
});

export type LongFormDurationMinutes = 5 | 10 | 15 | 20 | 25 | 30;

export const YOUTUBE_LONG_FORM_CINEMATIC_PREMIUM_V1 = Object.freeze({
  id: "YOUTUBE_LONG_FORM_CINEMATIC_PREMIUM_V1",
  derivedFrom: PREMIUM_REELS_GOLDEN_MASTER_V1.id,
  standardVersion: STANDARD_VERSION,
  supportedDurationsMinutes: Object.freeze([5, 10, 15, 20, 25, 30] as const),
  compositionTargets: Object.freeze({
    5: Object.freeze({ min: 50, max: 75 }),
    10: Object.freeze({ min: 100, max: 150 }),
    15: Object.freeze({ min: 150, max: 225 }),
    20: Object.freeze({ min: 200, max: 300 }),
    25: Object.freeze({ min: 250, max: 375 }),
    30: Object.freeze({ min: 300, max: 450 }),
  }),
  format: Object.freeze({
    aspect: "16:9",
    width: 1920,
    height: 1080,
    fps: 30,
    videoCodec: "h264",
    audioCodec: "aac",
    fullScreenNoLetterbox: true,
  }),
  cinemaUltraFloor: Object.freeze({
    minRealMotionPct: 70, // AI video + stock video ONLY (never Ken Burns zoom!)
    maxSingleImageHoldSec: 7,
    maxDuplicateSharePct: 5,
    minMusicTracksFor10MinPlus: 3,
    maxDurationDeviationPct: 3,
    mandatoryBurnedInSubtitles: true,
    mandatoryDownloadableSrt: true,
    budgetCapUsd: 26,
  }),
  narrativeArcRequired: Object.freeze([
    "hook",
    "narrative_promise",
    "brief_intro",
    "chapters",
    "open_questions",
    "progressive_revelations",
    "intensity_shifts",
    "climax",
    "resolution",
    "cta",
  ] as const),
});

export type CinematicNicheId =
  | "historia"
  | "misterio"
  | "civilizaciones_antiguas"
  | "ciencia"
  | "espacio_universo"
  | "tecnologia"
  | "finanzas_negocios"
  | "psicologia"
  | "motivacion"
  | "religion_espiritualidad"
  | "naturaleza"
  | "documentales"
  | "crimen_investigacion"
  | "educacion"
  | "entretenimiento";

export type NicheArtDirection = {
  niche: CinematicNicheId;
  palette: string;
  lighting: string;
  lenses: string;
  pacing: string;
  mood: string;
};

export const NICHE_ART_DIRECTION_BIBLE: Readonly<Record<CinematicNicheId, NicheArtDirection>> = Object.freeze({
  historia: { niche: "historia", palette: "ámbar cálido, piedra ocre, carbón", lighting: "claroscuro dramático de antorcha y hora dorada", lenses: "35mm anamórfico + planos generales", pacing: "3.5–6s", mood: "solemne y épico" },
  misterio: { niche: "misterio", palette: "azul medianoche, dorado tenue, niebla gris", lighting: "contraluz rim light y haces volumétricos", lenses: "50mm + travellings lentos", pacing: "3–5s", mood: "intrigante y atmosférico" },
  civilizaciones_antiguas: { niche: "civilizaciones_antiguas", palette: "terracota, lapislázuli, bronce envejecido", lighting: "sol rasante desértico y braseros", lenses: "24mm monumental + escala humana", pacing: "3.5–6s", mood: "monumental y ancestral" },
  ciencia: { niche: "ciencia", palette: "azul profundo, cian limpio, plata", lighting: "iluminación de laboratorio limpia y precisa", lenses: "macro 85mm + vistas amplias", pacing: "3.5–5.5s", mood: "riguroso y asombroso" },
  espacio_universo: { niche: "espacio_universo", palette: "negro cósmico, violeta nebular, oro estelar", lighting: "contraste extremo de luz estelar", lenses: "gran angular épico", pacing: "3.5–6s", mood: "sublime y vertiginoso" },
  tecnologia: { niche: "tecnologia", palette: "grafito, azul eléctrico, blanco frío", lighting: "reflejos especulares controlados", lenses: "35mm moderno + detalles macro", pacing: "3–4.5s", mood: "preciso y vanguardista" },
  finanzas_negocios: { niche: "finanzas_negocios", palette: "azul marino, esmeralda sobrio, marfil", lighting: "arquitectónica natural y nítida", lenses: "50mm editorial", pacing: "3–5s", mood: "ejecutivo y confiable" },
  psicologia: { niche: "psicologia", palette: "verde salvia, terracota suave, carbón", lighting: "luz lateral íntima con profundidad", lenses: "85mm retrato con bokeh", pacing: "3.5–5.5s", mood: "empático y reflexivo" },
  motivacion: { niche: "motivacion", palette: "amanecer dorado, azul cielo, contraste alto", lighting: "contraluz inspiradora en exteriores", lenses: "35mm dinámico en movimiento", pacing: "2.5–4s", mood: "enérgico y aspiracional" },
  religion_espiritualidad: { niche: "religion_espiritualidad", palette: "oro sagrado, marfil, sombra cálida", lighting: "rayos cenitales y velas naturales", lenses: "35mm contemplativo", pacing: "4–6.5s", mood: "trascendente y sereno" },
  naturaleza: { niche: "naturaleza", palette: "verde esmeralda, tierra húmeda, azul océano", lighting: "luz natural de alba y tormenta", lenses: "teleobjetivo 200mm + drones", pacing: "3.5–6s", mood: "orgánico y majestuoso" },
  documentales: { niche: "documentales", palette: "tonos fílmicos naturales, contraste moderado", lighting: "realista motivada por locación", lenses: "35mm/50mm cine documental", pacing: "3.5–6s", mood: "auténtico e inmersivo" },
  crimen_investigacion: { niche: "crimen_investigacion", palette: "pizarra fría, ámbar tungsteno, sombras densas", lighting: "luz dura noir y lámpara de escritorio", lenses: "50mm tenso + planos detalle", pacing: "3–5s", mood: "sobrio y de suspenso" },
  educacion: { niche: "educacion", palette: "alto contraste limpio, acentos cálidos", lighting: "pareja y legible sin ruido visual", lenses: "35mm claro + infografías", pacing: "3.5–5.5s", mood: "claro y estimulante" },
  entretenimiento: { niche: "entretenimiento", palette: "saturación cinematográfica controlada", lighting: "dinámica con color keying sutil", lenses: "24mm–85mm variado", pacing: "2.5–4.5s", mood: "vibrante y ágil" },
});

export const PROHIBITED_VISUAL_DEFECTS = Object.freeze([
  "defective_anatomy",
  "deformed_hands",
  "extra_limbs",
  "inconsistent_faces",
  "unjustified_floating_objects",
  "accidental_impossible_perspectives",
  "unreadable_text_in_image",
  "watermarks",
  "duplicate_characters",
  "unrelated_filler_images",
  "excessive_scene_repetition",
  "avoidable_historical_inconsistency",
] as const);

export type MotionKind =
  | "ai_video"
  | "stock_video"
  | "image_animation"
  | "digital_camera_motion"
  | "static_image";

/**
 * Calcula % de movimiento REAL. NUNCA contabiliza zoom/Ken Burns (`digital_camera_motion`)
 * ni imágenes estáticas como video real.
 */
export function calculateRealMotionSharePct(
  segments: readonly { kind: MotionKind; durationSec: number }[],
): { totalSec: number; realVideoSec: number; realMotionPct: number } {
  let totalSec = 0;
  let realVideoSec = 0;
  for (const s of segments) {
    if (!Number.isFinite(s.durationSec) || s.durationSec <= 0) continue;
    totalSec += s.durationSec;
    if (s.kind === "ai_video" || s.kind === "stock_video") {
      realVideoSec += s.durationSec;
    }
  }
  const realMotionPct = totalSec > 0 ? Number(((realVideoSec / totalSec) * 100).toFixed(2)) : 0;
  return { totalSec: Number(totalSec.toFixed(2)), realVideoSec: Number(realVideoSec.toFixed(2)), realMotionPct };
}

/**
 * Construye el grafo FFmpeg de mezcla + sidechain ducking + loudnorm asegurando
 * SIEMPRE `asplit=2[v1][v2]` para prevenir la regresión de `53310409464`.
 */
export function buildSidechainAudioFiltergraph(input: {
  durationSec: number;
  musicVolumeDb?: number;
  duckingThreshold?: number;
  duckingRatio?: number;
  targetLufs?: number;
  targetTruePeakDbtp?: number;
}): string {
  const d = Math.max(0.5, input.durationSec).toFixed(2);
  const mv = input.musicVolumeDb ?? PREMIUM_REELS_GOLDEN_MASTER_V1.audio.musicVolumeDb;
  const th = input.duckingThreshold ?? PREMIUM_REELS_GOLDEN_MASTER_V1.audio.duckingThreshold;
  const ratio = input.duckingRatio ?? PREMIUM_REELS_GOLDEN_MASTER_V1.audio.duckingRatio;
  const lufs = input.targetLufs ?? PREMIUM_REELS_GOLDEN_MASTER_V1.audio.targetIntegratedLufs;
  const tp = input.targetTruePeakDbtp ?? PREMIUM_REELS_GOLDEN_MASTER_V1.audio.targetTruePeakDbtp;
  return (
    `[0:a]aresample=48000,apad=whole_dur=${d},asplit=2[v1][v2];` +
    `[1:a]volume=${mv}dB[m];` +
    `[m][v1]sidechaincompress=threshold=${th}:ratio=${ratio}:attack=25:release=350[md];` +
    `[v2][md]amix=inputs=2:duration=first:normalize=0,loudnorm=I=${lufs}:TP=${tp}:LRA=11[out]`
  );
}

export type RubricScores = {
  narrative: number;
  editorial: number;
  artDirection: number;
  visualQuality: number;
  visualDiversity: number;
  motionAndPacing: number;
  audio: number;
  subtitles: number;
};

export type CriticalDefect =
  | "subtitle_missing_or_failed"
  | "foreign_srt_detected"
  | "anatomical_defect"
  | "watermark_detected"
  | "duration_out_of_tolerance"
  | "overlong_static_image"
  | "audio_clipping"
  | "silent_quality_downgrade";

export function evaluateCinematicQualityRubric(input: {
  scores: RubricScores;
  criticalDefects: readonly CriticalDefect[];
}): {
  overallScore: number;
  passed: boolean;
  failedCategories: string[];
  blockedByCriticalDefects: boolean;
  criticalDefects: CriticalDefect[];
} {
  const s = input.scores;
  const overallScore = Number(
    (
      s.narrative * 0.14 +
      s.editorial * 0.10 +
      s.artDirection * 0.14 +
      s.visualQuality * 0.16 +
      s.visualDiversity * 0.12 +
      s.motionAndPacing * 0.12 +
      s.audio * 0.10 +
      s.subtitles * 0.12
    ).toFixed(1),
  );
  const failedCategories: string[] = [];
  if (overallScore < 90) failedCategories.push(`overall (${overallScore} < 90)`);
  if (s.artDirection < 90) failedCategories.push(`artDirection (${s.artDirection} < 90)`);
  if (s.visualQuality < 90) failedCategories.push(`visualQuality (${s.visualQuality} < 90)`);
  if (s.narrative < 90) failedCategories.push(`narrative (${s.narrative} < 90)`);
  if (s.visualDiversity < 85) failedCategories.push(`visualDiversity (${s.visualDiversity} < 85)`);
  if (s.audio < 90) failedCategories.push(`audio (${s.audio} < 90)`);
  if (s.subtitles < 95) failedCategories.push(`subtitles (${s.subtitles} < 95)`);

  const blockedByCriticalDefects = input.criticalDefects.length > 0;
  return {
    overallScore,
    passed: !blockedByCriticalDefects && failedCategories.length === 0,
    failedCategories,
    blockedByCriticalDefects,
    criticalDefects: [...input.criticalDefects],
  };
}

export type EconomicMatrixEntry = {
  product: "reels_premium" | "youtube_long_form";
  durationLabel: string;
  basis: "MEASURED" | "ESTIMATED" | "MODELED";
  scriptUsd: number;
  voiceUsd: number;
  imagesUsd: number;
  aiVideoUsd: number;
  stockAndMusicUsd: number;
  renderStorageUsd: number;
  retryReserveUsd: number;
  totalCostUsd: number;
  note: string;
};

/**
 * Matriz económica separando explícitamente valores MEDIDOS vs ESTIMADOS/MODELADOS.
 * NUNCA extrapola linealmente el Reel de 60 s a un documental de 30 min.
 */
export function buildGoldenStandardEconomicMatrix(): EconomicMatrixEntry[] {
  return [
    { product: "reels_premium", durationLabel: "15s", basis: "ESTIMATED", scriptUsd: 0, voiceUsd: 0.05, imagesUsd: 0.16, aiVideoUsd: 0.6, stockAndMusicUsd: 0, renderStorageUsd: 0.03, retryReserveUsd: 0.08, totalCostUsd: 0.92, note: "4 Recraft V4 + 5s Gen-4.5 (no piloto ejecutado)." },
    { product: "reels_premium", durationLabel: "30s", basis: "ESTIMATED", scriptUsd: 0, voiceUsd: 0.09, imagesUsd: 0.32, aiVideoUsd: 0.6, stockAndMusicUsd: 0, renderStorageUsd: 0.04, retryReserveUsd: 0.11, totalCostUsd: 1.16, note: "8 Recraft V4 + 5s Gen-4.5 (alternativa eficiente vs V7 $5.51)." },
    { product: "reels_premium", durationLabel: "45s", basis: "ESTIMATED", scriptUsd: 0, voiceUsd: 0.13, imagesUsd: 0.44, aiVideoUsd: 1.2, stockAndMusicUsd: 0, renderStorageUsd: 0.05, retryReserveUsd: 0.18, totalCostUsd: 2.0, note: "11 Recraft V4 + 10s Gen-4.5." },
    { product: "reels_premium", durationLabel: "60s", basis: "MEASURED", scriptUsd: 0, voiceUsd: 0.1682, imagesUsd: 0.56, aiVideoUsd: 1.2, stockAndMusicUsd: 0, renderStorageUsd: 0, retryReserveUsd: 0, totalCostUsd: 1.9282, note: "GOLDEN MASTER V1 medido (Run 53312182594, 57.58s, $0.5718 bajo techo $2.50)." },
    { product: "reels_premium", durationLabel: "90s", basis: "ESTIMATED", scriptUsd: 0.01, voiceUsd: 0.26, imagesUsd: 0.84, aiVideoUsd: 1.2, stockAndMusicUsd: 0, renderStorageUsd: 0.08, retryReserveUsd: 0.24, totalCostUsd: 2.63, note: "21 Recraft V4 + 10s Gen-4.5 (requiere techo >= $2.80)." },
    { product: "youtube_long_form", durationLabel: "5m", basis: "MODELED", scriptUsd: 0.08, voiceUsd: 0.85, imagesUsd: 0.48, aiVideoUsd: 4.05, stockAndMusicUsd: 0, renderStorageUsd: 0.15, retryReserveUsd: 0.56, totalCostUsd: 6.17, note: "Escalado no lineal (fijos + variables) desde Civ V2." },
    { product: "youtube_long_form", durationLabel: "10m", basis: "MODELED", scriptUsd: 0.12, voiceUsd: 1.7, imagesUsd: 0.96, aiVideoUsd: 8.1, stockAndMusicUsd: 0, renderStorageUsd: 0.25, retryReserveUsd: 1.11, totalCostUsd: 12.24, note: "Mínimo 3 pistas musicales." },
    { product: "youtube_long_form", durationLabel: "15m", basis: "MODELED", scriptUsd: 0.15, voiceUsd: 2.55, imagesUsd: 1.28, aiVideoUsd: 10.8, stockAndMusicUsd: 0, renderStorageUsd: 0.35, retryReserveUsd: 1.51, totalCostUsd: 16.64, note: "150–225 composiciones combinando IA + stock." },
    { product: "youtube_long_form", durationLabel: "20m", basis: "MODELED", scriptUsd: 0.18, voiceUsd: 3.4, imagesUsd: 1.6, aiVideoUsd: 13.5, stockAndMusicUsd: 0, renderStorageUsd: 0.45, retryReserveUsd: 1.91, totalCostUsd: 21.04, note: "200–300 composiciones." },
    { product: "youtube_long_form", durationLabel: "22.42m (Civ V2)", basis: "MEASURED", scriptUsd: 0.2, voiceUsd: 4.1, imagesUsd: 1.96, aiVideoUsd: 14.8, stockAndMusicUsd: 0, renderStorageUsd: 0.65, retryReserveUsd: 1.85, totalCostUsd: 23.56, note: "Medición real Civilizaciones V2 (22.42m, 902.51 MiB, 83.65% movimiento real)." },
    { product: "youtube_long_form", durationLabel: "25m", basis: "MODELED", scriptUsd: 0.2, voiceUsd: 4.4, imagesUsd: 1.96, aiVideoUsd: 14.8, stockAndMusicUsd: 0, renderStorageUsd: 0.55, retryReserveUsd: 2.19, totalCostUsd: 24.1, note: "Proyección modelada optimizada bajo techo $26.00 (margen $1.90); NO es medición real." },
    { product: "youtube_long_form", durationLabel: "30m", basis: "MODELED", scriptUsd: 0.24, voiceUsd: 4.95, imagesUsd: 2.16, aiVideoUsd: 15.6, stockAndMusicUsd: 0, renderStorageUsd: 0.7, retryReserveUsd: 2.0, totalCostUsd: 25.65, note: "Proyección modelada no lineal para 30m (NO es medición real); bajo techo $26.00." },
  ];
}
