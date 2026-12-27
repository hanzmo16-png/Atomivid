/**
 * ATOMIVID Fase 11 — Control Preventivo de Calidad de Clips de Stock.
 *
 * Previene la entrada de clips congelados, casi estáticos, con frames duplicados,
 * baja resolución, duración insuficiente o relación de aspecto incompatible
 * (p. ej. los clips Pexels 855469 y 11031240 detectados en Fase 10).
 *
 * Distingue planos cinematográficos deliberadamente estáticos (`intentAllowsStatic: true`,
 * o imágenes con Ken Burns) de archivos de video realmente congelados.
 */
import { spawn } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

export type FreezeInterval = {
  start: number;
  duration: number;
};

export type StockVideoMetrics = {
  width: number;
  height: number;
  durationSeconds: number;
  fps: number | null;
  freezeIntervals: FreezeInterval[];
  /** Proporción de frames descartables por `mpdecimate` / duplicados exactos (0..1). */
  duplicateFrameRatio: number | null;
  /** Variación media entre fotogramas (0..1); muy baja indica clip casi estático. */
  effectiveMotionScore: number | null;
};

export type StockVideoQualityConstraints = {
  minDurationSeconds: number;
  minWidth?: number;
  minHeight?: number;
  /** Relación de aspecto mínima para documentales horizontales 16:9 (por defecto 1.25). */
  minAspectRatio?: number;
  /** Duración mínima de un único congelamiento para rechazar un clip de video (por defecto 2.0 s). */
  maxSingleFreezeSeconds?: number;
  /** Fracción máxima congelada del clip (por defecto 0.35). */
  maxFreezeRatio?: number;
  /** Fracción máxima de frames duplicados (por defecto 0.45). */
  maxDuplicateFrameRatio?: number;
  /** Permite planos deliberadamente estáticos (no aplica rechazo por bajo movimiento/congelamiento). */
  intentAllowsStatic?: boolean;
};

export type StockVideoQualityResult = {
  ok: boolean;
  reasons: string[];
  metrics: StockVideoMetrics;
};

export function parseFreezedetectOutput(stderr: string): FreezeInterval[] {
  const out: FreezeInterval[] = [];
  const re = /freeze_start:\s*([0-9.]+)[\s\S]*?freeze_duration:\s*([0-9.]+)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(stderr)) !== null) {
    out.push({ start: Number(m[1]), duration: Number(m[2]) });
  }
  return out;
}

export function evaluateStockVideoQuality(
  metrics: StockVideoMetrics,
  constraints: StockVideoQualityConstraints,
): StockVideoQualityResult {
  const reasons: string[] = [];
  const minW = constraints.minWidth ?? 1280;
  const minH = constraints.minHeight ?? 720;
  const minAspect = constraints.minAspectRatio ?? 1.25;
  const maxFreeze = constraints.maxSingleFreezeSeconds ?? 2.0;
  const maxFreezeRatio = constraints.maxFreezeRatio ?? 0.35;
  const maxDupRatio = constraints.maxDuplicateFrameRatio ?? 0.45;

  if (metrics.width < minW || metrics.height < minH) {
    reasons.push(`resolución insuficiente (${metrics.width}x${metrics.height} < ${minW}x${minH})`);
  }
  if (metrics.height > 0) {
    const aspect = metrics.width / metrics.height;
    if (aspect < minAspect) {
      reasons.push(`relación de aspecto incompatible (${aspect.toFixed(2)} < ${minAspect.toFixed(2)} para 16:9)`);
    }
  }
  if (metrics.durationSeconds + 0.05 < constraints.minDurationSeconds) {
    reasons.push(`duración insuficiente (${metrics.durationSeconds.toFixed(2)}s < ${constraints.minDurationSeconds.toFixed(2)}s)`);
  }

  if (!constraints.intentAllowsStatic) {
    const longestFreeze = metrics.freezeIntervals.reduce((max, f) => Math.max(max, f.duration), 0);
    const totalFreeze = metrics.freezeIntervals.reduce((sum, f) => sum + f.duration, 0);
    const freezeRatio = metrics.durationSeconds > 0 ? totalFreeze / metrics.durationSeconds : 0;

    if (longestFreeze >= maxFreeze) {
      reasons.push(`video congelado (freezedetect ${longestFreeze.toFixed(2)}s >= ${maxFreeze.toFixed(2)}s)`);
    } else if (freezeRatio > maxFreezeRatio) {
      reasons.push(`exceso de video congelado (${(freezeRatio * 100).toFixed(1)}% > ${(maxFreezeRatio * 100).toFixed(0)}%)`);
    }
    if (metrics.duplicateFrameRatio !== null && metrics.duplicateFrameRatio > maxDupRatio) {
      reasons.push(`frames duplicados excesivos (${(metrics.duplicateFrameRatio * 100).toFixed(1)}% > ${(maxDupRatio * 100).toFixed(0)}%)`);
    }
    if (metrics.effectiveMotionScore !== null && metrics.effectiveMotionScore < 0.002) {
      reasons.push(`movimiento efectivo casi nulo (${metrics.effectiveMotionScore.toFixed(4)})`);
    }
  }

  return { ok: reasons.length === 0, reasons, metrics };
}

function runTool(cmd: string, args: string[], timeoutMs = 25_000): Promise<{ stdout: string; stderr: string; code: number }> {
  return new Promise((resolve, reject) => {
    const p = spawn(cmd, args);
    let stdout = "";
    let stderr = "";
    const timer = setTimeout(() => p.kill("SIGKILL"), timeoutMs);
    p.stdout.on("data", (d) => (stdout += d));
    p.stderr.on("data", (d) => (stderr += d));
    p.on("error", (err) => {
      clearTimeout(timer);
      reject(err);
    });
    p.on("close", (code) => {
      clearTimeout(timer);
      resolve({ stdout, stderr, code: code ?? -1 });
    });
  });
}

function parseFps(rate: string | undefined): number | null {
  if (!rate) return null;
  const parts = rate.split("/");
  if (parts.length === 2) {
    const num = Number(parts[0]);
    const den = Number(parts[1]);
    if (Number.isFinite(num) && Number.isFinite(den) && den > 0) return Math.round((num / den) * 100) / 100;
  }
  const v = Number(rate);
  return Number.isFinite(v) && v > 0 ? v : null;
}

/**
 * Inspecciona un clip de video local usando `ffprobe` + `ffmpeg` (`freezedetect` + `mpdecimate`).
 * Devuelve `null` si las herramientas no están disponibles en el entorno.
 */
export async function inspectStockVideoFile(
  filePath: string,
  constraints: StockVideoQualityConstraints,
): Promise<StockVideoQualityResult | null> {
  try {
    const probe = await runTool("ffprobe", [
      "-v", "error",
      "-select_streams", "v:0",
      "-show_entries", "stream=width,height,r_frame_rate,nb_frames:format=duration",
      "-of", "json",
      filePath,
    ]);
    if (probe.code !== 0) return null;
    const parsed = JSON.parse(probe.stdout) as {
      streams?: Array<{ width?: number; height?: number; r_frame_rate?: string; nb_frames?: string }>;
      format?: { duration?: string };
    };
    const stream = parsed.streams?.[0];
    const width = Number(stream?.width ?? 0);
    const height = Number(stream?.height ?? 0);
    const durationSeconds = Number(parsed.format?.duration ?? 0);
    const fps = parseFps(stream?.r_frame_rate);
    if (!width || !height || !Number.isFinite(durationSeconds) || durationSeconds <= 0) return null;

    const freezeRun = await runTool("ffmpeg", [
      "-i", filePath,
      "-vf", "freezedetect=n=0.003:d=2.0",
      "-an", "-f", "null", "-",
    ]);
    const freezeIntervals = parseFreezedetectOutput(freezeRun.stderr);

    // Estima proporción de frames duplicados comparando frames únicos con mpdecimate (solo si no es plano estático intencional).
    let duplicateFrameRatio: number | null = null;
    if (!constraints.intentAllowsStatic) {
      const decimateRun = await runTool("ffmpeg", [
        "-i", filePath,
        "-vf", "mpdecimate=hi=64*12:lo=64*5:frac=0.33,showinfo",
        "-an", "-f", "null", "-",
      ]).catch(() => null);
      if (decimateRun && decimateRun.code === 0) {
        const keptMatches = decimateRun.stderr.match(/Parsed_showinfo.*?\bn:\s*\d+/g);
        const totalEst = fps && durationSeconds > 0 ? Math.round(fps * durationSeconds) : Number(stream?.nb_frames ?? 0);
        if (keptMatches && totalEst >= 10) {
          const kept = keptMatches.length;
          duplicateFrameRatio = Math.max(0, Math.min(1, 1 - kept / totalEst));
        }
      }
    }

    const metrics: StockVideoMetrics = {
      width,
      height,
      durationSeconds,
      fps,
      freezeIntervals,
      duplicateFrameRatio,
      effectiveMotionScore: null,
    };
    return evaluateStockVideoQuality(metrics, constraints);
  } catch {
    return null;
  }
}

/** Inspecciona un buffer MP4 de stock escribiéndolo en un directorio temporal seguro. */
export async function inspectStockVideoBuffer(
  buffer: Buffer,
  constraints: StockVideoQualityConstraints,
): Promise<StockVideoQualityResult | null> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "atomivid-stock-qc-"));
  try {
    const file = path.join(dir, "clip.mp4");
    await fs.writeFile(file, buffer);
    return await inspectStockVideoFile(file, constraints);
  } finally {
    await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}
