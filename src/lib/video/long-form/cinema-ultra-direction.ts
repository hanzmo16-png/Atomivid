/**
 * Estándar comercial de dirección audiovisual para Long Form (Motion Studio vs Cinema Ultra).
 *
 * Mide y audita sobre la línea de tiempo REAL compuesta / MP4 entregado:
 *   - Segundos y % de video generativo IA (`ai_video`)
 *   - Segundos y % de video real de stock (`stock_video`)
 *   - Segundos y % de imágenes fijas animadas (`still_image`)
 *   - % de movimiento físico auténtico (`ai_video` + `stock_video`)
 *   - Duración media y máxima por toma, y duración máxima de imagen sostenida
 *   - Variedad musical (pistas distintas en el arco narrativo)
 *   - Preservación del audio nativo de video generativo (Veo)
 *
 * Impide aprobar comercialmente una producción Cinema Ultra que en realidad
 * sea una presentación lenta de fotografías con zoompan o un solo bucle musical.
 */

export type CommercialProfileId = "motion_studio" | "cinema_ultra";
export type TimelineShotKind = "ai_video" | "stock_video" | "still_image";

export type TimelineShotRecord = {
  id: string;
  kind: TimelineShotKind;
  durationSeconds: number;
  assetKey: string;
  chapterIndex?: number;
  hasNativeAudio?: boolean;
};

export type DirectionPolicy = {
  profile: CommercialProfileId;
  minAuthenticMotionPct: number;
  maxStillHoldSeconds: number;
  minUniqueMusicTracksLongDoc: number;
  requireNativeVideoAudio: boolean;
  maxDuplicateAssetRatio: number;
};

export const DIRECTION_POLICIES: Record<CommercialProfileId, DirectionPolicy> = {
  cinema_ultra: {
    profile: "cinema_ultra",
    minAuthenticMotionPct: 70,
    maxStillHoldSeconds: 7.0,
    minUniqueMusicTracksLongDoc: 3,
    requireNativeVideoAudio: true,
    maxDuplicateAssetRatio: 0.05,
  },
  motion_studio: {
    profile: "motion_studio",
    minAuthenticMotionPct: 0,
    maxStillHoldSeconds: 10.0,
    minUniqueMusicTracksLongDoc: 2,
    requireNativeVideoAudio: false,
    maxDuplicateAssetRatio: 0.1,
  },
};

export type CompositionMetrics = {
  totalSeconds: number;
  totalShots: number;
  aiVideoSeconds: number;
  aiVideoPct: number;
  stockVideoSeconds: number;
  stockVideoPct: number;
  stillImageSeconds: number;
  stillImagePct: number;
  authenticMotionSeconds: number;
  authenticMotionPct: number;
  avgShotSeconds: number;
  maxShotSeconds: number;
  maxStillHoldSeconds: number;
  uniqueAssets: number;
  duplicateShots: number;
  duplicateAssetRatio: number;
  uniqueMusicTracks: number;
  nativeAudioClipsTotal: number;
  nativeAudioClipsPreserved: number;
};

export type DirectionAuditResult = {
  profile: CommercialProfileId;
  policy: DirectionPolicy;
  metrics: CompositionMetrics;
  commercialApproved: boolean;
  issues: string[];
};

const round2 = (n: number) => Math.round(n * 100) / 100;

export function computeCompositionMetrics(params: {
  shots: TimelineShotRecord[];
  uniqueMusicTracks: number;
  nativeAudioClipsPreserved: number;
}): CompositionMetrics {
  const validShots = params.shots.filter(
    (s) => Number.isFinite(s.durationSeconds) && s.durationSeconds > 0,
  );
  let aiVideoSeconds = 0;
  let stockVideoSeconds = 0;
  let stillImageSeconds = 0;
  let maxShotSeconds = 0;
  let maxStillHoldSeconds = 0;
  let nativeAudioClipsTotal = 0;
  const seenAssets = new Set<string>();
  let duplicateShots = 0;

  for (const s of validShots) {
    if (s.kind === "ai_video") {
      aiVideoSeconds += s.durationSeconds;
      if (s.hasNativeAudio) nativeAudioClipsTotal += 1;
    } else if (s.kind === "stock_video") {
      stockVideoSeconds += s.durationSeconds;
    } else {
      stillImageSeconds += s.durationSeconds;
      if (s.durationSeconds > maxStillHoldSeconds) maxStillHoldSeconds = s.durationSeconds;
    }
    if (s.durationSeconds > maxShotSeconds) maxShotSeconds = s.durationSeconds;
    if (seenAssets.has(s.assetKey)) duplicateShots += 1;
    else seenAssets.add(s.assetKey);
  }

  const totalSeconds = aiVideoSeconds + stockVideoSeconds + stillImageSeconds;
  const authenticMotionSeconds = aiVideoSeconds + stockVideoSeconds;
  const pct = (part: number) => (totalSeconds > 0 ? round2((part / totalSeconds) * 100) : 0);

  return {
    totalSeconds: round2(totalSeconds),
    totalShots: validShots.length,
    aiVideoSeconds: round2(aiVideoSeconds),
    aiVideoPct: pct(aiVideoSeconds),
    stockVideoSeconds: round2(stockVideoSeconds),
    stockVideoPct: pct(stockVideoSeconds),
    stillImageSeconds: round2(stillImageSeconds),
    stillImagePct: pct(stillImageSeconds),
    authenticMotionSeconds: round2(authenticMotionSeconds),
    authenticMotionPct: pct(authenticMotionSeconds),
    avgShotSeconds: validShots.length > 0 ? round2(totalSeconds / validShots.length) : 0,
    maxShotSeconds: round2(maxShotSeconds),
    maxStillHoldSeconds: round2(maxStillHoldSeconds),
    uniqueAssets: seenAssets.size,
    duplicateShots,
    duplicateAssetRatio: validShots.length > 0 ? round2(duplicateShots / validShots.length) : 0,
    uniqueMusicTracks: Math.max(0, Math.floor(params.uniqueMusicTracks)),
    nativeAudioClipsTotal,
    nativeAudioClipsPreserved: Math.max(0, Math.floor(params.nativeAudioClipsPreserved)),
  };
}

export function auditCinemaUltraDirection(params: {
  profile: CommercialProfileId;
  shots: TimelineShotRecord[];
  uniqueMusicTracks: number;
  nativeAudioClipsPreserved: number;
}): DirectionAuditResult {
  const policy = DIRECTION_POLICIES[params.profile];
  const metrics = computeCompositionMetrics({
    shots: params.shots,
    uniqueMusicTracks: params.uniqueMusicTracks,
    nativeAudioClipsPreserved: params.nativeAudioClipsPreserved,
  });
  const issues: string[] = [];

  if (metrics.totalSeconds <= 0 || metrics.totalShots === 0) {
    issues.push("EMPTY_TIMELINE: sin tomas válidas en la composición.");
  }
  if (metrics.authenticMotionPct < policy.minAuthenticMotionPct) {
    issues.push(
      `LOW_AUTHENTIC_MOTION: ${metrics.authenticMotionPct}% < ${policy.minAuthenticMotionPct}% requerido para ${policy.profile}.`,
    );
  }
  if (metrics.maxStillHoldSeconds > policy.maxStillHoldSeconds) {
    issues.push(
      `STILL_HOLD_EXCEEDED: imagen sostenida ${metrics.maxStillHoldSeconds}s > ${policy.maxStillHoldSeconds}s máximo.`,
    );
  }
  if (metrics.totalSeconds >= 600 && metrics.uniqueMusicTracks < policy.minUniqueMusicTracksLongDoc) {
    issues.push(
      `MONOTONOUS_MUSIC: ${metrics.uniqueMusicTracks} pista(s) < ${policy.minUniqueMusicTracksLongDoc} requeridas para documental >= 10 min.`,
    );
  }
  if (
    policy.requireNativeVideoAudio &&
    metrics.nativeAudioClipsTotal > 0 &&
    metrics.nativeAudioClipsPreserved === 0
  ) {
    issues.push("NATIVE_VIDEO_AUDIO_STRIPPED: se eliminó el audio nativo de los clips generativos.");
  }
  if (metrics.duplicateAssetRatio > policy.maxDuplicateAssetRatio) {
    issues.push(
      `EXCESSIVE_DUPLICATES: ${(metrics.duplicateAssetRatio * 100).toFixed(1)}% de planos repetidos.`,
    );
  }

  return {
    profile: params.profile,
    policy,
    metrics,
    commercialApproved: issues.length === 0,
    issues,
  };
}
