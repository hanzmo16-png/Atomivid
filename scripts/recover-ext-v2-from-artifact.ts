/**
 * Recuperación cero-regeneración de Extraterrestres V2 desde artifact de GitHub Actions.
 *
 * Descargado por `actions/download-artifact@v4` (run 52825965956, artifact 18274190397).
 * - Preserva resolución 1920x1080, FPS originales y pista de audio YA masterizada (-c:a copy).
 * - Usa `upload-size-guard.ts` para calcular el bitrate H.264 seguro (~820–860 MiB < 1 GiB).
 * - Sube MP4, subtítulos, hoja de contacto y audit-report-v2.json SIN URLs firmadas.
 */
import "dotenv/config";
import { createHash } from "node:crypto";
import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import ffprobeInstaller from "@ffprobe-installer/ffprobe";
import { createServiceClient } from "../src/lib/supabase/service";
import {
  computeSafeVideoBitrateKbps,
  evaluateStorageUploadPlan,
  SUPABASE_DEFAULT_OBJECT_LIMIT_BYTES,
} from "../src/lib/storage/upload-size-guard";

const run = promisify(execFile);
const BUCKET = "videos";
const PREFIX = "cinema-ultra-cert/extraterrestres-01";
const ART_DIR = process.env.RECOVERY_ART_DIR?.trim() || "recovered-ext-v2";

const note = (title: string, obj: unknown) => {
  console.log(`::notice title=${title}::${JSON.stringify(obj).replace(/[\r\n]+/g, " ").slice(0, 1800)}`);
};

async function findFile(dir: string, fileName: string): Promise<string | null> {
  const entries = await fs.readdir(dir, { withFileTypes: true });
  for (const e of entries) {
    const full = path.join(dir, e.name);
    if (e.isDirectory()) {
      const hit = await findFile(full, fileName);
      if (hit) return hit;
    } else if (e.name === fileName) {
      return full;
    }
  }
  return null;
}

async function ffprobeJson(filePath: string) {
  const { stdout } = await run(ffprobeInstaller.path, [
    "-v", "error", "-show_entries", "format=duration,size,bit_rate:stream=codec_name,codec_type,width,height,r_frame_rate",
    "-of", "json", filePath,
  ]);
  return JSON.parse(stdout) as {
    format?: { duration?: string; size?: string; bit_rate?: string };
    streams?: Array<{ codec_name?: string; codec_type?: string; width?: number; height?: number; r_frame_rate?: string }>;
  };
}

async function main() {
  const mp4Path = await findFile(ART_DIR, "extraterrestres-cinema-ultra-v2.mp4");
  if (!mp4Path) throw new Error(`MP4 no encontrado en artifact (${ART_DIR})`);

  const srcStat = await fs.stat(mp4Path);
  const srcProbe = await ffprobeJson(mp4Path);
  const durationSec = Number(srcProbe.format?.duration ?? 0);
  if (!Number.isFinite(durationSec) || durationSec <= 0) {
    throw new Error(`Duración inválida en artifact MP4: ${srcProbe.format?.duration}`);
  }

  const srcBuf = await fs.readFile(mp4Path);
  const srcSha256 = createHash("sha256").update(srcBuf).digest("hex");

  const plan = evaluateStorageUploadPlan({
    durationSeconds: durationSec,
    videoBitrateKbps: Math.round((srcStat.size * 8) / (durationSec * 1000)),
    audioBitrateKbps: 192,
    actualBytes: srcStat.size,
  });

  // Objetivo conservador: ~80% del límite de 1 GiB (~819 MiB) para máxima seguridad
  const targetKbps = computeSafeVideoBitrateKbps({
    durationSeconds: durationSec,
    audioBitrateKbps: 192,
    limitBytes: SUPABASE_DEFAULT_OBJECT_LIMIT_BYTES,
    safetyMarginRatio: 0.78,
  });
  const maxrateKbps = Math.round(targetKbps * 1.15);
  const bufsizeKbps = Math.round(targetKbps * 2);

  let uploadPath = mp4Path;
  if (!plan.fitsWithinLimit) {
    const outPath = path.join(path.dirname(mp4Path), "extraterrestres-cinema-ultra-v2-opt.mp4");
    console.log(`[recover] Transcoding video only (-c:a copy) at ~${targetKbps} kbps (maxrate ${maxrateKbps})...`);
    await run("ffmpeg", [
      "-y", "-i", mp4Path,
      "-map", "0:v:0", "-map", "0:a:0",
      "-c:v", "libx264", "-preset", "medium",
      "-b:v", `${targetKbps}k`, "-maxrate", `${maxrateKbps}k`, "-bufsize", `${bufsizeKbps}k`,
      "-pix_fmt", "yuv420p",
      "-c:a", "copy",
      "-movflags", "+faststart",
      outPath,
    ]);
    uploadPath = outPath;
  }

  const dstStat = await fs.stat(uploadPath);
  const dstProbe = await ffprobeJson(uploadPath);
  const dstDurationSec = Number(dstProbe.format?.duration ?? 0);
  const dstBuf = await fs.readFile(uploadPath);
  const dstSha256 = createHash("sha256").update(dstBuf).digest("hex");

  if (dstStat.size >= SUPABASE_DEFAULT_OBJECT_LIMIT_BYTES) {
    throw new Error(`El archivo optimizado (${dstStat.size} bytes) sigue excediendo 1 GiB`);
  }

  const sb = createServiceClient();
  const mp4Key = `${PREFIX}/final/extraterrestres-cinema-ultra-v2.mp4`;
  const { error: upErr } = await sb.storage.from(BUCKET).upload(mp4Key, dstBuf, {
    upsert: true,
    contentType: "video/mp4",
  });
  if (upErr) throw new Error(`Upload MP4 falló: ${upErr.message}`);

  const srtPath = await findFile(ART_DIR, "subtitles-v2.srt");
  if (srtPath) {
    await sb.storage.from(BUCKET).upload(`${PREFIX}/subtitles-v2.srt`, await fs.readFile(srtPath), {
      upsert: true,
      contentType: "text/plain; charset=utf-8",
    });
  }
  const contactPath = await findFile(ART_DIR, "contact-sheet-v2.jpg");
  if (contactPath) {
    await sb.storage.from(BUCKET).upload(`${PREFIX}/contact-sheet-v2.jpg`, await fs.readFile(contactPath), {
      upsert: true,
      contentType: "image/jpeg",
    });
  }

  const repPath = await findFile(ART_DIR, "audit-report-v2.json");
  let rep: Record<string, unknown> = {};
  if (repPath) {
    rep = JSON.parse(await fs.readFile(repPath, "utf8")) as Record<string, unknown>;
  }
  const updatedRep = {
    ...rep,
    recoveredFromRunId: 52825965956,
    recoveredFromArtifactId: 18274190397,
    originalBytes: srcStat.size,
    originalSha256: srcSha256,
    bytes: dstStat.size,
    sizeMiB: +(dstStat.size / 1048576).toFixed(2),
    sha256: dstSha256,
    durationSeconds: +dstDurationSec.toFixed(2),
    durationMinutes: +(dstDurationSec / 60).toFixed(2),
    audioCopiedLosslessly: true,
    targetVideoBitrateKbps: targetKbps,
    storagePath: mp4Key,
  };
  await sb.storage.from(BUCKET).upload(
    `${PREFIX}/audit-report-v2.json`,
    Buffer.from(JSON.stringify(updatedRep, null, 2)),
    { upsert: true, contentType: "application/json" },
  );

  const da = (rep.directionAudit as { commercialApproved?: boolean; metrics?: Record<string, unknown>; issues?: string[] } | undefined);
  const loud = (rep.loudness as { integratedLufs?: number; truePeakDbtp?: number } | undefined);
  note("ext_v2_recovered", {
    ok: true,
    origMiB: +(srcStat.size / 1048576).toFixed(2),
    finalMiB: +(dstStat.size / 1048576).toFixed(2),
    durationMin: +(dstDurationSec / 60).toFixed(2),
    targetKbps,
    lufs: loud?.integratedLufs ?? null,
    truePeak: loud?.truePeakDbtp ?? null,
    approved: da?.commercialApproved ?? null,
    authenticMotionPct: da?.metrics?.authenticMotionPct ?? null,
    aiVideoPct: da?.metrics?.aiVideoPct ?? null,
    stockVideoPct: da?.metrics?.stockVideoPct ?? null,
    stillImagePct: da?.metrics?.stillImagePct ?? null,
    maxStillHoldSec: da?.metrics?.maxStillHoldSeconds ?? null,
    totalShots: da?.metrics?.totalShots ?? null,
    musicTracks: da?.metrics?.uniqueMusicTracks ?? null,
    veoAudioMixed: da?.metrics?.nativeAudioClipsPreserved ?? null,
    issues: da?.issues ?? [],
    cumulativeUsd: rep.cumulativeUsd ?? null,
    sha256Prefix: dstSha256.slice(0, 16),
  });
}

main().catch((err) => {
  const msg = err instanceof Error ? err.message : String(err);
  console.log(`::error title=ext_v2_recover_err::${msg.replace(/[\r\n]+/g, " ").slice(0, 1500)}`);
  console.error("[recover-ext-v2] FAILED:", err);
  process.exit(1);
});
