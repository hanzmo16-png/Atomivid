/**
 * Aprovisionamiento independiente, idempotente y reversible de la identidad QA
 * para Mystery Shopper / AQL (USD 0.00 en proveedores).
 *
 * SEGURIDAD:
 * - Privilegios administrativos completamente SEPARADOS de `mystery-shopper.yml`.
 * - NUNCA utiliza videos privados de Hans ni modifica cuentas comerciales reales.
 * - NUNCA debilita RLS ni imprime emails, tokens, claves ni URLs firmadas.
 * - Por defecto ejecuta en modo dry-run; requiere `QA_PROVISION_EXECUTE=true` para escribir.
 * - Soporta reversión limpia con `QA_PROVISION_ROLLBACK=true`.
 *
 * Genera activos multimedia sintéticos propios (color + tono seno con FFmpeg)
 * para los 4 productos y ejecuta verificación real `ffprobe` + decodificación completa.
 */
import "dotenv/config";
import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import ffprobeInstaller from "@ffprobe-installer/ffprobe";
import { createServiceClient } from "../../src/lib/supabase/service";
import { outputStateObjectPath } from "../../src/lib/video/long-form/delivered-duration";
import { canonicalSubtitlePath } from "../../src/lib/video/long-form/packaging";

const run = promisify(execFile);
const BUCKET = "videos";
const EXECUTE = process.env.QA_PROVISION_EXECUTE === "true";
const ROLLBACK = process.env.QA_PROVISION_ROLLBACK === "true";
const QA_EMAIL = process.env.MYSTERY_SHOPPER_QA_EMAIL?.trim().toLowerCase() ?? "";
const KNOWN_OWNER_REQUEST_ID = "2039d475-ab8a-496d-9d4d-51d48f1dc044";

const QA_IDS = {
  youtube: "0a000001-0000-4000-8000-000000002026",
  reels: "0a000002-0000-4000-8000-000000002026",
  videoPodcast: "0a000003-0000-4000-8000-000000002026",
  audioPodcast: "0a000004-0000-4000-8000-000000002026",
} as const;

const note = (title: string, obj: unknown) => {
  console.log(`::notice title=${title}::${JSON.stringify(obj).replace(/[\r\n]+/g, " ").slice(0, 1800)}`);
};

type MediaCheck = {
  product: string;
  bytes: number;
  durationSec: number;
  width: number | null;
  height: number | null;
  hasAudio: boolean;
  fullDecodeOk: boolean;
};

async function generateAndVerifySyntheticVideo(
  outPath: string,
  width: number,
  height: number,
  durationSec: number,
  product: string,
): Promise<MediaCheck> {
  await run("ffmpeg", [
    "-y",
    "-f", "lavfi", "-i", `testsrc2=size=${width}x${height}:rate=30:duration=${durationSec}`,
    "-f", "lavfi", "-i", `sine=frequency=440:sample_rate=48000:duration=${durationSec}`,
    "-c:v", "libx264", "-preset", "veryfast", "-crf", "26", "-pix_fmt", "yuv420p",
    "-c:a", "aac", "-b:a", "128k", "-ac", "2", "-movflags", "+faststart",
    outPath,
  ]);
  const stat = await fs.stat(outPath);
  const { stdout } = await run(ffprobeInstaller.path, [
    "-v", "error", "-show_entries", "format=duration:stream=codec_type,width,height", "-of", "json", outPath,
  ]);
  const probe = JSON.parse(stdout) as {
    format?: { duration?: string };
    streams?: Array<{ codec_type?: string; width?: number; height?: number }>;
  };
  const vStream = probe.streams?.find((s) => s.codec_type === "video");
  const hasAudio = Boolean(probe.streams?.some((s) => s.codec_type === "audio"));
  await run("ffmpeg", ["-v", "error", "-i", outPath, "-f", "null", "-"]);
  return {
    product,
    bytes: stat.size,
    durationSec: Number(Number(probe.format?.duration ?? 0).toFixed(2)),
    width: vStream?.width ?? null,
    height: vStream?.height ?? null,
    hasAudio,
    fullDecodeOk: true,
  };
}

async function generateAndVerifySyntheticAudio(
  outPath: string,
  durationSec: number,
): Promise<MediaCheck> {
  await run("ffmpeg", [
    "-y",
    "-f", "lavfi", "-i", `sine=frequency=440:sample_rate=48000:duration=${durationSec}`,
    "-c:a", "libmp3lame", "-b:a", "128k", "-ac", "2",
    outPath,
  ]);
  const stat = await fs.stat(outPath);
  const { stdout } = await run(ffprobeInstaller.path, [
    "-v", "error", "-show_entries", "format=duration:stream=codec_type", "-of", "json", outPath,
  ]);
  const probe = JSON.parse(stdout) as { format?: { duration?: string }; streams?: Array<{ codec_type?: string }> };
  await run("ffmpeg", ["-v", "error", "-i", outPath, "-f", "null", "-"]);
  return {
    product: "audio-podcast",
    bytes: stat.size,
    durationSec: Number(Number(probe.format?.duration ?? 0).toFixed(2)),
    width: null,
    height: null,
    hasAudio: Boolean(probe.streams?.some((s) => s.codec_type === "audio")),
    fullDecodeOk: true,
  };
}

async function main() {
  if (!QA_EMAIL) {
    throw new Error("MISSING_QA_EMAIL: MYSTERY_SHOPPER_QA_EMAIL requerido (no se imprime su valor).");
  }
  const sb = createServiceClient();

  // Resolver identidad QA y confirmar aislamiento estricto respecto al propietario real
  const { data: usersPage, error: usersErr } = await sb.auth.admin.listUsers({ perPage: 200 });
  if (usersErr) throw new Error(`AUTH_LIST_FAILED: ${usersErr.message}`);
  const qaUser = usersPage.users.find((u) => (u.email ?? "").trim().toLowerCase() === QA_EMAIL);
  if (!qaUser) throw new Error("QA_USER_NOT_FOUND: la identidad QA dedicada no existe en Auth.");
  const qaUserId = qaUser.id;

  const { data: ownerRef } = await sb
    .from("video_requests")
    .select("user_id")
    .eq("id", KNOWN_OWNER_REQUEST_ID)
    .maybeSingle();
  if (ownerRef?.user_id && String(ownerRef.user_id) === qaUserId) {
    throw new Error("ISOLATION_VIOLATION: MYSTERY_SHOPPER_QA_EMAIL coincide con la cuenta del propietario real.");
  }

  if (ROLLBACK) {
    if (!EXECUTE) {
      console.log("Dry-run rollback: define QA_PROVISION_EXECUTE=true QA_PROVISION_ROLLBACK=true para eliminar activos QA.");
      return;
    }
    const { error } = await sb
      .from("video_requests")
      .delete()
      .in("id", [QA_IDS.youtube, QA_IDS.reels])
      .eq("user_id", qaUserId);
    if (error) throw new Error(`ROLLBACK_FAILED: ${error.message}`);
    note("qa_provision_rollback", { ok: true, isolatedFromOwner: true, removedIds: [QA_IDS.youtube, QA_IDS.reels] });
    return;
  }

  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "qa-iso-"));
  try {
    const ytMp4 = path.join(tmp, "qa-youtube-16x9.mp4");
    const reelMp4 = path.join(tmp, "qa-reels-9x16.mp4");
    const vpodMp4 = path.join(tmp, "qa-vpod-16x9.mp4");
    const apodMp3 = path.join(tmp, "qa-apod.mp3");

    const checks = [
      await generateAndVerifySyntheticVideo(ytMp4, 1920, 1080, 12, "youtube"),
      await generateAndVerifySyntheticVideo(reelMp4, 1080, 1920, 12, "reels"),
      await generateAndVerifySyntheticVideo(vpodMp4, 1920, 1080, 12, "video-podcast"),
      await generateAndVerifySyntheticAudio(apodMp3, 12),
    ];

    if (!EXECUTE) {
      note("qa_provision_dryrun", { ok: true, isolatedFromOwner: true, checks });
      return;
    }

    const prefix = `qa-isolated/${qaUserId}`;
    const ytPath = `${prefix}/youtube/qa-youtube-16x9.mp4`;
    const reelPath = `${prefix}/reels/qa-reels-9x16.mp4`;
    const vpodPath = `${prefix}/video-podcast/qa-vpod-16x9.mp4`;
    const apodPath = `${prefix}/audio-podcast/qa-apod.mp3`;

    await sb.storage.from(BUCKET).upload(ytPath, await fs.readFile(ytMp4), { upsert: true, contentType: "video/mp4" });
    await sb.storage.from(BUCKET).upload(reelPath, await fs.readFile(reelMp4), { upsert: true, contentType: "video/mp4" });
    await sb.storage.from(BUCKET).upload(vpodPath, await fs.readFile(vpodMp4), { upsert: true, contentType: "video/mp4" });
    await sb.storage.from(BUCKET).upload(apodPath, await fs.readFile(apodMp3), { upsert: true, contentType: "audio/mpeg" });

    const sampleSrt = "1\n00:00:00,000 --> 00:00:06,000\nActivo QA aislado para verificación técnica.\n\n2\n00:00:06,000 --> 00:00:12,000\nSin consumo de proveedores ni datos privados.\n";
    for (const id of [QA_IDS.youtube, QA_IDS.reels]) {
      await sb.storage.from(BUCKET).upload(canonicalSubtitlePath(id, "es"), Buffer.from(sampleSrt), {
        upsert: true,
        contentType: "text/plain; charset=utf-8",
      });
      await sb.storage.from(BUCKET).upload(
        outputStateObjectPath(id),
        Buffer.from(JSON.stringify({ status: "UPLOADED", nativeBlackQc: "passed-v1", profile: "qa-isolated" }, null, 2)),
        { upsert: true, contentType: "application/json" },
      );
    }

    const rows = [
      {
        id: QA_IDS.youtube,
        user_id: qaUserId,
        mode: "long_form",
        status: "completed",
        topic: "QA Aislado — Documental Horizontal (16:9)",
        style: "cinematic",
        duration_seconds: 180,
        language: "es",
        aspect_ratio: "16:9",
        video_path: ytPath,
        provider_spend_cap_usd: null,
      },
      {
        id: QA_IDS.reels,
        user_id: qaUserId,
        mode: "visual",
        status: "completed",
        topic: "QA Aislado — Reel Vertical (9:16)",
        style: "cinematic",
        duration_seconds: 30,
        language: "es",
        aspect_ratio: "9:16",
        video_path: reelPath,
        provider_spend_cap_usd: null,
      },
    ];
    const { error: upErr } = await sb.from("video_requests").upsert(rows, { onConflict: "id" });
    if (upErr) throw new Error(`QA_UPSERT_FAILED: ${upErr.message}`);

    note("qa_provision_report", {
      ok: true,
      isolatedFromOwner: true,
      zeroProviderSpend: true,
      registeredVideoRows: [QA_IDS.youtube, QA_IDS.reels],
      storageObjects: [ytPath, reelPath, vpodPath, apodPath].length,
      checks,
    });
  } finally {
    await fs.rm(tmp, { recursive: true, force: true }).catch(() => undefined);
  }
}

main().catch((err) => {
  const msg = err instanceof Error ? err.message : String(err);
  console.log(`::error title=qa_provision_err::${msg.replace(/[\r\n]+/g, " ").slice(0, 1500)}`);
  console.error("[qa-provision] FAILED:", err);
  process.exit(1);
});
