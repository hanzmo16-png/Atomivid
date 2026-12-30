/**
 * Guarda permanente de capacidad y tamaño de objeto para Supabase Storage.
 *
 * Previene perder un render comercial largo (como Extraterrestres V2:
 * 1,087,296,603 bytes > límite efectivo de 1 GiB) después de haber consumido
 * todos los recursos de generación.
 */

export const SUPABASE_DEFAULT_OBJECT_LIMIT_BYTES = 1024 * 1024 * 1024; // 1 GiB
export const TUS_RECOMMENDED_THRESHOLD_BYTES = 50 * 1024 * 1024; // 50 MiB
export const DEFAULT_SAFETY_MARGIN_RATIO = 0.85; // 85 % del límite (~870 MiB sobre 1 GiB)

export type UploadMethod = "standard" | "tus_resumable" | "transcode_required";

export type EstimatedSizeReport = {
  estimatedBytes: number;
  estimatedMiB: number;
  limitBytes: number;
  safeBudgetBytes: number;
  fitsWithinLimit: boolean;
  fitsWithinSafeBudget: boolean;
  recommendedMethod: UploadMethod;
  safeMaxVideoBitrateKbps: number;
};

/** Estima tamaño de un MP4 en bytes usando duración y bitrates de video/audio. */
export function estimateMp4SizeBytes(params: {
  durationSeconds: number;
  videoBitrateKbps: number;
  audioBitrateKbps?: number;
  containerOverheadRatio?: number;
}): number {
  const dur = Math.max(0, Number.isFinite(params.durationSeconds) ? params.durationSeconds : 0);
  const vKbps = Math.max(0, Number.isFinite(params.videoBitrateKbps) ? params.videoBitrateKbps : 0);
  const aKbps = Math.max(0, Number.isFinite(params.audioBitrateKbps ?? 192) ? (params.audioBitrateKbps ?? 192) : 192);
  const overhead = params.containerOverheadRatio ?? 1.03;
  return Math.ceil(((vKbps + aKbps) * 1000 * dur) / 8 * overhead);
}

/** Calcula el bitrate de video máximo seguro (kbps) para respetar el margen bajo el límite. */
export function computeSafeVideoBitrateKbps(params: {
  durationSeconds: number;
  audioBitrateKbps?: number;
  limitBytes?: number;
  safetyMarginRatio?: number;
  containerOverheadRatio?: number;
}): number {
  const dur = Math.max(1, params.durationSeconds);
  const aKbps = params.audioBitrateKbps ?? 192;
  const limit = params.limitBytes ?? SUPABASE_DEFAULT_OBJECT_LIMIT_BYTES;
  const margin = params.safetyMarginRatio ?? DEFAULT_SAFETY_MARGIN_RATIO;
  const overhead = params.containerOverheadRatio ?? 1.03;
  const usableBytes = (limit * margin) / overhead;
  const totalKbps = (usableBytes * 8) / (dur * 1000);
  return Math.max(800, Math.floor(totalKbps - aKbps));
}

/** Evalúa un render antes de iniciarlo o antes de subirlo a Storage. */
export function evaluateStorageUploadPlan(params: {
  durationSeconds: number;
  videoBitrateKbps: number;
  audioBitrateKbps?: number;
  actualBytes?: number;
  limitBytes?: number;
  safetyMarginRatio?: number;
}): EstimatedSizeReport {
  const limitBytes = params.limitBytes ?? SUPABASE_DEFAULT_OBJECT_LIMIT_BYTES;
  const safetyMarginRatio = params.safetyMarginRatio ?? DEFAULT_SAFETY_MARGIN_RATIO;
  const safeBudgetBytes = Math.floor(limitBytes * safetyMarginRatio);
  const estimatedBytes =
    typeof params.actualBytes === "number" && params.actualBytes > 0
      ? params.actualBytes
      : estimateMp4SizeBytes({
          durationSeconds: params.durationSeconds,
          videoBitrateKbps: params.videoBitrateKbps,
          audioBitrateKbps: params.audioBitrateKbps,
        });

  const fitsWithinLimit = estimatedBytes <= limitBytes;
  const fitsWithinSafeBudget = estimatedBytes <= safeBudgetBytes;
  const recommendedMethod: UploadMethod = !fitsWithinLimit
    ? "transcode_required"
    : estimatedBytes >= TUS_RECOMMENDED_THRESHOLD_BYTES
      ? "tus_resumable"
      : "standard";

  return {
    estimatedBytes,
    estimatedMiB: Math.round((estimatedBytes / 1048576) * 100) / 100,
    limitBytes,
    safeBudgetBytes,
    fitsWithinLimit,
    fitsWithinSafeBudget,
    recommendedMethod,
    safeMaxVideoBitrateKbps: computeSafeVideoBitrateKbps({
      durationSeconds: params.durationSeconds,
      audioBitrateKbps: params.audioBitrateKbps,
      limitBytes,
      safetyMarginRatio,
    }),
  };
}
