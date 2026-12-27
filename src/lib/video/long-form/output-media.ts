/**
 * I/O de medios para la entrega de Long Form: medir el MP4 ya renderizado
 * (ffprobe) y, si Storage no lo acepta por tamaño, ajustarlo desde ESE
 * MISMO archivo (ffmpeg 2-pass a un bitrate calculado). Nunca re-renderiza
 * ni llama a un proveedor.
 */
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

export type OutputMediaMetrics = {
  bytes: number;
  durationSeconds: number;
  width: number | null;
  height: number | null;
  fps: number | null;
  videoCodec: string | null;
  audioCodec: string | null;
  totalKbps: number;
  videoKbps: number | null;
  audioKbps: number | null;
};

function tool(name: "ffmpeg" | "ffprobe"): string {
  if (name === "ffmpeg" && process.env.FFMPEG_BIN) return process.env.FFMPEG_BIN;
  if (name === "ffprobe" && process.env.FFPROBE_BIN) return process.env.FFPROBE_BIN;
  return name;
}

function run(cmd: string, args: string[], opts: { cwd?: string } = {}): Promise<{ stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const proc = spawn(cmd, args, { cwd: opts.cwd });
    let stdout = "";
    let stderr = "";
    proc.stdout.on("data", (d) => (stdout += d));
    proc.stderr.on("data", (d) => (stderr += d));
    proc.on("error", reject);
    proc.on("close", (code) => {
      if (code === 0) resolve({ stdout, stderr });
      else reject(new Error(`${cmd} terminó con código ${code}: ${stderr.slice(-1500)}`));
    });
  });
}

function parseRate(rate: string | undefined): number | null {
  if (!rate) return null;
  const [n, d] = rate.split("/").map(Number);
  if (!Number.isFinite(n) || !Number.isFinite(d) || d === 0) return null;
  return Math.round((n / d) * 1000) / 1000;
}

/** Métricas reales del archivo (tamaño en disco + ffprobe). */
export async function probeOutput(filePath: string): Promise<OutputMediaMetrics> {
  const stat = await fs.stat(filePath);
  const { stdout } = await run(tool("ffprobe"), ["-v", "error", "-print_format", "json", "-show_format", "-show_streams", filePath]);
  const json = JSON.parse(stdout) as {
    format?: { duration?: string; bit_rate?: string };
    streams?: { codec_type?: string; codec_name?: string; width?: number; height?: number; avg_frame_rate?: string; r_frame_rate?: string; bit_rate?: string }[];
  };
  const video = json.streams?.find((s) => s.codec_type === "video");
  const audio = json.streams?.find((s) => s.codec_type === "audio");
  const durationSeconds = Number(json.format?.duration ?? 0);
  const kbps = (v: string | undefined) => (v && Number.isFinite(Number(v)) ? Math.round(Number(v) / 1000) : null);
  return {
    bytes: stat.size,
    durationSeconds,
    width: video?.width ?? null,
    height: video?.height ?? null,
    fps: parseRate(video?.avg_frame_rate) ?? parseRate(video?.r_frame_rate),
    videoCodec: video?.codec_name ?? null,
    audioCodec: audio?.codec_name ?? null,
    totalKbps: durationSeconds > 0 ? Math.round((stat.size * 8) / durationSeconds / 1000) : 0,
    videoKbps: kbps(video?.bit_rate),
    audioKbps: kbps(audio?.bit_rate),
  };
}

export async function sha256File(filePath: string): Promise<string> {
  const hash = createHash("sha256");
  await new Promise<void>((resolve, reject) => {
    createReadStream(filePath)
      .on("data", (chunk) => hash.update(chunk))
      .on("end", () => resolve())
      .on("error", reject);
  });
  return hash.digest("hex");
}

/**
 * Ajusta el tamaño con x264 2-pass (bitrate medio exacto → tamaño
 * predecible) desde el archivo ya renderizado. Mantiene resolución, fps y
 * duración; `+faststart` para que el reproductor arranque sin descargar
 * todo el archivo. La pista de subtítulos (mov_text), si existe, se copia:
 * el mapeo por defecto de este 2-pass la descartaba y el MP4 entregado
 * volvía a quedar con cero pistas de subtítulos.
 */
export async function transcodeToFit(input: { sourcePath: string; outputPath: string; videoKbps: number; audioKbps: number }): Promise<void> {
  const workDir = await fs.mkdtemp(path.join(os.tmpdir(), "atomivid-fit-"));
  const passlog = path.join(workDir, "pass");
  const common = ["-c:v", "libx264", "-preset", "medium", "-b:v", `${input.videoKbps}k`, "-maxrate", `${Math.round(input.videoKbps * 1.5)}k`, "-bufsize", `${input.videoKbps * 2}k`, "-pix_fmt", "yuv420p"];
  const ffmpeg = tool("ffmpeg");
  try {
    await run(ffmpeg, ["-y", "-i", input.sourcePath, "-map", "0:v:0", "-an", "-sn", ...common, "-pass", "1", "-passlogfile", passlog, "-f", "mp4", os.platform() === "win32" ? "NUL" : "/dev/null"]);
    await run(ffmpeg, [
      "-y",
      "-i",
      input.sourcePath,
      "-map", "0:v:0",
      "-map", "0:a?",
      "-map", "0:s?",
      ...common,
      "-pass",
      "2",
      "-passlogfile",
      passlog,
      "-c:a",
      "aac",
      "-b:a",
      `${input.audioKbps}k`,
      "-c:s",
      "mov_text",
      "-movflags",
      "+faststart",
      input.outputPath,
    ]);
  } finally {
    await fs.rm(workDir, { recursive: true, force: true }).catch(() => {});
  }
}

/**
 * Audita DIRECTAMENTE el audio del MP4 final (no el manifiesto):
 * 1. Mide `mean_volume` global y detecta silencios muertos no intencionales (>= 2.0 s bajo −45 dB).
 * 2. Mide la energía RMS real dentro de los huecos de narración más largos (excluyendo pausas
 *    dramáticas intencionales) para demostrar que la banda sonora SÍ se escucha en el video.
 * Nunca lanza si falta ffmpeg: devuelve `status: "unverified"` de forma honesta.
 */
export async function verifyFinalMp4Soundtrack(
  filePath: string,
  narrationGaps: { startSeconds: number; endSeconds: number }[],
  dramaticSilenceWindows: { startSeconds: number; endSeconds: number }[] = [],
  opts: { minGapAudibleDb?: number; maxUnintendedSilenceSeconds?: number } = {},
): Promise<import("./sound-design").FinalMp4AudioAuditResult> {
  const { evaluateFinalMp4AudioAudibility, parseSilenceDetectTotalSeconds, parseVolumeDetectMeanDb } = await import("./sound-design");
  const ffmpeg = tool("ffmpeg");
  try {
    const overall = await run(ffmpeg, ["-i", filePath, "-vn", "-af", "volumedetect,silencedetect=noise=-45dB:d=2.0", "-f", "null", "-"]);
    const overallMeanDb = parseVolumeDetectMeanDb(overall.stderr);
    const detectedSilence = parseSilenceDetectTotalSeconds(overall.stderr);
    const intentionalSilence = dramaticSilenceWindows.reduce((s, w) => s + Math.max(0, w.endSeconds - w.startSeconds), 0);
    const unintendedSilenceSeconds = Math.max(0, Math.round((detectedSilence - intentionalSilence) * 1000) / 1000);

    // Elegir hasta 6 huecos reales de narración (>= 0.6 s) fuera de las pausas dramáticas intencionales.
    const eligibleGaps = narrationGaps
      .filter((g) => {
        const dur = g.endSeconds - g.startSeconds;
        if (dur < 0.6) return false;
        return !dramaticSilenceWindows.some((sw) => sw.startSeconds < g.endSeconds && sw.endSeconds > g.startSeconds);
      })
      .sort((a, b) => (b.endSeconds - b.startSeconds) - (a.endSeconds - a.startSeconds))
      .slice(0, 6);

    const gapLevels: number[] = [];
    const gapSamples: Array<{ startSeconds: number; endSeconds: number; durationSeconds: number; meanDb: number | null }> = [];
    for (const g of eligibleGaps) {
      // Recortar 0.12 s por borde para evitar colas de consonantes de Brian.
      const s = g.startSeconds + 0.12;
      const d = Math.max(0.25, g.endSeconds - g.startSeconds - 0.24);
      const res = await run(ffmpeg, ["-ss", s.toFixed(3), "-t", d.toFixed(3), "-i", filePath, "-vn", "-af", "volumedetect", "-f", "null", "-"]);
      const db = parseVolumeDetectMeanDb(res.stderr);
      gapSamples.push({
        startSeconds: Math.round(s * 1000) / 1000,
        endSeconds: Math.round((s + d) * 1000) / 1000,
        durationSeconds: Math.round(d * 1000) / 1000,
        meanDb: db,
      });
      if (db !== null) gapLevels.push(db);
    }

    const gapMeanDb =
      gapLevels.length > 0
        ? Math.round((gapLevels.reduce((sum, v) => sum + v, 0) / gapLevels.length) * 10) / 10
        : null;

    const evaluated = evaluateFinalMp4AudioAudibility({
      overallMeanDb,
      gapMeanDb,
      sampledGapCount: gapLevels.length,
      unintendedSilenceSeconds,
      minGapAudibleDb: opts.minGapAudibleDb,
      maxUnintendedSilenceSeconds: opts.maxUnintendedSilenceSeconds,
    });
    return { ...evaluated, ...(gapSamples.length > 0 ? { gapSamples } : {}) } as import("./sound-design").FinalMp4AudioAuditResult;
  } catch (err) {
    return {
      status: "unverified",
      audible: false,
      overallMeanDb: null,
      gapMeanDb: null,
      sampledGapCount: 0,
      unintendedSilenceSeconds: null,
      reasons: [`No se pudo auditar el audio del MP4 final: ${err instanceof Error ? err.message : String(err)}`],
    };
  }
}
