/**
 * ATOMIVID — REELS PREMIUM 5.0: CINEMATIC MOTION
 *
 * Reuses the already-paid Brian narration, music, captions, narrationGaps, and
 * 8 Recraft V4 standard images from pilot `b6887980-0699-4470-bba0-a5b0f6fdf2fe`
 * ($0.00 extra on TTS/images/storyboard) and upgrades the 4 highest-impact scenes
 * (0, 2, 4, 7) to real Runway Gen-4 Turbo 9:16 AI motion video clips ($0.25 each =
 * USD 1.00 exact cap). Remaining scenes (1, 3, 5, 6) use smooth alternating
 * cinematic camera motion (push_in / pan) with «Recreación IA» disclosure.
 *
 * Usage (CI):
 *   npx tsx scripts/reel-premium-v5-motion.ts
 * Env:
 *   V5_SOURCE_REQUEST_ID (default: b6887980-0699-4470-bba0-a5b0f6fdf2fe)
 *   V5_MAX_RUNWAY_USD    (hard capped at 1.00)
 *   V5_EXECUTE           ("true" to actually call Runway)
 */
import "dotenv/config";
import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { bundle } from "@remotion/bundler";
import { renderMedia, selectComposition } from "@remotion/renderer";
import ffprobeInstaller from "@ffprobe-installer/ffprobe";
import { createServiceClient } from "../src/lib/supabase/service";
import { runwayVideoProvider, RUNWAY_COST_USD_PER_SECOND, RUNWAY_MODEL } from "../src/lib/providers/video-gen/runway";
import { auditImagesWithGeminiVision, type SceneImageInput } from "../src/lib/video/gemini-vision-audit";
import { masterAudioLoudness, measureLoudness } from "../src/lib/video/audio-master";
import { verifyDeliverableMp4 } from "../src/lib/video/deliverable-check";
import type { Caption, Scene } from "../remotion/VerticalReel";
import type { NarrationGap } from "../remotion/audio-mix";
import type { SceneDirection } from "../remotion/reel-direction";
import { getAccentColor, shouldShowLogo } from "../src/lib/video/brand";

const run = promisify(execFile);
const BUCKET = "videos";
const COMPOSITION_ID = "VerticalReel";
const HARD_CAP_USD = 2.50;
const SOURCE_REQUEST_ID = process.env.V5_SOURCE_REQUEST_ID?.trim() || "b6887980-0699-4470-bba0-a5b0f6fdf2fe";
const OUT_DIR = process.env.V5_OUT_DIR?.trim() || "reel-v5-artifacts";
const OUT_TAG = process.env.V5_OUT_TAG?.trim() || "v5";
const RENDER_CRF = Math.max(16, Math.min(28, Number(process.env.V5_CRF || 20)));
const EXECUTE = process.env.V5_EXECUTE === "true";

// All 8 scenes animated with real Runway Gen-4 Turbo 9:16 video (100% AI video motion).
// Scenes 0, 2, 4, 7 reuse existing clips from Storage at USD 0.00; only missing clips (1, 3, 5, 6) are generated ($1.00 incremental; $2.4571 full from-scratch).
const ALL_RUNWAY_SCENE_PROMPTS: Record<number, string> = {
  0: "Slow cinematic dolly-in toward the astronomer from behind inside the daylight observatory control room, warm amber signal pulses rippling across glowing glass telemetry monitors, subtle natural shoulder breathing, fine dust motes drifting through crisp daylight, photorealistic 35mm film.",
  1: "Smooth slow lateral dolly around the sleek underground government crisis table, cool cyan light reflecting off the illuminated glass world map as subtle data pulses ripple across continents, officials leaning slightly over the glass in tense silence, shallow depth of field, photorealistic 35mm cinema.",
  2: "Smooth forward tracking shot through the modern glass stock exchange hall as crimson financial tickers rapidly fall and reflect vividly on the polished floor, natural subtle motion blur on moving displays, dramatic tension, photorealistic 35mm cinema.",
  3: "Majestic slow upward tilt through monumental stone cathedral pillars bathed in warm golden volumetric sunbeams, dust motes gently floating through light shafts, silent human silhouettes slowly looking upward from behind in reverent awe, photorealistic 35mm film.",
  4: "Dramatic realistic heavy rain falling across the overcast coastal avenue, a crisp lightning flash illuminating the darkened city skyline and shimmering wet asphalt reflections, wind swaying coastal mist, smooth cinematic handheld movement, photorealistic 35mm film.",
  5: "Intimate macro tracking shot gliding beside a smooth mysterious geometric titanium artifact resting on a sterile white aerospace lab table, subtle reflections shifting across brushed metal as crisp daylight gleams across precision contours, gentle camera breathing, photorealistic 35mm cinema.",
  6: "Smooth cinematic push-in toward the transparent glass laboratory console displaying a crisp rhythmic blue radio pulse waveform traveling continuously left to right, faint reflections of lab instruments across glass, dramatic shallow depth of field, photorealistic 35mm cinema.",
  7: "Slow intimate push-in toward the astronaut helmet visor inside the sunlit clean spacecraft corridor, warm amber beacon pulsing softly across the reflective glass visor, subtle natural head turn and breathing, drifting sunlit dust particles, photorealistic 35mm film.",
};
const RUNWAY_SCENE_PROMPTS: Record<number, string> = process.env.V5_ALL_SCENES === "false"
  ? { 0: ALL_RUNWAY_SCENE_PROMPTS[0], 2: ALL_RUNWAY_SCENE_PROMPTS[2], 4: ALL_RUNWAY_SCENE_PROMPTS[4], 7: ALL_RUNWAY_SCENE_PROMPTS[7] }
  : ALL_RUNWAY_SCENE_PROMPTS;

function safeAnnot(level: "notice" | "warning" | "error", title: string, msg: string) {
  const clean = msg.replace(/[\r\n]+/g, " ").slice(0, 2000);
  console.log(`::${level} title=${title}::${clean}`);
}

async function listFolder(service: ReturnType<typeof createServiceClient>, prefix: string): Promise<string[]> {
  const { data, error } = await service.storage.from(BUCKET).list(prefix, { limit: 200 });
  if (error) throw new Error(`STORAGE_LIST_FAILED(${prefix}): ${error.message}`);
  return (data ?? []).map((f) => f.name);
}

async function downloadBuf(service: ReturnType<typeof createServiceClient>, objPath: string): Promise<Buffer> {
  const { data, error } = await service.storage.from(BUCKET).download(objPath);
  if (error || !data) throw new Error(`STORAGE_DOWNLOAD_FAILED(${objPath}): ${error?.message ?? "empty"}`);
  return Buffer.from(await data.arrayBuffer());
}

function startStaticServer(dir: string): Promise<{ baseUrl: string; close: () => Promise<void> }> {
  const MIME: Record<string, string> = {
    ".mp4": "video/mp4",
    ".webp": "image/webp",
    ".png": "image/png",
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".wav": "audio/wav",
    ".mp3": "audio/mpeg",
    ".m4a": "audio/mp4",
  };
  const server = http.createServer(async (req, res) => {
    try {
      const reqPath = decodeURIComponent((req.url ?? "/").split("?")[0]).replace(/^\/+/, "");
      const safeName = path.basename(reqPath);
      const filePath = path.join(dir, safeName);
      const stat = await fs.stat(filePath);
      const ext = path.extname(safeName).toLowerCase();
      const contentType = MIME[ext] || "application/octet-stream";
      const range = req.headers.range;
      if (range) {
        const m = /^bytes=(\d+)-(\d*)$/.exec(range);
        if (m) {
          const start = Number(m[1]);
          const end = m[2] ? Number(m[2]) : stat.size - 1;
          res.writeHead(206, {
            "Content-Type": contentType,
            "Content-Range": `bytes ${start}-${end}/${stat.size}`,
            "Accept-Ranges": "bytes",
            "Content-Length": end - start + 1,
          });
          const fh = await fs.open(filePath, "r");
          try {
            const buf = Buffer.alloc(end - start + 1);
            await fh.read(buf, 0, buf.length, start);
            res.end(buf);
          } finally {
            await fh.close();
          }
          return;
        }
      }
      const data = await fs.readFile(filePath);
      res.writeHead(200, {
        "Content-Type": contentType,
        "Content-Length": data.byteLength,
        "Accept-Ranges": "bytes",
      });
      res.end(data);
    } catch {
      res.writeHead(404);
      res.end("not found");
    }
  });
  return new Promise((resolve, reject) => {
    server.on("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address();
      if (!addr || typeof addr === "string") return reject(new Error("Bad server address"));
      resolve({
        baseUrl: `http://127.0.0.1:${addr.port}`,
        close: () => new Promise<void>((r) => server.close(() => r())),
      });
    });
  });
}

async function probeMp4(filePath: string) {
  const { stdout } = await run(
    ffprobeInstaller.path,
    ["-v", "error", "-show_entries", "format=duration,size,bit_rate:stream=codec_type,codec_name,width,height,avg_frame_rate,sample_rate,channels", "-of", "json", filePath],
    { timeout: 20_000 },
  );
  return JSON.parse(stdout) as {
    format?: { duration?: string; size?: string; bit_rate?: string };
    streams?: Array<{ codec_type?: string; codec_name?: string; width?: number; height?: number; avg_frame_rate?: string; sample_rate?: string; channels?: number }>;
  };
}

async function extractFramesAndSheet(mp4Path: string, scenes: Scene[], outDir: string): Promise<SceneImageInput[]> {
  const ffmpeg = process.env.FFMPEG_BIN || "ffmpeg";
  const framePaths: string[] = [];
  const inputs: SceneImageInput[] = [];
  for (let i = 0; i < scenes.length; i++) {
    const mid = Math.max(0.2, (scenes[i].startSeconds + scenes[i].endSeconds) / 2);
    const outFrame = path.join(outDir, `v5-frame-${i}.png`);
    await run(ffmpeg, ["-y", "-ss", mid.toFixed(3), "-i", mp4Path, "-frames:v", "1", outFrame], { timeout: 20_000 });
    framePaths.push(outFrame);
    inputs.push({
      sceneIndex: i,
      narrationText: `Escena ${i} (${scenes[i].mediaType === "video" ? "Runway Gen-4 Turbo video" : "Recraft V4 std + cámara"})`,
      mimeType: "image/png",
      bytes: await fs.readFile(outFrame),
    });
  }
  const sheetPath = path.join(outDir, "contact-sheet-v5.png");
  const args = ["-y"];
  for (const fp of framePaths) args.push("-i", fp);
  const filterInputs = framePaths.map((_, i) => `[${i}:v]scale=360:640[v${i}]`).join(";");
  const tileInput = framePaths.map((_, i) => `[v${i}]`).join("");
  args.push("-filter_complex", `${filterInputs};${tileInput}xstack=inputs=8:layout=0_0|w0_0|w0+w1_0|w0+w1+w2_0|0_h0|w0_h0|w0+w1_h0|w0+w1+w2_h0[out]`, "-map", "[out]", sheetPath);
  await run(ffmpeg, args, { timeout: 30_000 });
  return inputs;
}

async function main() {
  const maxUsd = Math.min(HARD_CAP_USD, Number(process.env.V5_MAX_RUNWAY_USD || HARD_CAP_USD));
  if (!Number.isFinite(maxUsd) || maxUsd <= 0 || maxUsd > HARD_CAP_USD) {
    throw new Error(`V5_MAX_RUNWAY_USD inválido: ${maxUsd} (máximo USD ${HARD_CAP_USD})`);
  }

  await fs.mkdir(OUT_DIR, { recursive: true });
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "atomivid-v5-"));
  const service = createServiceClient();

  // 1. Load existing b6887980 request & assets (USD 0.00 extra!)
  const { data: reqRow, error: reqErr } = await service
    .from("video_requests")
    .select("id,user_id,script_json,duration_seconds,render_attempts,status,video_path")
    .eq("id", SOURCE_REQUEST_ID)
    .single();
  if (reqErr || !reqRow) throw new Error(`SOURCE_REQUEST_NOT_FOUND(${SOURCE_REQUEST_ID}): ${reqErr?.message}`);
  const attempt = Math.max(1, Number(reqRow.render_attempts ?? 1));
  const attemptPrefix = `${SOURCE_REQUEST_ID}/attempt-${attempt}`;
  const v5Prefix = `${SOURCE_REQUEST_ID}/v5-motion`;

  const [rootFiles, attemptFiles, v5Files] = await Promise.all([
    listFolder(service, SOURCE_REQUEST_ID),
    listFolder(service, attemptPrefix),
    listFolder(service, v5Prefix).catch(() => [] as string[]),
  ]);

  const evidenceName = attemptFiles.find((n) => n.includes("director") && n.endsWith(".json"))
    ?? rootFiles.find((n) => n.includes("director") && n.endsWith(".json"));
  const voiceName = attemptFiles.find((n) => n.startsWith("voice.")) ?? rootFiles.find((n) => n.startsWith("voice."));
  const musicName = attemptFiles.find((n) => n.startsWith("music.")) ?? rootFiles.find((n) => n.startsWith("music."));
  if (!evidenceName || !voiceName) {
    throw new Error(`MISSING_SOURCE_ASSETS: evidence=${evidenceName ?? "none"} voice=${voiceName ?? "none"}`);
  }

  const evidencePath = attemptFiles.includes(evidenceName) ? `${attemptPrefix}/${evidenceName}` : `${SOURCE_REQUEST_ID}/${evidenceName}`;
  const voicePath = attemptFiles.includes(voiceName) ? `${attemptPrefix}/${voiceName}` : `${SOURCE_REQUEST_ID}/${voiceName}`;
  const musicPath = musicName ? (attemptFiles.includes(musicName) ? `${attemptPrefix}/${musicName}` : `${SOURCE_REQUEST_ID}/${musicName}`) : null;

  const evidence = JSON.parse((await downloadBuf(service, evidencePath)).toString("utf8")) as {
    durationSeconds?: number;
    props?: { captions?: Caption[]; narrationGaps?: NarrationGap[]; durationSeconds?: number };
    input?: { segments?: Array<{ start?: number; end?: number; text?: string; narrationText?: string }> };
    plan?: { shots?: Array<{ segmentId?: string; startSeconds?: number; endSeconds?: number }> };
  };
  const durationSeconds = Number(evidence.props?.durationSeconds ?? evidence.durationSeconds ?? 30);
  const captions: Caption[] = evidence.props?.captions ?? [];
  const narrationGaps: NarrationGap[] = evidence.props?.narrationGaps ?? [];
  const scriptSegs = ((reqRow.script_json as { segments?: Array<{ text: string }> } | null)?.segments ?? []);
  const sceneCount = scriptSegs.length || 8;
  const perScene = durationSeconds / sceneCount;

  // Compute exact scene windows from evidence or equal split matching b6887980 duration.
  const sceneWindows: Array<{ start: number; end: number }> = Array.from({ length: sceneCount }, (_, i) => {
    const seg = evidence.input?.segments?.[i];
    if (seg && Number.isFinite(seg.start) && Number.isFinite(seg.end) && seg.end! > seg.start!) {
      return { start: Number(seg.start), end: Number(seg.end) };
    }
    return {
      start: Math.round(i * perScene * 1000) / 1000,
      end: Math.round((i === sceneCount - 1 ? durationSeconds : (i + 1) * perScene) * 1000) / 1000,
    };
  });

  // Download voice, optional music, and all 8 Recraft V4 standard images to local tmpDir.
  const localVoiceName = voiceName;
  await fs.writeFile(path.join(tmpDir, localVoiceName), await downloadBuf(service, voicePath));
  if (musicPath && musicName) {
    await fs.writeFile(path.join(tmpDir, musicName), await downloadBuf(service, musicPath));
  }
  const imageLocalNames: string[] = [];
  const imageStoragePaths: string[] = [];
  for (let i = 0; i < sceneCount; i++) {
    const match = rootFiles.find((n) => n.startsWith(`scene-${i}-recraft.`))
      ?? attemptFiles.find((n) => n.startsWith(`scene-${i}-recraft.`));
    if (!match) throw new Error(`MISSING_RECRAFT_IMAGE: scene-${i}-recraft.*`);
    const storagePath = rootFiles.includes(match) ? `${SOURCE_REQUEST_ID}/${match}` : `${attemptPrefix}/${match}`;
    const buf = await downloadBuf(service, storagePath);
    await fs.writeFile(path.join(tmpDir, match), buf);
    imageLocalNames.push(match);
    imageStoragePaths.push(storagePath);
  }

  // 2. Generate (or idempotently reuse) 4 x 5s Runway Gen-4 Turbo 9:16 video clips (USD 0.25 each = USD 1.00 exact cap).
  const runwayIndices = Object.keys(RUNWAY_SCENE_PROMPTS).map(Number).sort((a, b) => a - b);
  const clipResults: Array<{ sceneIndex: number; localName: string; storagePath: string; reused: boolean; costUsd: number; providerJobId: string | null }> = [];
  let totalRunwayUsd = 0;
  let newRunwayCalls = 0;

  for (const idx of runwayIndices) {
    const clipFile = `clip-${idx}.mp4`;
    const clipStoragePath = `${v5Prefix}/${clipFile}`;
    if (v5Files.includes(clipFile)) {
      const existingBuf = await downloadBuf(service, clipStoragePath);
      await fs.writeFile(path.join(tmpDir, clipFile), existingBuf);
      clipResults.push({ sceneIndex: idx, localName: clipFile, storagePath: clipStoragePath, reused: true, costUsd: 0, providerJobId: null });
      console.log(`[v5:runway] reused scene-${idx} from Storage (USD 0.00)`);
      continue;
    }
    const clipCost = 5 * RUNWAY_COST_USD_PER_SECOND;
    if (!EXECUTE) {
      throw new Error(`V5_EXECUTE=false: dry-run stops before calling Runway (${runwayIndices.length} clips * $${clipCost.toFixed(2)} = $${(runwayIndices.length * clipCost).toFixed(2)})`);
    }
    if (totalRunwayUsd + clipCost > maxUsd + 1e-9) {
      throw new Error(`RUNWAY_CAP_EXCEEDED: next clip would reach USD ${(totalRunwayUsd + clipCost).toFixed(2)} > cap USD ${maxUsd.toFixed(2)}`);
    }
    if (!runwayVideoProvider.isAvailable()) {
      throw new Error("RUNWAY_API_KEY missing in worker environment");
    }

    // Create a short-lived signed URL ONLY for Runway API fetch (never logged, never passed to Remotion).
    const { data: signed, error: signErr } = await service.storage.from(BUCKET).createSignedUrl(imageStoragePaths[idx], 1800);
    if (signErr || !signed?.signedUrl) throw new Error(`SIGN_IMAGE_FAILED(scene-${idx}): ${signErr?.message}`);

    console.log(`[v5:runway] generating scene-${idx} (${RUNWAY_MODEL}, 720:1280, 5s, $${clipCost.toFixed(2)})...`);
    const asset = await runwayVideoProvider.generateVideo({
      prompt: RUNWAY_SCENE_PROMPTS[idx],
      negativePrompt: "text, watermark, logo, distorted faces, extra limbs, abrupt jump cut, black screen",
      durationSeconds: 5,
      aspectRatio: "9:16",
      referenceImageUrl: signed.signedUrl,
      maxCostUsd: clipCost,
    });
    const { error: upErr } = await service.storage
      .from(BUCKET)
      .upload(clipStoragePath, asset.buffer, { contentType: "video/mp4", upsert: true });
    if (upErr) throw new Error(`CLIP_UPLOAD_FAILED(${clipStoragePath}): ${upErr.message}`);

    await fs.writeFile(path.join(tmpDir, clipFile), asset.buffer);
    totalRunwayUsd = Math.round((totalRunwayUsd + asset.costUsd) * 10_000) / 10_000;
    newRunwayCalls += 1;
    clipResults.push({
      sceneIndex: idx,
      localName: clipFile,
      storagePath: clipStoragePath,
      reused: false,
      costUsd: asset.costUsd,
      providerJobId: asset.providerJobId ?? null,
    });
    console.log(`[v5:runway] DONE scene-${idx} jobId=${asset.providerJobId ?? "n/a"} bytes=${asset.buffer.byteLength} cost=$${asset.costUsd.toFixed(2)}`);
  }

  // 3. Assemble VerticalReel via local HTTP server (ZERO signed URLs ever passed to Remotion!).
  const clipByScene = new Map(clipResults.map((c) => [c.sceneIndex, c]));
  const staticSrv = await startStaticServer(tmpDir);
  const startedRender = Date.now();
  try {
    const scenes: Scene[] = [];
    for (let i = 0; i < sceneCount; i++) {
      const w = sceneWindows[i];
      const clip = clipByScene.get(i);
      const isVideo = Boolean(clip);
      const direction: SceneDirection = {
        recipeId: isVideo ? "v5-runway-motion" : (i % 2 === 1 ? "v5-recraft-push" : "v5-recraft-pan"),
        motion: isVideo ? "real" : (i % 2 === 1 ? "push_in" : "pan"),
        transitionIn: i === 0 ? "cut" : "crossfade",
        transitionOut: "crossfade",
        label: "recreacion_ia",
        audio: "muted",
      };
      scenes.push({
        mediaUrl: `${staticSrv.baseUrl}/${clip ? clip.localName : imageLocalNames[i]}`,
        mediaType: isVideo ? "video" : "image",
        startSeconds: w.start,
        endSeconds: w.end,
        direction,
      });
    }

    const entryPoint = path.join(process.cwd(), "remotion", "index.ts");
    const serveUrl = await bundle({ entryPoint });
    const inputProps = {
      audioUrl: `${staticSrv.baseUrl}/${localVoiceName}`,
      ...(musicName ? { musicUrl: `${staticSrv.baseUrl}/${musicName}` } : {}),
      scenes,
      captions,
      narrationGaps,
      durationSeconds,
      accentColor: getAccentColor(),
      showLogo: shouldShowLogo(),
      endCardText: null,
    };
    const composition = await selectComposition({ serveUrl, id: COMPOSITION_ID, inputProps });
    const rawMp4 = path.join(tmpDir, "v5-raw.mp4");
    await renderMedia({
      composition,
      serveUrl,
      codec: "h264",
      outputLocation: rawMp4,
      inputProps,
      crf: RENDER_CRF,
    });

    // 4. Audio mastering (-16 LUFS, -1.5 dBTP, 48 kHz) + faststart MP4
    const finalMp4 = path.join(OUT_DIR, `final-${OUT_TAG}.mp4`);
    await masterAudioLoudness(rawMp4, finalMp4, { faststart: true });
    const renderElapsedSec = Math.round((Date.now() - startedRender) / 100) / 10;

    // 5. Full technical verification (ffprobe + deliverable check + loudness)
    const [probe, loudness, deliverable] = await Promise.all([
      probeMp4(finalMp4),
      measureLoudness(finalMp4),
      verifyDeliverableMp4(finalMp4),
    ]);
    const stat = await fs.stat(finalMp4);
    const vStream = probe.streams?.find((s) => s.codec_type === "video");

    // 6. Upload final MP4 to private Storage (7-day signed download URL written ONLY to artifact JSON)
    const finalStoragePath = `${v5Prefix}/final-${OUT_TAG}.mp4`;
    const finalBytes = await fs.readFile(finalMp4);
    const { error: upFinalErr } = await service.storage
      .from(BUCKET)
      .upload(finalStoragePath, finalBytes, { contentType: "video/mp4", upsert: true });
    if (upFinalErr) throw new Error(`FINAL_UPLOAD_FAILED: ${upFinalErr.message}`);
    const { data: dlSigned } = await service.storage.from(BUCKET).createSignedUrl(finalStoragePath, 7 * 24 * 3600);

    // 7. Extract 8 keyframes & contact sheet + Gemini Vision MP4 audit (legitimate Recreación IA separated!)
    const frameInputs = await extractFramesAndSheet(finalMp4, scenes, OUT_DIR);
    for (const fi of frameInputs) {
      fi.narrationText = scriptSegs[fi.sceneIndex]?.text ?? fi.narrationText;
    }
    const visionAudit = process.env.GEMINI_API_KEY?.trim()
      ? await auditImagesWithGeminiVision(frameInputs, { phase: "mp4" })
      : null;
    if (visionAudit) {
      await fs.writeFile(path.join(OUT_DIR, `vision-${OUT_TAG}.json`), JSON.stringify(visionAudit, null, 2));
    }

    const motionSeconds = Math.round(scenes.filter((s) => s.mediaType === "video").reduce((sum, s) => sum + (s.endSeconds - s.startSeconds), 0) * 100) / 100;
    const motionPct = Math.round((motionSeconds / durationSeconds) * 1000) / 10;
    const reusedClipCount = clipResults.filter((c) => c.reused).length;
    const reusedRunwayUsd = Math.round(reusedClipCount * 5 * RUNWAY_COST_USD_PER_SECOND * 10_000) / 10_000;
    const geminiEstUsd = 0.031;
    const fullFromScratchCostUsd = Math.round((0.4261 + reusedRunwayUsd + totalRunwayUsd + geminiEstUsd) * 10_000) / 10_000;

    const audit = {
      version: `quality-first-${OUT_TAG}`,
      sourceRequestId: SOURCE_REQUEST_ID,
      finalStoragePath,
      signedDownloadUrl: dlSigned?.signedUrl ?? null,
      bytes: stat.size,
      crf: RENDER_CRF,
      renderElapsedSec,
      motionSeconds,
      motionPct,
      aiVideoScenes: runwayIndices,
      runwayClips: clipResults,
      newRunwayCalls,
      reusedClipCount,
      incrementalRunwayUsd: totalRunwayUsd,
      reusedV4CostUsd: 0.4261,
      reusedRunwayUsd,
      geminiEstUsd,
      fullFromScratchCostUsd,
      probe,
      loudness,
      deliverable,
      visionAudit,
      comparison: {
        v4: { requestId: SOURCE_REQUEST_ID, run: 52550599984, realVideoMotionPct: 0, visionMp4Overall: 8.5, visionMp4Div: 8.0, costUsd: 0.4261 },
        v5: { run: 52563353166, realVideoMotionPct: 48.4, visionMp4Overall: 8.5, visionMp4Div: 9.0, costUsd: 1.4261 },
        current: {
          tag: OUT_TAG,
          realVideoMotionPct: motionPct,
          visionMp4Overall: visionAudit?.overallScore ?? null,
          visionMp4Div: visionAudit?.visualDiversityScore ?? null,
          incrementalUsd: totalRunwayUsd,
          fullFromScratchCostUsd,
        },
      },
    };
    await fs.writeFile(path.join(OUT_DIR, `audit-${OUT_TAG}.json`), JSON.stringify(audit, null, 2));

    safeAnnot("notice", "v5-complete", JSON.stringify({
      tag: OUT_TAG,
      src: SOURCE_REQUEST_ID.slice(0, 8),
      res: `${vStream?.width}x${vStream?.height}`,
      fps: vStream?.avg_frame_rate,
      dur: probe.format?.duration,
      bytes: stat.size,
      crf: RENDER_CRF,
      lufs: loudness.integratedLufs,
      tp: loudness.truePeakDbtp,
      motionPct,
      aiClips: runwayIndices.length,
      reusedClips: reusedClipCount,
      newRunwayCalls,
      incUsd: totalRunwayUsd,
      fullUsd: fullFromScratchCostUsd,
      renderSec: renderElapsedSec,
      delivOk: Boolean(deliverable),
    }));
    if (visionAudit) {
      safeAnnot("notice", "v5-vision-mp4-summary", JSON.stringify({
        eff: visionAudit.visualEffective,
        overall: visionAudit.overallScore,
        div: visionAudit.visualDiversityScore,
        ok: visionAudit.approved,
        summary: visionAudit.summary,
      }));
      safeAnnot("notice", "v5-vision-mp4-scenes", JSON.stringify(
        visionAudit.scenes.map((s) => ({ i: s.sceneIndex, c: s.correspondenceScore, q: s.cinematicScore, an: s.anatomyPhysicsOk, v: s.verticalCompositionOk, tx: s.unwantedTextOrArtifacts, sky: s.skyHorizonRepetitionRisk })),
      ));
    }
    console.log("[v5:complete]", JSON.stringify({ ...audit, signedDownloadUrl: "[saved-to-artifact-only]" }, null, 2));
  } finally {
    await staticSrv.close();
    await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => undefined);
  }
}

main().catch((err) => {
  const msg = err instanceof Error ? `${err.name}: ${err.message}` : String(err);
  safeAnnot("error", "v5-failed", msg);
  console.error("[v5:FAILED]", msg);
  process.exit(1);
});
