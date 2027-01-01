/**
 * ATOMIVID — Verificación audiovisual REAL de subtítulos cinematográficos (#320).
 *
 * Costo: USD 0.00 (ZERO llamadas a proveedores pagados, ZERO modificación de NEFILIM V1/V2/V3).
 * Produce 3 muestras MP4 reales (Video Podcast 16:9, YouTube Long Form 16:9, Reels 9:16)
 * usando directamente `buildCinematicAss`, `buildBurnedSubtitleFilter`, `buildSrtFromCues`,
 * `assertSubtitlesReadyForDelivery` y `attachLongFormSubtitles` (Long Form mov_text).
 *
 * Extrae 9 fotogramas reales (inicio / centro / final en diálogo activo), mide el cambio
 * real de píxeles frente a un control sin subtítulos (banda de subtítulos > 0, banda de
 * rostros == 0), y verifica los 6 rechazos fail-closed obligatorios.
 */
import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import ffprobeInstaller from "@ffprobe-installer/ffprobe";
import {
  assertSubtitlesReadyForDelivery,
  buildBurnedSubtitleFilter,
  buildCinematicAss,
  buildSrtFromCues,
  getSubtitleProfile,
  validateEditorialSubtitlesBeforeTts,
  verifySubtitlesBeforeDelivery,
  type SubtitleCueInput,
  type SubtitleFormat,
} from "../src/lib/subtitles/cinematic-subtitle-policy";
import { attachLongFormSubtitles, subtitleTrackCount } from "../src/lib/video/long-form/subtitle-track";

const run = promisify(execFile);
const OUT_DIR = process.env.SUBTITLE_VERIFY_OUT_DIR?.trim() || "subtitle-real-artifacts";

type FormatSpec = {
  format: SubtitleFormat;
  w: number;
  h: number;
  durationSec: number;
  cues: SubtitleCueInput[];
  sampleTimes: [number, number, number];
};

const SPECS: FormatSpec[] = [
  {
    format: "video-podcast",
    w: 1920,
    h: 1080,
    durationSec: 12,
    cues: [
      { startSeconds: 0.4, endSeconds: 3.8, text: "Bienvenidos a Crónicas y Misterios del Universo." },
      { startSeconds: 4.1, endSeconds: 7.7, text: "¿Existieron realmente los gigantes en la Antigüedad?" },
      { startSeconds: 8.0, endSeconds: 11.4, text: "Analicemos las fuentes históricas y el Libro de Enoc." },
    ],
    sampleTimes: [1.5, 5.5, 9.5],
  },
  {
    format: "long-form",
    w: 1920,
    h: 1080,
    durationSec: 12,
    cues: [
      { startSeconds: 0.4, endSeconds: 3.8, text: "Hace miles de años, relatos antiguos hablaron de gigantes." },
      { startSeconds: 4.1, endSeconds: 7.7, text: "En los manuscritos de Qumrán aparece un libro perdido." },
      { startSeconds: 8.0, endSeconds: 11.4, text: "¿Qué revela realmente la evidencia arqueológica actual?" },
    ],
    sampleTimes: [1.5, 5.5, 9.5],
  },
  {
    format: "reels",
    w: 1080,
    h: 1920,
    durationSec: 10,
    cues: [
      { startSeconds: 0.3, endSeconds: 3.2, text: "¿Los gigantes existieron?" },
      { startSeconds: 3.5, endSeconds: 6.4, text: "El Libro de Enoc describe a los Vigilantes." },
      { startSeconds: 6.7, endSeconds: 9.4, text: "Lo que descubrieron en Qumrán cambia todo." },
    ],
    sampleTimes: [1.2, 4.8, 7.8],
  },
];

async function extractBandRaw(videoPath: string, tSec: number, cropFilter: string): Promise<Buffer> {
  const { stdout } = await run("ffmpeg", [
    "-v", "error", "-ss", tSec.toFixed(2), "-i", videoPath,
    "-frames:v", "1", "-vf", `${cropFilter},format=gray`, "-f", "rawvideo", "pipe:1",
  ], { encoding: "buffer", maxBuffer: 25 * 1024 * 1024 });
  return stdout as Buffer;
}

function bandDiffRatio(a: Buffer, b: Buffer): number {
  const n = Math.min(a.length, b.length);
  if (n === 0) return 0;
  let changed = 0;
  for (let i = 0; i < n; i++) {
    if (Math.abs(a[i] - b[i]) > 18) changed += 1;
  }
  return Number(((changed / n) * 100).toFixed(3));
}

async function ffprobeMeta(filePath: string): Promise<{ durationSec: number; width: number; height: number; videoCodec: string; audioCodec: string }> {
  const { stdout } = await run(ffprobeInstaller.path, [
    "-v", "error", "-show_entries", "format=duration:stream=codec_type,codec_name,width,height",
    "-of", "json", filePath,
  ]);
  const j = JSON.parse(stdout) as { format?: { duration?: string }; streams?: Array<{ codec_type?: string; codec_name?: string; width?: number; height?: number }> };
  const v = j.streams?.find((s) => s.codec_type === "video");
  const a = j.streams?.find((s) => s.codec_type === "audio");
  return {
    durationSec: Number(Number(j.format?.duration ?? 0).toFixed(2)),
    width: v?.width ?? 0,
    height: v?.height ?? 0,
    videoCodec: v?.codec_name ?? "",
    audioCodec: a?.codec_name ?? "",
  };
}

async function main() {
  await fs.mkdir(OUT_DIR, { recursive: true });
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "atomivid-sub-verify-"));
  const results: Array<Record<string, unknown>> = [];

  try {
    for (const spec of SPECS) {
      const profile = getSubtitleProfile(spec.format);
      // 1. Pre-TTS editorial validation
      validateEditorialSubtitlesBeforeTts(spec.cues.map((c) => c.text));

      // 2. Build ASS + SRT using production policy module
      const assContent = buildCinematicAss(spec.format, spec.cues);
      const srtContent = buildSrtFromCues(spec.cues);
      const assPath = path.join(tmp, `${spec.format}.ass`);
      const srtOutPath = path.join(OUT_DIR, `${spec.format}.srt`);
      await fs.writeFile(assPath, assContent, "utf8");
      await fs.writeFile(srtOutPath, srtContent, "utf8");

      // 3. Render control MP4 (no subtitles) with high-contrast alternating dark/light sections
      const controlMp4 = path.join(tmp, `${spec.format}-control.mp4`);
      const faceY = Math.round(spec.h * 0.22);
      const faceH = Math.round(spec.h * 0.28);
      const faceX = Math.round(spec.w * 0.35);
      const faceW = Math.round(spec.w * 0.3);
      const bgFilter =
        `drawbox=x=0:y=0:w=iw:h=ih:color=0x0d1b2a@1:t=fill:enable='lt(t,4)',` +
        `drawbox=x=0:y=0:w=iw:h=ih:color=0xd9dde2@1:t=fill:enable='between(t,4,8)',` +
        `drawbox=x=0:y=0:w=iw:h=ih:color=0x111827@1:t=fill:enable='gte(t,8)',` +
        `drawbox=x=${faceX}:y=${faceY}:w=${faceW}:h=${faceH}:color=0x334155@0.55:t=fill,` +
        `drawbox=x=${faceX}:y=${faceY}:w=${faceW}:h=${faceH}:color=0x38bdf8@0.9:t=4`;
      await run("ffmpeg", [
        "-y", "-f", "lavfi", "-i", `color=c=0x0d1b2a:s=${spec.w}x${spec.h}:r=30:d=${spec.durationSec}`,
        "-f", "lavfi", "-i", `sine=frequency=220:sample_rate=48000:duration=${spec.durationSec}`,
        "-vf", bgFilter,
        "-c:v", "libx264", "-preset", "veryfast", "-crf", "22", "-pix_fmt", "yuv420p",
        "-c:a", "aac", "-b:a", "128k", "-shortest", controlMp4,
      ]);

      // 4. Burn cinematic ASS subtitles via production filter helper
      const burnedMp4 = path.join(tmp, `${spec.format}-burned.mp4`);
      await run("ffmpeg", [
        "-y", "-i", controlMp4,
        "-vf", buildBurnedSubtitleFilter(assPath),
        "-c:v", "libx264", "-preset", "veryfast", "-crf", "22", "-pix_fmt", "yuv420p",
        "-c:a", "copy", "-movflags", "+faststart", burnedMp4,
      ]);

      // 5. For Long Form, also run attachLongFormSubtitles to verify mov_text track muxing
      let finalMp4 = path.join(OUT_DIR, `${spec.format}-sample.mp4`);
      let embeddedSubtitleTracks = 0;
      if (spec.format === "long-form") {
        const attached = await attachLongFormSubtitles({
          videoPath: burnedMp4,
          captions: spec.cues,
          durationSeconds: spec.durationSec,
          language: "es",
        });
        await fs.copyFile(attached.videoPath, finalMp4);
        embeddedSubtitleTracks = await subtitleTrackCount(finalMp4);
        await fs.rm(attached.directory, { recursive: true, force: true }).catch(() => {});
      } else {
        await fs.copyFile(burnedMp4, finalMp4);
      }

      // 6. Mandatory fail-closed delivery gate
      const audit = assertSubtitlesReadyForDelivery({
        format: spec.format,
        cues: spec.cues,
        durationSeconds: spec.durationSec,
        burnedInPresent: true,
        downloadableSrtContent: srtContent,
        marginBottomPct: profile.safeMarginBottomPct,
      });

      // 7. Extract 3 real PNG frames (start / center / end) and verify pixel-level visibility & face clearance
      const subBandY = Math.round(spec.h * (1 - profile.safeMarginBottomPct - 0.16));
      const subBandH = Math.round(spec.h * 0.16);
      const subCrop = `crop=${spec.w}:${subBandH}:0:${subBandY}`;
      const faceCrop = `crop=${faceW}:${faceH}:${faceX}:${faceY}`;

      const frameChecks = [];
      const labels = ["start", "center", "end"] as const;
      for (let i = 0; i < 3; i++) {
        const t = spec.sampleTimes[i];
        const pngOut = path.join(OUT_DIR, `${spec.format}-${labels[i]}.png`);
        await run("ffmpeg", ["-y", "-v", "error", "-ss", t.toFixed(2), "-i", finalMp4, "-frames:v", "1", pngOut]);

        const subWith = await extractBandRaw(finalMp4, t, subCrop);
        const subCtrl = await extractBandRaw(controlMp4, t, subCrop);
        const faceWith = await extractBandRaw(finalMp4, t, faceCrop);
        const faceCtrl = await extractBandRaw(controlMp4, t, faceCrop);
        const subDiffPct = bandDiffRatio(subWith, subCtrl);
        const faceDiffPct = bandDiffRatio(faceWith, faceCtrl);
        if (subDiffPct < 0.2) {
          throw new Error(`SUBTITLE_NOT_VISIBLE (${spec.format} ${labels[i]}): subDiffPct=${subDiffPct}%`);
        }
        if (faceDiffPct > 0.05) {
          throw new Error(`SUBTITLE_OVERLAPS_FACE (${spec.format} ${labels[i]}): faceDiffPct=${faceDiffPct}%`);
        }
        frameChecks.push({ label: labels[i], tSec: t, png: path.basename(pngOut), subDiffPct, faceDiffPct, passed: true });
      }

      const meta = await ffprobeMeta(finalMp4);
      results.push({
        format: spec.format,
        mp4: path.basename(finalMp4),
        srt: path.basename(srtOutPath),
        meta,
        embeddedSubtitleTracks,
        safeMarginBottomPct: profile.safeMarginBottomPct,
        auditOk: audit.ok,
        cueCount: audit.cueCount,
        maxLinesObserved: audit.maxLinesObserved,
        frameChecks,
        verdict: "PASS",
      });
    }

    // 8. Negative regression proofs (all 6 mandatory rejection modes)
    const negatives = {
      noBurnedIn: !verifySubtitlesBeforeDelivery({
        format: "video-podcast",
        cues: SPECS[0].cues,
        durationSeconds: 12,
        burnedInPresent: false,
        downloadableSrtContent: buildSrtFromCues(SPECS[0].cues),
        marginBottomPct: 0.075,
      }).ok,
      missingSrt: !verifySubtitlesBeforeDelivery({
        format: "long-form",
        cues: SPECS[1].cues,
        durationSeconds: 12,
        burnedInPresent: true,
        downloadableSrtContent: "",
        marginBottomPct: 0.075,
      }).ok,
      desyncedOverlap: !verifySubtitlesBeforeDelivery({
        format: "reels",
        cues: [
          { startSeconds: 0, endSeconds: 4, text: "Uno." },
          { startSeconds: 3.2, endSeconds: 14, text: "Dos." },
        ],
        durationSeconds: 10,
        burnedInPresent: true,
        downloadableSrtContent: "1\n00:00:00,000 --> 00:00:04,000\nUno.\n",
        marginBottomPct: 0.18,
      }).ok,
      offScreenText: !verifySubtitlesBeforeDelivery({
        format: "reels",
        cues: [{ startSeconds: 0, endSeconds: 3, text: "X".repeat(60) }],
        durationSeconds: 10,
        burnedInPresent: true,
        downloadableSrtContent: "1\n00:00:00,000 --> 00:00:03,000\nXXXX\n",
        marginBottomPct: 0.18,
      }).ok,
      invalidTags: !verifySubtitlesBeforeDelivery({
        format: "video-podcast",
        cues: [{ startSeconds: 0, endSeconds: 3, text: "<font>Mal</font> undefined" }],
        durationSeconds: 10,
        burnedInPresent: true,
        downloadableSrtContent: "1\n00:00:00,000 --> 00:00:03,000\nMal\n",
        marginBottomPct: 0.075,
      }).ok,
      overTwoLines: !verifySubtitlesBeforeDelivery({
        format: "long-form",
        cues: [{ startSeconds: 0, endSeconds: 3, text: "Uno\nDos\nTres" }],
        durationSeconds: 10,
        burnedInPresent: true,
        downloadableSrtContent: "1\n00:00:00,000 --> 00:00:03,000\nUno\n",
        marginBottomPct: 0.075,
      }).ok,
    };

    if (!Object.values(negatives).every(Boolean)) {
      throw new Error(`NEGATIVE_REGRESSION_FAILED: ${JSON.stringify(negatives)}`);
    }

    const report = {
      ok: true,
      costUsd: 0,
      nefilimModified: false,
      results,
      negativeRegressionsBlocked: negatives,
    };
    await fs.writeFile(path.join(OUT_DIR, "subtitle-verification-report.json"), JSON.stringify(report, null, 2));
    console.log(`::notice title=subtitle_real_audit::${JSON.stringify(report)}`);
  } finally {
    await fs.rm(tmp, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error(`::error title=subtitle_real_error::${String(err)}`);
  process.exit(1);
});
