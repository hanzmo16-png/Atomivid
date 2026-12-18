import { execFile, spawn } from "node:child_process";
import { promisify } from "node:util";
import ffprobe from "@ffprobe-installer/ffprobe";

/**
 * Masterización de loudness del video final — causa raíz confirmada del
 * defecto "la mezcla general está demasiado baja para redes sociales"
 * (video auditado: -22.49 LUFS integrado, -8.52 dBTP de true peak — muy
 * por debajo del estándar comercial y con ~7dB de headroom sin usar, así
 * que no hay riesgo de distorsión al subir el nivel). La causa: el
 * pipeline anterior solo aplicaba ganancias RELATIVAS entre voz y música
 * dentro de Remotion (ver remotion/audio-mix.ts) — nunca medía ni
 * normalizaba el nivel absoluto del archivo final contra un objetivo de
 * loudness. No existe ningún paso de masterización.
 *
 * Usa el filtro `loudnorm` de ffmpeg en dos pasadas (medir, luego aplicar
 * con los valores medidos — más preciso que una sola pasada) — el
 * estándar de facto para normalización de loudness. ffmpeg NO viene
 * preinstalado en el runner de GitHub Actions (verificado: no aparece en
 * el inventario de software de la imagen ubuntu-latest) — se instala
 * explícitamente como paso del workflow (.github/workflows/render.yml,
 * `apt-get install -y ffmpeg`), software libre sin costo ni suscripción.
 */
export const LOUDNESS_TARGET = {
  /** LUFS integrado objetivo — estándar competitivo para TikTok/Reels/Shorts (ver justificación en el reporte de esta fase; configurable si -14 resulta más apropiado). */
  INTEGRATED_LUFS: -16,
  /** True peak máximo permitido, en dBTP. */
  TRUE_PEAK_DBTP: -1.5,
  /** Rango de loudness objetivo (LRA) — valor por defecto de ffmpeg, adecuado para narración + música. */
  LRA: 11,
} as const;

export type LoudnessMeasurement = {
  integratedLufs: number;
  truePeakDbtp: number;
  lra: number;
  threshold: number;
  targetOffset?: number;
};

/** ffmpeg binary: PATH by default (workers); FFMPEG_BIN where it is bundled instead (Vercel functions). */
function runFfmpeg(args: string[]): Promise<{ stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const proc = spawn(process.env.FFMPEG_BIN || "ffmpeg", args);
    let stdout = "";
    let stderr = "";
    proc.stdout.on("data", (chunk) => (stdout += chunk.toString()));
    proc.stderr.on("data", (chunk) => (stderr += chunk.toString()));
    proc.on("error", reject);
    proc.on("close", (code) => {
      if (code !== 0) {
        reject(new Error(`ffmpeg terminó con código ${code}: ${stderr.slice(-2000)}`));
        return;
      }
      resolve({ stdout, stderr });
    });
  });
}

/** El filtro loudnorm imprime un bloque JSON en stderr al terminar — se extrae el último objeto `{...}` del texto. Exportado para poder probarlo sin invocar ffmpeg de verdad. */
export function parseLoudnormJson(stderr: string): Record<string, string> {
  const start = stderr.lastIndexOf("{");
  const end = stderr.lastIndexOf("}");
  if (start === -1 || end === -1 || end < start) {
    throw new Error("No se pudo leer la medición de loudnorm en la salida de ffmpeg");
  }
  return JSON.parse(stderr.slice(start, end + 1));
}

/** Mide el loudness actual de un archivo sin modificarlo (primera pasada de loudnorm, solo análisis). */
export async function measureLoudness(filePath: string): Promise<LoudnessMeasurement> {
  const filter =
    `loudnorm=I=${LOUDNESS_TARGET.INTEGRATED_LUFS}:TP=${LOUDNESS_TARGET.TRUE_PEAK_DBTP}:` +
    `LRA=${LOUDNESS_TARGET.LRA}:print_format=json`;
  const { stderr } = await runFfmpeg(["-i", filePath, "-map", "0:a:0", "-vn", "-af", filter, "-f", "null", "-"]);
  const json = parseLoudnormJson(stderr);
  return {
    integratedLufs: Number(json.input_i),
    truePeakDbtp: Number(json.input_tp),
    lra: Number(json.input_lra),
    threshold: Number(json.input_thresh),
    targetOffset: Number(json.target_offset),
  };
}

export type MasteringResult = {
  before: LoudnessMeasurement;
  after: LoudnessMeasurement;
  /** Solo con `truePeakMarginDb`: ganancia (dB, negativa) de la pasada correctiva aplicada si el pico real medido tras codificar seguía por encima del objetivo. */
  truePeakCorrectionDb?: number;
};

/**
 * Filtro loudnorm de la segunda pasada (lineal, con la medición previa).
 * `ceilingDbtp` es el techo de pico real que se pide al filtro — por
 * defecto el objetivo; con margen, algo por debajo, porque la codificación
 * AAC posterior (y el remuestreo desde los 192 kHz internos de loudnorm)
 * sube el pico real unas décimas de dB.
 */
export function masteringFilter(before: LoudnessMeasurement, ceilingDbtp: number = LOUDNESS_TARGET.TRUE_PEAK_DBTP): string {
  return (
    `loudnorm=I=${LOUDNESS_TARGET.INTEGRATED_LUFS}:TP=${ceilingDbtp}:` +
    `LRA=${LOUDNESS_TARGET.LRA}:measured_I=${before.integratedLufs}:measured_TP=${before.truePeakDbtp}:` +
    `measured_LRA=${before.lra}:measured_thresh=${before.threshold}:offset=${before.targetOffset ?? 0}:linear=true:print_format=summary`
  );
}

/** Ganancia correctiva (dB ≤ 0) para dejar el pico real medido `guardDb` por debajo del objetivo; 0 si ya cumple. */
export function truePeakCorrectionDb(measuredTruePeakDbtp: number, guardDb = 0.2): number {
  const excess = measuredTruePeakDbtp - (LOUDNESS_TARGET.TRUE_PEAK_DBTP - guardDb);
  return measuredTruePeakDbtp > LOUDNESS_TARGET.TRUE_PEAK_DBTP ? -Math.round(excess * 100) / 100 : 0;
}

/**
 * Normaliza el audio del video final a LOUDNESS_TARGET y lo escribe en
 * `outputPath` — el video (`-c:v copy`) no se reencoda, solo el audio.
 * Mide antes Y después (segunda medición real sobre el archivo ya
 * masterizado, no solo los parámetros configurados) para poder validar
 * el resultado con datos, no con la promesa de que el filtro funcionó.
 */
export async function masterAudioLoudness(
  inputPath: string,
  outputPath: string,
  /** `faststart` (solo Long Form): moov al inicio para que un archivo grande empiece a reproducirse sin descargarse entero. */
  opts: {
    faststart?: boolean;
    /**
     * Opt-in (Long Form, calidad M3): techo pedido a loudnorm `margin` dB por
     * debajo del objetivo, salida explícita a 48 kHz y, si el pico real medido
     * TRAS codificar aún supera el objetivo, una pasada correctiva de ganancia.
     * Sin esta opción no se aplica el limitador adicional (Shorts/Avatar).
     */
    truePeakMarginDb?: number;
    /**
     * Frecuencia de muestreo explícita de la salida AAC. loudnorm trabaja a 192 kHz y, sin esto, ffmpeg deja el
     * AAC a 96 kHz (no estándar para redes). El Reel pide 48000; Avatar no lo pide (sin cambios). Con
     * `truePeakMarginDb` la salida ya es 48 kHz.
     */
    sampleRate?: 48000;
  } = {},
): Promise<MasteringResult> {
  const probe = await promisify(execFile)(ffprobe.path, [
    "-v", "error", "-select_streams", "a:0", "-show_entries",
    "stream=duration:format=duration", "-of", "json", inputPath,
  ], { timeout: 15000, maxBuffer: 16384 });
  const metadata = JSON.parse(probe.stdout);
  const duration = Number(metadata.streams?.[0]?.duration ?? metadata.format?.duration);
  if (!Number.isFinite(duration) || duration <= 0) throw new Error("No se pudo verificar la duración del audio.");
  const before = await measureLoudness(inputPath);
  const guarded = opts.truePeakMarginDb !== undefined;
  const ceiling = guarded ? LOUDNESS_TARGET.TRUE_PEAK_DBTP - (opts.truePeakMarginDb as number) : LOUDNESS_TARGET.TRUE_PEAK_DBTP;
  const peakGuardFilter = `aformat=sample_rates=48000:channel_layouts=stereo,apad=pad_len=240,alimiter=limit=${Math.pow(10, ceiling / 20)}:attack=5:level=false,atrim=start_sample=240,asetpts=PTS-STARTPTS`;
  const filter = masteringFilter(before, ceiling) + (guarded
    // Limit transients after resampling, before AAC. Automatic gain must be OFF:
    // otherwise the limiter raises the result back to full scale.
    // Pad/trim the 5 ms lookahead explicitly: the bundled FFmpeg used by podcast
    // does not support alimiter's newer latency option. Keep A/V timing intact.
    ? `,${peakGuardFilter}`
    : "");
  const encode = (input: string, af: string, output: string) =>
    runFfmpeg([
      "-y",
      "-i",
      input,
      "-af",
      `${af},atrim=duration=${duration}`,
      "-c:v",
      "copy",
      "-c:a",
      "aac",
      "-b:a",
      "192k",
      ...(guarded || opts.sampleRate ? ["-ar", String(opts.sampleRate ?? 48000)] : []),
      ...(opts.faststart ? ["-movflags", "+faststart"] : []),
      output,
    ]);

  let appliedFilter = filter;
  await encode(inputPath, appliedFilter, outputPath);
  let after = await measureLoudness(outputPath);
  // Older bundled loudnorm can under-normalize short/quiet recordings. Correct
  // measured loudness, with limiting where requested, rather than trusting exit 0.
  const { rename, rm } = await import("node:fs/promises");
  const loudnessCorrected = outputPath.replace(/(\.[^.]+)?$/, ".ln$1");
  try {
    for (let attempt = 0; attempt < 2; attempt++) {
      if (!Number.isFinite(after.integratedLufs) || !Number.isFinite(after.truePeakDbtp)) {
        throw new Error("No se pudo verificar la sonoridad del audio.");
      }
      const difference = LOUDNESS_TARGET.INTEGRATED_LUFS - after.integratedLufs;
      if (Math.abs(difference) < 1) break;
      const gain = guarded ? difference : Math.min(difference, LOUDNESS_TARGET.TRUE_PEAK_DBTP - after.truePeakDbtp - 0.2);
      if (Math.abs(gain) < 0.01) break;
      appliedFilter += `,volume=${gain}dB${guarded ? `,${peakGuardFilter}` : ""}`;
      // Always encode from the original: repeated AAC decoding adds padding
      // and generation loss, which can desynchronize a talking avatar.
      await encode(inputPath, appliedFilter, loudnessCorrected);
      await rename(loudnessCorrected, outputPath);
      after = await measureLoudness(outputPath);
    }
  } finally {
    await rm(loudnessCorrected, { force: true });
  }
  if (!guarded) return { before, after };

  // AAC can introduce a new overshoot during the corrective encode itself.
  // Re-measure every correction; never label an out-of-limit master successful.
  let totalCorrection = 0;
  const corrected = outputPath.replace(/(\.[^.]+)?$/, ".tp$1");
  try {
    for (let attempt = 0; attempt < 3; attempt++) {
      if (!Number.isFinite(after.truePeakDbtp)) throw new Error("No se pudo verificar el pico real del audio.");
      const correction = truePeakCorrectionDb(after.truePeakDbtp);
      if (correction === 0) return { before, after, truePeakCorrectionDb: totalCorrection };
      appliedFilter += `,volume=${correction}dB`;
      await encode(inputPath, appliedFilter, corrected);
      await rename(corrected, outputPath);
      totalCorrection = Math.round((totalCorrection + correction) * 100) / 100;
      after = await measureLoudness(outputPath);
    }
    if (!Number.isFinite(after.truePeakDbtp) || after.truePeakDbtp > LOUDNESS_TARGET.TRUE_PEAK_DBTP) {
      throw new Error("El audio no cumple el límite de pico real después de la masterización.");
    }
    return { before, after, truePeakCorrectionDb: totalCorrection };
  } finally {
    await rm(corrected, { force: true });
  }
}
