/**
 * Certificación real de 1 Reel premium de 30 s (autorizada por Hans, tope USD 1.10, objetivo USD 0.75).
 *
 * Reutiliza el pipeline REAL de producción (sin motores paralelos ni mocks):
 *   generateScriptForRequest (Anthropic claude-sonnet-5)
 *   → checkScriptQuality + auditReelScriptRetention + directorReelPreflight
 *   → video_requests (mode=visual, 30s, es, El Duro Hans, FLUX 9:16, director_requested=true, cap=1.10)
 *   → runRenderJob (voz, FLUX IA, música, subtítulos dinámicos, Director, Remotion 1080×1920@30,
 *                   loudnorm -16 LUFS / faststart / 48 kHz, verifyDeliverableMp4, attestOutput SHA-256)
 *   → auditoría final del archivo real (ffprobe, MOOV/MDAT, loudness, SHA-256, ledger, URL firmada 7 días).
 *
 * Nunca altera REEL_MAX_PROVIDER_SPEND_USD global, Long Form ni Corrector 2.0.
 */
import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import ffprobeInstaller from "@ffprobe-installer/ffprobe";
import { createServiceClient } from "../src/lib/supabase/service";
import { generateScriptForRequest } from "../src/lib/video/generate-script";
import { auditReelScriptRetention, checkScriptQuality } from "../src/lib/video/script-quality";
import { targetWordsFor } from "../src/lib/video/script-pacing";
import { directorReelPreflight } from "../src/lib/video/director/data-card";
import { directorRenderAllowed } from "../src/lib/video/director/render-access";
import { fluxAllowedFor } from "../src/lib/video/flux-images";
import { recraftAllowedFor } from "../src/lib/video/recraft-access";
import { runRenderJob } from "../src/lib/video/run-job";
import { measureLoudness } from "../src/lib/video/audio-master";
import { attestationPath } from "../src/lib/video/output-attestation";
import { evaluateReelEconomics, estimateReelTierCostBreakdown } from "../src/lib/billing/reel-economics";
import { auditReelStoryboard } from "../src/lib/video/cinematic-ultra-quality";
import { checkScriptEditorialQuality } from "../src/lib/video/editorial-qa";
import { reviewScriptContextually } from "../src/lib/video/gemini-editorial-review";
import { auditImagesWithGeminiVision, type SceneImageInput } from "../src/lib/video/gemini-vision-audit";
import { buildStoryboard } from "../src/lib/video/storyboard";
import type { GeneratedScript } from "../src/lib/providers/types";
import { inspectCompleteMp4 } from "./mystery-shopper/quality-loop/full-media";

const BRIAN_VOICE_ID = "nPczCjzI2devNBz1zQrb";
const DEFAULT_CAP_USD = 0.60;
const TARGET_COST_USD = 0.484;
const PREMIUM_V2_SCRIPT: GeneratedScript = {
  title: "¿Qué pasaría si mañana recibiéramos una señal inteligente?",
  segments: [
    {
      text: "Imagina que mañana un observatorio confirma una señal inteligente real.",
      visualQuery: "over-the-shoulder view of single astronomer back beside glowing telemetry monitor inside daylight observatory control room",
      visualConcepts: ["daylight observatory control room monitor", "single astronomer back over shoulder"],
      energy: "high",
      emphasisWords: ["señal", "inteligente"],
    },
    {
      text: "Los gobiernos activarían salas de crisis en absoluto secreto.",
      visualQuery: "low-angle view of sleek underground government crisis table with illuminated glass world map cool fluorescent light",
      visualConcepts: ["underground crisis table glass map", "cool fluorescent command room architecture"],
      energy: "high",
      emphasisWords: ["gobiernos", "secreto"],
    },
    {
      text: "Las bolsas de todo el mundo se desplomarían y el dinero perdería su valor.",
      visualQuery: "macro close-up of red falling financial ticker displays inside modern glass stock exchange hall crimson reflections",
      visualConcepts: ["red falling financial ticker displays", "modern glass stock exchange hall"],
      energy: "high",
      emphasisWords: ["bolsas", "desplomarían"],
    },
    {
      text: "Líderes religiosos reunirían millones buscando explicar nuestro lugar.",
      visualQuery: "wide architectural shot of golden sunlight streaming through monumental cathedral pillars silent silhouettes from behind",
      visualConcepts: ["golden sunlight monumental cathedral pillars", "silent silhouettes seen from behind"],
      energy: "medium",
      emphasisWords: ["religiosos", "millones"],
    },
    {
      text: "Tormentas y apagones desatarían pánico en cada gran ciudad.",
      visualQuery: "dramatic overcast coastal avenue during heavy rain and lightning flash over darkened city skyline wet asphalt reflections",
      visualConcepts: ["overcast coastal avenue heavy rain", "lightning flash darkened city skyline"],
      energy: "high",
      emphasisWords: ["Tormentas", "pánico"],
    },
    {
      text: "Ingenieros estudiarían una tecnología imposible con miedo y asombro.",
      visualQuery: "macro detail of smooth mysterious geometric titanium artifact resting on sterile white aerospace lab table crisp daylight",
      visualConcepts: ["geometric titanium artifact white lab", "aerospace cleanroom macro daylight"],
      energy: "medium",
      emphasisWords: ["tecnología", "imposible"],
    },
    {
      text: "La revelación cambiaría la historia: jamás estuvimos solos.",
      visualQuery: "close-up of crisp blue rhythmic radio pulse waveform displayed on modern transparent laboratory glass console",
      visualConcepts: ["blue radio pulse waveform console", "transparent laboratory glass display"],
      energy: "high",
      emphasisWords: ["revelación", "solos"],
    },
    {
      text: "Lo inquietante será descubrir qué esperan cuando respondamos.",
      visualQuery: "dramatic side profile of single astronaut helmet visor reflecting warm amber beacon inside sunlit clean spacecraft corridor",
      visualConcepts: ["astronaut visor warm amber reflection", "sunlit clean spacecraft corridor profile"],
      energy: "medium",
      emphasisWords: ["inquietante", "respondamos"],
    },
  ],
};
const DURATION_SECONDS = 30;
const LANGUAGE = "es" as const;
const STYLE = process.env.CERT_STYLE?.trim() || "Motivacional";
const IMAGE_SOURCE: "recraft" | "flux" = process.env.CERT_IMAGE_SOURCE?.trim() === "flux" ? "flux" : "recraft";
const RECRAFT_STYLE_ID = process.env.CERT_RECRAFT_STYLE_ID?.trim() || "e695e161-21a0-4c9c-9180-1a0e5d064dd1";
const TOPIC =
  process.env.CERT_TOPIC?.trim() ||
  "Por qué la constancia silenciosa supera al talento que se detiene cuando nadie mira";

async function resolveOwnerUser(service: ReturnType<typeof createServiceClient>) {
  const ownerId = process.env.INTERNAL_PRODUCTION_OWNER_USER_ID?.trim();
  if (ownerId) {
    const { data, error } = await service.auth.admin.getUserById(ownerId);
    if (error || !data.user) throw new Error(`INTERNAL_PRODUCTION_OWNER_USER_ID no encontrado: ${error?.message ?? "sin fila"}`);
    return data.user;
  }
  const pilotEmails = (process.env.CINEMATIC_DIRECTOR_PILOT_EMAILS ?? "")
    .split(",")
    .map((e) => e.trim().toLowerCase())
    .filter(Boolean);
  if (!pilotEmails.length) throw new Error("Falta INTERNAL_PRODUCTION_OWNER_USER_ID o CINEMATIC_DIRECTOR_PILOT_EMAILS.");
  const { data, error } = await service.auth.admin.listUsers({ perPage: 200 });
  if (error) throw new Error(`No se pudo listar usuarios: ${error.message}`);
  const match = data.users.find((u) => u.email && u.email_confirmed_at && pilotEmails.includes(u.email.toLowerCase()));
  if (!match) throw new Error("Ninguna cuenta confirmada coincide con CINEMATIC_DIRECTOR_PILOT_EMAILS.");
  return match;
}

async function auditFinishedReel(
  service: ReturnType<typeof createServiceClient>,
  requestId: string,
  outDir: string,
) {
  const { data: req, error } = await service
    .from("video_requests")
    .select("id,status,video_path,error_message,duration_seconds,reel_voice_id,reel_image_source,director_requested,provider_spend_cap_usd,render_attempts")
    .eq("id", requestId)
    .single();
  if (error || !req) throw new Error(`No se pudo leer video_requests/${requestId}: ${error?.message ?? "ausente"}`);
  if (req.status !== "completed" || !req.video_path) {
    throw new Error(`El Reel no completó: status=${req.status} error=${req.error_message ?? "none"}`);
  }

  const downloaded = await service.storage.from("videos").download(req.video_path);
  if (downloaded.error || !downloaded.data) throw new Error(`Error descargando MP4: ${downloaded.error?.message ?? "sin datos"}`);
  const mp4Bytes = Buffer.from(await downloaded.data.arrayBuffer());
  const localMp4 = path.join(outDir, "final.mp4");
  await fs.writeFile(localMp4, mp4Bytes);

  const sha256 = createHash("sha256").update(mp4Bytes).digest("hex");
  let attestationMatches: boolean | null = null;
  const att = await service.storage.from("videos").download(attestationPath(req.video_path));
  if (!att.error && att.data) {
    const attJson = JSON.parse(await att.data.text()) as { sha256?: string };
    attestationMatches = attJson.sha256 === sha256;
  }

  const { stdout: probeRaw } = await promisify(execFile)(
    ffprobeInstaller.path,
    ["-v", "error", "-show_entries", "format=duration,size,bit_rate:stream=codec_type,codec_name,width,height,avg_frame_rate,sample_rate,channels", "-of", "json", localMp4],
    { timeout: 30_000, maxBuffer: 65_536 },
  );
  const probe = JSON.parse(probeRaw) as {
    format?: { duration?: string; size?: string; bit_rate?: string };
    streams?: { codec_type?: string; codec_name?: string; width?: number; height?: number; avg_frame_rate?: string; sample_rate?: string; channels?: number }[];
  };

  const mp4Structure = inspectCompleteMp4(mp4Bytes);
  const loudness = await measureLoudness(localMp4);

  const { data: signed } = await service.storage.from("videos").createSignedUrl(req.video_path, 7 * 24 * 3600);
  const { data: ops } = await service
    .from("pi_paid_operations")
    .select("provider,method,status,reserved_usd,committed_usd,supply_reconciled,created_at")
    .eq("project_id", requestId)
    .order("created_at", { ascending: true });

  const realOps = (ops ?? []).map((o) => ({
    provider: o.provider,
    method: o.method,
    status: o.status,
    reservedUsd: Number(o.reserved_usd ?? 0),
    committedUsd: o.committed_usd === null ? null : Number(o.committed_usd),
    reconciled: Boolean(o.supply_reconciled),
  }));
  const totalCommittedUsd = Math.round(
    realOps.reduce((sum, o) => sum + (o.reconciled ? 0 : (o.committedUsd ?? o.reservedUsd)), 0) * 10_000,
  ) / 10_000;

  const { data: reqMeta } = await service
    .from("video_requests")
    .select("script_json,topic,style,language")
    .eq("id", requestId)
    .single();
  const scriptSegments = Array.isArray((reqMeta?.script_json as { segments?: unknown[] } | null)?.segments)
    ? (reqMeta!.script_json as { segments: Array<{ text?: string; visualQuery?: string; visualConcepts?: string[]; energy?: string }> }).segments
    : [];

  const { data: directorFile } = await service.storage
    .from("videos")
    .download(`${requestId}/attempt-${req.render_attempts}/director.json`);
  let directorSummary: unknown = null;
  let captionsSummary: unknown = null;
  let shotMidpoints: Array<{ sceneIndex: number; t: number; text: string }> = [];
  if (directorFile) {
    const parsed = JSON.parse(await directorFile.text()) as {
      ok?: boolean;
      storyboardSource?: string;
      storyboardProvider?: string;
      editorialQa?: unknown;
      applied?: Array<{ shotId?: string; recipeId?: string; anchorText?: string; applied?: { motion?: string; transitionIn?: string; transitionOut?: string; startSeconds?: number; endSeconds?: number } }>;
      blockers?: unknown[];
      props?: {
        durationSeconds?: number;
        captions?: Array<{ text?: string; startSeconds?: number; endSeconds?: number; emphasisWords?: string[] }>;
        scenes?: Array<{ mediaType?: string; startSeconds?: number; endSeconds?: number; direction?: { motion?: string; label?: string } }>;
      };
    };
    const caps = parsed.props?.captions ?? [];
    const applied = parsed.applied ?? [];
    shotMidpoints = applied.map((a, idx) => {
      const s = Number(a.applied?.startSeconds ?? idx * 3.5);
      const e = Number(a.applied?.endSeconds ?? (idx + 1) * 3.5);
      return { sceneIndex: idx, t: Math.max(0.2, Math.round(((s + e) / 2) * 100) / 100), text: a.anchorText ?? scriptSegments[idx]?.text ?? "" };
    });
    directorSummary = {
      ok: parsed.ok,
      storyboardSource: parsed.storyboardSource,
      storyboardProvider: parsed.storyboardProvider ?? null,
      editorialQa: parsed.editorialQa ?? null,
      shotCount: applied.length,
      blockers: parsed.blockers ?? [],
      shots: applied.map((a) => ({
        id: a.shotId,
        recipe: a.recipeId,
        motion: a.applied?.motion,
        in: a.applied?.transitionIn,
        out: a.applied?.transitionOut,
        s: a.applied?.startSeconds,
        e: a.applied?.endSeconds,
      })),
    };
    captionsSummary = {
      count: caps.length,
      lastEnd: caps.at(-1)?.endSeconds ?? null,
      videoDuration: parsed.props?.durationSeconds ?? null,
      captions: caps.map((c) => ({
        s: Math.round(Number(c.startSeconds ?? 0) * 100) / 100,
        e: Math.round(Number(c.endSeconds ?? 0) * 100) / 100,
        t: c.text,
      })),
    };
  }

  // Extract 8 real mid-scene frames from the final MP4 and stitch contact-sheet.png (4x2) for visual audit.
  const framesDir = path.join(outDir, "frames");
  await fs.mkdir(framesDir, { recursive: true });
  const frameInputs: SceneImageInput[] = [];
  const ffmpegBin = process.env.FFMPEG_BIN || "ffmpeg";
  const targets = shotMidpoints.length ? shotMidpoints : scriptSegments.map((s, i) => ({ sceneIndex: i, t: Math.min(29, (i + 0.5) * (30 / Math.max(1, scriptSegments.length))), text: s.text ?? "" }));
  for (const target of targets.slice(0, 8)) {
    const outFrame = path.join(framesDir, `scene-${target.sceneIndex}.jpg`);
    try {
      await promisify(execFile)(
        ffmpegBin,
        ["-y", "-ss", String(target.t), "-i", localMp4, "-frames:v", "1", "-q:v", "3", outFrame],
        { timeout: 20_000 },
      );
      const bytes = await fs.readFile(outFrame);
      frameInputs.push({ sceneIndex: target.sceneIndex, narrationText: target.text, mimeType: "image/jpeg", bytes });
    } catch {
      // skip frame if extraction fails
    }
  }
  let contactSheetPath: string | null = null;
  if (frameInputs.length >= 2) {
    try {
      const sheetPath = path.join(outDir, "contact-sheet.png");
      const pattern = path.join(framesDir, "scene-%d.jpg");
      await promisify(execFile)(
        ffmpegBin,
        ["-y", "-start_number", "0", "-i", pattern, "-vf", "scale=360:-1,tile=4x2", "-frames:v", "1", sheetPath],
        { timeout: 30_000 },
      );
      contactSheetPath = sheetPath;
    } catch {
      contactSheetPath = null;
    }
  }

  // Fase A: download the 8 ORIGINAL raw Recraft images (zero subtitles burned in) and audit them independently.
  const rawFramesDir = path.join(outDir, "raw-images");
  await fs.mkdir(rawFramesDir, { recursive: true });
  const rawInputs: SceneImageInput[] = [];
  const { data: reqFiles } = await service.storage.from("videos").list(requestId, { limit: 100 });
  const allNames = (reqFiles ?? []).map((f) => f.name);
  for (let i = 0; i < scriptSegments.length; i++) {
    const match = allNames.find((n) => n.startsWith(`scene-${i}-recraft.`));
    if (!match) continue;
    const dl = await service.storage.from("videos").download(`${requestId}/${match}`);
    if (dl.error || !dl.data) continue;
    const bytes = Buffer.from(await dl.data.arrayBuffer());
    const ext = match.split(".").pop()?.toLowerCase() ?? "webp";
    const mimeType = ext === "png" ? "image/png" : ext === "jpg" || ext === "jpeg" ? "image/jpeg" : "image/webp";
    await fs.writeFile(path.join(rawFramesDir, `raw-${i}.${ext}`), bytes);
    rawInputs.push({ sceneIndex: i, narrationText: scriptSegments[i]?.text ?? "", mimeType, bytes });
  }
  let rawContactSheetPath: string | null = null;
  if (rawInputs.length >= 2) {
    try {
      const sheetPath = path.join(outDir, "contact-sheet-raw.png");
      const rawPaths: string[] = [];
      for (const inp of rawInputs) {
        const ext = inp.mimeType === "image/png" ? "png" : inp.mimeType === "image/jpeg" ? "jpg" : "webp";
        rawPaths.push(path.join(rawFramesDir, `raw-${inp.sceneIndex}.${ext}`));
      }
      await promisify(execFile)(
        ffmpegBin,
        [
          "-y",
          ...rawPaths.flatMap((p) => ["-i", p]),
          "-filter_complex",
          `${rawPaths.map((_, idx) => `[${idx}:v]scale=360:640:force_original_aspect_ratio=increase,crop=360:640[v${idx}]`).join(";")};${rawPaths.map((_, idx) => `[v${idx}]`).join("")}xstack=inputs=${rawPaths.length}:layout=0_0|360_0|720_0|1080_0|0_640|360_640|720_640|1080_640[out]`,
          "-map", "[out]",
          "-frames:v", "1",
          sheetPath,
        ],
        { timeout: 30_000 },
      );
      rawContactSheetPath = sheetPath;
    } catch {
      rawContactSheetPath = null;
    }
  }
  let visionRawAudit: unknown = { visualEffective: "unverified", reason: "sin imágenes crudas o GEMINI_API_KEY ausente" };
  if (rawInputs.length > 0 && process.env.GEMINI_API_KEY?.trim()) {
    try {
      visionRawAudit = await auditImagesWithGeminiVision(rawInputs, { phase: "raw" });
      await fs.writeFile(path.join(outDir, "vision-raw.json"), JSON.stringify(visionRawAudit, null, 2));
    } catch (err) {
      visionRawAudit = { visualEffective: "unverified", error: err instanceof Error ? err.message : String(err) };
    }
  }

  let visionAudit: unknown = { visualEffective: "unverified", reason: "GEMINI_API_KEY ausente o sin fotogramas" };
  if (frameInputs.length > 0 && process.env.GEMINI_API_KEY?.trim()) {
    try {
      visionAudit = await auditImagesWithGeminiVision(frameInputs, { phase: "mp4" });
      await fs.writeFile(path.join(outDir, "vision-audit.json"), JSON.stringify(visionAudit, null, 2));
    } catch (err) {
      visionAudit = { visualEffective: "unverified", error: err instanceof Error ? err.message : String(err) };
    }
  }

  return {
    requestId,
    videoPath: req.video_path,
    bytes: mp4Bytes.byteLength,
    sha256,
    attestationMatches,
    signedDownloadUrl: signed?.signedUrl ?? null,
    mp4Structure,
    loudness,
    probe,
    directorSummary,
    captionsSummary,
    scriptSegments,
    contactSheetCreated: Boolean(contactSheetPath),
    rawContactSheetCreated: Boolean(rawContactSheetPath),
    rawImageCount: rawInputs.length,
    extractedFrameCount: frameInputs.length,
    visionRawAudit,
    visionAudit,
    voiceId: req.reel_voice_id,
    imageSource: req.reel_image_source,
    spendCapUsd: Number(req.provider_spend_cap_usd),
    targetCostUsd: TARGET_COST_USD,
    withinCap: totalCommittedUsd <= Number(req.provider_spend_cap_usd),
    withinTarget: totalCommittedUsd <= TARGET_COST_USD,
    storyboardSimulated: (directorSummary as { storyboardSource?: string } | null)?.storyboardSource === "simulated",
    totalCommittedUsd,
    operations: realOps,
    economics: evaluateReelEconomics({ observedElevenLabsUsdPer1kChars: 0.2028 }),
    tierBreakdown: {
      standard1Tts: estimateReelTierCostBreakdown({ tier: "standard", ttsPasses: 1 }),
      premium1Tts: estimateReelTierCostBreakdown({ tier: "premium", ttsPasses: 1 }),
      premium2Tts: estimateReelTierCostBreakdown({ tier: "premium", ttsPasses: 2 }),
    },
  };
}

function safeAnnot(kind: "notice" | "error", title: string, message: string) {
  const clean = message.replace(/[\r\n]+/g, " ").replace(/https?:\/\/\S+/g, "[url-redacted]").slice(0, 800);
  console.log(`::${kind} title=${title}::${clean}`);
}

async function main() {
  const outDir = process.env.CERT_OUT_DIR || "reel-cert-artifacts";
  await fs.mkdir(outDir, { recursive: true });
  const execute = process.env.CERT_EXECUTE === "true";
  const existingRequestId = process.env.CERT_REQUEST_ID?.trim() || "";
  const capUsd = Math.min(DEFAULT_CAP_USD, Number(process.env.CERT_MAX_USD || DEFAULT_CAP_USD));
  if (!Number.isFinite(capUsd) || capUsd <= 0 || capUsd > DEFAULT_CAP_USD) {
    throw new Error(`CERT_MAX_USD inválido: ${capUsd} (máximo autorizado USD ${DEFAULT_CAP_USD})`);
  }

  const service = createServiceClient();
  let resolvedRequestId = existingRequestId;
  if (existingRequestId === "latest") {
    const { data: latestRow } = await service
      .from("video_requests")
      .select("id")
      .eq("reel_voice_id", BRIAN_VOICE_ID)
      .order("created_at", { ascending: false })
      .limit(1)
      .maybeSingle();
    if (latestRow) resolvedRequestId = String(latestRow.id);
  } else if (existingRequestId && existingRequestId.length < 36) {
    const { data: recentRows } = await service
      .from("video_requests")
      .select("id")
      .order("created_at", { ascending: false })
      .limit(20);
    const hit = (recentRows ?? []).find((r) => String(r.id).startsWith(existingRequestId));
    if (hit) resolvedRequestId = String(hit.id);
  }
  if (resolvedRequestId) {
    const { data: reqCheck } = await service
      .from("video_requests")
      .select("id,user_id,status,render_attempts,progress_stage,error_message,video_path,duration_seconds,reel_voice_id,reel_image_source,reel_recraft_style_id,provider_spend_cap_usd,script_json")
      .eq("id", resolvedRequestId)
      .maybeSingle();
    if (!reqCheck || reqCheck.status !== "completed" || !reqCheck.video_path) {
      if (execute && reqCheck && reqCheck.status !== "completed") {
        const owner = await resolveOwnerUser(service);
        if (String(reqCheck.user_id) !== owner.id) throw new Error("RESUME_OWNERSHIP_CONFLICT");
        if (reqCheck.reel_image_source === "recraft" && !recraftAllowedFor(owner)) throw new Error("RECRAFT_NOT_ALLOWED");
        if (!directorRenderAllowed(owner, { mode: "visual", recorded_audio_path: null })) throw new Error("DIRECTOR_NOT_ALLOWED");
        let attempt = Math.max(1, Number(reqCheck.render_attempts ?? 1));
        if (reqCheck.status === "failed") {
          attempt = Number(reqCheck.render_attempts ?? 1) + 1;
          const { data: claimed, error: claimErr } = await service
            .from("video_requests")
            .update({ status: "processing", render_attempts: attempt, progress_stage: "queued", error_message: null })
            .eq("id", reqCheck.id)
            .eq("status", "failed")
            .select("id")
            .maybeSingle();
          if (claimErr || !claimed) throw new Error(`RESUME_CLAIM_FAILED: ${claimErr?.message ?? "row_changed"}`);
        }
        console.log("[reel-cert:resume]", JSON.stringify({ id: reqCheck.id, attempt, imageSource: reqCheck.reel_image_source, styleId: reqCheck.reel_recraft_style_id, capUsd: reqCheck.provider_spend_cap_usd }));
        const supplyLines: string[] = [];
        const origConsoleError = console.error;
        console.error = (...args: unknown[]) => {
          const line = args.map((a) => String(a)).join(" ");
          if (line.includes("[atomivid:supply]")) supplyLines.push(line);
          origConsoleError(...args);
        };
        const startedAt = Date.now();
        try {
          await runRenderJob(reqCheck.id, attempt);
        } finally {
          console.error = origConsoleError;
        }
        if (supplyLines.length) safeAnnot("error", "reel-supply-wait", supplyLines.join(" | "));
        const elapsedSec = Math.round((Date.now() - startedAt) / 100) / 10;
        const audit = {
          ...(await auditFinishedReel(service, reqCheck.id, outDir)),
          resumedExisting: true,
          elapsedSeconds: elapsedSec,
        };
        await fs.writeFile(path.join(outDir, "audit.json"), JSON.stringify(audit, null, 2));
        const vStream = audit.probe.streams?.find((s) => s.codec_type === "video");
        const dirSum = audit.directorSummary as { storyboardSource?: string; storyboardProvider?: string } | null;
        safeAnnot("notice", "reel-cert-complete", JSON.stringify({
          id: reqCheck.id.slice(0, 8),
          fullId: reqCheck.id,
          resumed: true,
          elapsedSec,
          bytes: audit.bytes,
          att: audit.attestationMatches,
          res: `${vStream?.width}x${vStream?.height}`,
          fps: vStream?.avg_frame_rate,
          dur: audit.probe.format?.duration,
          fastStart: audit.mp4Structure.fastStart,
          lufs: audit.loudness.integratedLufs,
          tp: audit.loudness.truePeakDbtp,
          usd: audit.totalCommittedUsd,
          withinCap: audit.withinCap,
          withinTarget: audit.withinTarget,
          sbSrc: dirSum?.storyboardSource ?? null,
          sbProv: dirSum?.storyboardProvider ?? null,
          rawSheet: audit.rawContactSheetCreated,
          mp4Sheet: audit.contactSheetCreated,
          rawImgs: audit.rawImageCount,
          frames: audit.extractedFrameCount,
        }));
        const opsBy = audit.operations.reduce<Record<string, { n: number; usd: number }>>((acc, o) => {
          const k = `${o.provider}:${o.method}`;
          const cur = acc[k] ?? { n: 0, usd: 0 };
          cur.n += 1;
          cur.usd = Math.round((cur.usd + (o.reconciled ? 0 : (o.committedUsd ?? o.reservedUsd))) * 10_000) / 10_000;
          acc[k] = cur;
          return acc;
        }, {});
        safeAnnot("notice", "reel-ops-summary", JSON.stringify({ opsBy, totalUsd: audit.totalCommittedUsd, capUsd: audit.spendCapUsd }));
        const vRaw = audit.visionRawAudit as { visualEffective?: string; overallScore?: number; visualDiversityScore?: number; approved?: boolean; summary?: string; scenes?: Array<{ sceneIndex: number; correspondenceScore: number; cinematicScore: number; anatomyPhysicsOk: boolean; verticalCompositionOk: boolean; unwantedTextOrArtifacts: boolean; skyHorizonRepetitionRisk: boolean }> } | null;
        if (vRaw) {
          safeAnnot("notice", "reel-vision-raw-summary", JSON.stringify({ eff: vRaw.visualEffective, overall: vRaw.overallScore, div: vRaw.visualDiversityScore, ok: vRaw.approved, summary: vRaw.summary }));
          if (vRaw.scenes?.length) {
            safeAnnot("notice", "reel-vision-raw-scenes", JSON.stringify(vRaw.scenes.map((s) => ({ i: s.sceneIndex, c: s.correspondenceScore, q: s.cinematicScore, an: s.anatomyPhysicsOk, v: s.verticalCompositionOk, tx: s.unwantedTextOrArtifacts, sky: s.skyHorizonRepetitionRisk }))));
          }
        }
        const vMp4 = audit.visionAudit as { visualEffective?: string; overallScore?: number; visualDiversityScore?: number; approved?: boolean; summary?: string } | null;
        if (vMp4) {
          safeAnnot("notice", "reel-vision-mp4-summary", JSON.stringify({ eff: vMp4.visualEffective, overall: vMp4.overallScore, div: vMp4.visualDiversityScore, ok: vMp4.approved, summary: vMp4.summary }));
        }
        console.log(JSON.stringify({ mode: "resume-complete", ...audit, signedDownloadUrl: "[written-to-artifact-only]" }, null, 2));
        return;
      }
      const policies: unknown[] = [];
      const snapshots: unknown[] = [];
      const states: unknown[] = [];
      for (const provider of ["__global__", "elevenlabs", "recraft"]) {
        const { data: pol } = await service
          .from("pi_supply_policies")
          .select("provider,enabled,unit,unit_cost_usd,daily_cap_usd,monthly_cap_usd,max_concurrent,baseline,updated_at")
          .eq("provider", provider)
          .maybeSingle();
        if (pol) policies.push(pol);
        if (provider !== "__global__") {
          const { data: snap } = await service
            .from("pi_capacity_snapshots")
            .select("provider,unit,available,reserved,pending,health,reliability,status,checked_at")
            .eq("provider", provider)
            .order("checked_at", { ascending: false })
            .limit(3);
          snapshots.push({ provider, rows: snap ?? [] });
          const { data: st, error: stErr } = await service.rpc("pi_supply_state", { p_provider: provider });
          states.push({ provider, state: st ?? null, error: stErr?.message ?? null });
        }
      }
      const { data: openRes } = await service
        .from("pi_supply_job_reservations")
        .select("project_id,provider,render_attempt,status,reserved_units,reserved_usd,created_at")
        .eq("status", "OPEN")
        .order("created_at", { ascending: false })
        .limit(15);
      const { data: reqOps } = await service
        .from("pi_paid_operations")
        .select("provider,method,status,reserved_usd,committed_usd,supply_reconciled,created_at")
        .eq("project_id", resolvedRequestId)
        .order("created_at", { ascending: true })
        .limit(100);
      const reqOpsRows = (reqOps ?? []).map((o) => ({
        provider: o.provider,
        method: o.method,
        status: o.status,
        reservedUsd: Number(o.reserved_usd ?? 0),
        committedUsd: o.committed_usd === null ? null : Number(o.committed_usd),
        reconciled: Boolean(o.supply_reconciled),
      }));
      const reqOpsCommittedUsd = Math.round(
        reqOpsRows.reduce((sum, o) => sum + (o.reconciled ? 0 : (o.committedUsd ?? o.reservedUsd)), 0) * 10_000,
      ) / 10_000;
      const reqOpsReservedUsd = Math.round(
        reqOpsRows.reduce((sum, o) => sum + o.reservedUsd, 0) * 10_000,
      ) / 10_000;
      let directorDiag: unknown = null;
      if (reqCheck) {
        const attempt = Math.max(1, Number(reqCheck.render_attempts ?? 1));
        const dPath = `${resolvedRequestId}/attempt-${attempt}/director.json`;
        const { data: dFile } = await service.storage.from("videos").download(dPath);
        if (dFile) {
          const parsed = JSON.parse(await dFile.text()) as {
            ok?: boolean;
            durationSeconds?: number;
            blockers?: Array<{ code?: string; shotId?: string; detail?: string }>;
            input?: {
              segments?: Array<{ id?: string; start?: number; end?: number }>;
              inventory?: Array<{ id?: string; kind?: string; motion?: string; license?: string; content?: { window?: { segmentId?: string; from?: number; to?: number } } }>;
            };
            plan?: {
              shots?: Array<{ id?: string; segmentId?: string; start?: number; end?: number; asset?: { status?: string; assetId?: string } }>;
            };
          };
          directorDiag = {
            path: dPath,
            ok: parsed.ok,
            durationSeconds: parsed.durationSeconds,
            blockers: (parsed.blockers ?? []).slice(0, 12),
            segments: (parsed.input?.segments ?? []).map((s) => ({
              id: s.id,
              s: Math.round(Number(s.start ?? 0) * 100) / 100,
              e: Math.round(Number(s.end ?? 0) * 100) / 100,
              d: Math.round((Number(s.end ?? 0) - Number(s.start ?? 0)) * 100) / 100,
            })),
            shots: (parsed.plan?.shots ?? []).map((sh) => ({
              id: sh.id,
              seg: sh.segmentId,
              d: Math.round((Number(sh.end ?? 0) - Number(sh.start ?? 0)) * 100) / 100,
              st: sh.asset?.status,
              a: sh.asset?.assetId,
            })),
            invCount: parsed.input?.inventory?.length ?? 0,
            invTail: (parsed.input?.inventory ?? []).slice(-4).map((a) => ({
              id: a.id,
              k: a.kind,
              l: a.license,
              w: a.content?.window,
            })),
          };
        }
      }
      let elevenLive: unknown = null;
      const elKey = process.env.ELEVENLABS_API_KEY?.trim();
      if (elKey) {
        try {
          const r = await fetch("https://api.elevenlabs.io/v1/user/subscription", {
            headers: { "xi-api-key": elKey },
            signal: AbortSignal.timeout(10_000),
          });
          if (r.ok) {
            const sub = (await r.json()) as { tier?: string; status?: string; character_count?: number; character_limit?: number; next_character_count_reset_unix?: number };
            elevenLive = {
              http: r.status,
              tier: sub.tier,
              status: sub.status,
              character_count: sub.character_count,
              character_limit: sub.character_limit,
              remaining_chars:
                typeof sub.character_limit === "number" && typeof sub.character_count === "number"
                  ? sub.character_limit - sub.character_count
                  : null,
              reset_iso: sub.next_character_count_reset_unix ? new Date(sub.next_character_count_reset_unix * 1000).toISOString() : null,
            };
          } else {
            elevenLive = { http: r.status };
          }
        } catch (err) {
          elevenLive = { error: err instanceof Error ? err.message : "fetch_failed" };
        }
      }
      const scriptSegments = Array.isArray((reqCheck?.script_json as { segments?: unknown[] } | null)?.segments)
        ? (reqCheck!.script_json as { segments: Array<{ text?: string }> }).segments
        : [];
      const scriptChars = scriptSegments.reduce((s, seg) => s + String(seg.text ?? "").length, 0);
      const report = {
        mode: "supply-diag-readonly",
        request: reqCheck
          ? {
              id: reqCheck.id,
              status: reqCheck.status,
              stage: reqCheck.progress_stage,
              error: reqCheck.error_message,
              voiceId: reqCheck.reel_voice_id,
              imageSource: reqCheck.reel_image_source,
              styleId: reqCheck.reel_recraft_style_id,
              capUsd: reqCheck.provider_spend_cap_usd,
              scriptSegments: scriptSegments.length,
              scriptChars,
            }
          : null,
        elevenLive,
        policies,
        states,
        snapshots,
        openReservations: (openRes ?? []).map((x) => ({
          ...x,
          project_id: String(x.project_id).slice(0, 8),
        })),
        reqOpsCommittedUsd,
        reqOpsReservedUsd,
        requestLedgerOps: reqOpsRows,
        directorDiag,
      };
      await fs.writeFile(path.join(outDir, "supply-diag.json"), JSON.stringify(report, null, 2));
      console.log("[reel-supply-diag]", JSON.stringify(report, null, 2));
      safeAnnot("notice", "reel-supply-diag-core", JSON.stringify({
        req: report.request,
        elevenLive,
        states,
        policies: (policies as Array<{ provider: string; enabled: boolean; daily_cap_usd: number; monthly_cap_usd: number; baseline: number }>).map((p) => ({
          p: p.provider, en: p.enabled, d: p.daily_cap_usd, m: p.monthly_cap_usd, b: p.baseline,
        })),
      }));
      safeAnnot("notice", "reel-supply-diag-snaps", JSON.stringify({
        reqOpsCommittedUsd,
        reqOpsReservedUsd,
        reqOpsCount: reqOpsRows.length,
        reqOpsByProvider: reqOpsRows.reduce<Record<string, { n: number; usd: number; st: string[] }>>((acc, o) => {
          const k = `${o.provider}:${o.method}`;
          const cur = acc[k] ?? { n: 0, usd: 0, st: [] };
          cur.n += 1;
          cur.usd = Math.round((cur.usd + (o.reconciled ? 0 : (o.committedUsd ?? o.reservedUsd))) * 10_000) / 10_000;
          if (!cur.st.includes(o.status)) cur.st.push(o.status);
          acc[k] = cur;
          return acc;
        }, {}),
        openCount: (openRes ?? []).length,
        openElevenChars: (openRes ?? []).filter((r) => r.provider === "elevenlabs").reduce((sum, r) => sum + Number(r.reserved_units ?? 0), 0),
        openRecraftUsd: (openRes ?? []).filter((r) => r.provider === "recraft").reduce((sum, r) => sum + Number(r.reserved_usd ?? 0), 0),
      }));
      if (directorDiag) {
        const dd = directorDiag as { path?: string; ok?: boolean; durationSeconds?: number; blockers?: unknown[]; segments?: unknown[]; shots?: unknown[]; invCount?: number; invTail?: unknown[] };
        safeAnnot("notice", "reel-director-blockers", JSON.stringify({
          path: dd.path,
          ok: dd.ok,
          dur: dd.durationSeconds,
          invCount: dd.invCount,
          blockers: dd.blockers,
        }));
        safeAnnot("notice", "reel-director-layout", JSON.stringify({
          segs: dd.segments,
          shots: dd.shots,
          invTail: dd.invTail,
        }));
      }
      return;
    }
    const audit = await auditFinishedReel(service, resolvedRequestId, outDir);
    await fs.writeFile(path.join(outDir, "audit.json"), JSON.stringify(audit, null, 2));
    safeAnnot("notice", "reel-cert-audit", JSON.stringify({
      id: audit.requestId.slice(0, 8), bytes: audit.bytes, att: audit.attestationMatches,
      fastStart: audit.mp4Structure.fastStart, lufs: audit.loudness.integratedLufs, tp: audit.loudness.truePeakDbtp,
      usd: audit.totalCommittedUsd, withinCap: audit.withinCap, withinTarget: audit.withinTarget,
      hasUrl: Boolean(audit.signedDownloadUrl),
      storyboardSource: (audit.directorSummary as { storyboardSource?: string } | null)?.storyboardSource ?? null,
    }));
    safeAnnot("notice", "reel-script-text", JSON.stringify(audit.scriptSegments.map((s, i) => ({ i, t: s.text }))));
    safeAnnot("notice", "reel-script-visuals", JSON.stringify(audit.scriptSegments.map((s, i) => ({ i, q: s.visualQuery }))));
    safeAnnot("notice", "reel-ops-detail", JSON.stringify(audit.operations.map((o) => ({ p: o.provider, m: o.method, st: o.status, r: o.reservedUsd, c: o.committedUsd }))));
    const vis = audit.visionAudit as { visualEffective?: string; model?: string; overallScore?: number; visualDiversityScore?: number; approved?: boolean; summary?: string; scenes?: Array<{ sceneIndex: number; correspondenceScore: number; cinematicScore: number; anatomyPhysicsOk: boolean; verticalCompositionOk: boolean; unwantedTextOrArtifacts: boolean; skyHorizonRepetitionRisk: boolean; observedSubject: string }> } | null;
    if (vis) {
      safeAnnot("notice", "reel-vision-summary", JSON.stringify({ eff: vis.visualEffective, model: vis.model, overall: vis.overallScore, div: vis.visualDiversityScore, ok: vis.approved, summary: vis.summary }));
      if (vis.scenes?.length) {
        safeAnnot("notice", "reel-vision-scenes", JSON.stringify(vis.scenes.map((s) => ({ i: s.sceneIndex, c: s.correspondenceScore, q: s.cinematicScore, an: s.anatomyPhysicsOk, v: s.verticalCompositionOk, tx: s.unwantedTextOrArtifacts, sky: s.skyHorizonRepetitionRisk, sub: s.observedSubject.slice(0, 42) }))));
      }
    }
    const capSum = audit.captionsSummary as { count?: number; lastEnd?: number; videoDuration?: number; captions?: Array<{ s: number; e: number; t?: string }> } | null;
    if (capSum) {
      const hit = (capSum.captions ?? []).filter((c) => /bols|colaps/i.test(c.t ?? ""));
      safeAnnot("notice", "reel-captions-tail", JSON.stringify({ count: capSum.count, lastEnd: capSum.lastEnd, dur: capSum.videoDuration, hit, tail: (capSum.captions ?? []).slice(-3) }));
    }
    console.log(JSON.stringify({ mode: "audit-existing", ...audit, signedDownloadUrl: "[written-to-artifact-only]" }, null, 2));
    return;
  }

  const owner = await resolveOwnerUser(service);
  const scriptProviderMode = process.env.SCRIPT_PROVIDER?.trim();
  const useGemini =
    scriptProviderMode === "gemini" ||
    (scriptProviderMode !== "anthropic" && Boolean(process.env.GEMINI_API_KEY?.trim()));
  const preflight = {
    ownerFound: true,
    ownerEmailConfirmed: Boolean(owner.email_confirmed_at),
    imageSource: IMAGE_SOURCE,
    recraftStyleId: IMAGE_SOURCE === "recraft" ? RECRAFT_STYLE_ID : null,
    recraftAllowed: recraftAllowedFor(owner),
    fluxAllowed: fluxAllowedFor(owner),
    directorAllowed: directorRenderAllowed(owner, { mode: "visual", recorded_audio_path: null }),
    scriptProvider: useGemini ? "gemini" : "anthropic",
    hasGemini: Boolean(process.env.GEMINI_API_KEY?.trim()),
    hasAnthropic: Boolean(process.env.ANTHROPIC_API_KEY?.trim()),
    hasElevenLabs: Boolean(process.env.ELEVENLABS_API_KEY),
    hasFal: Boolean(process.env.FAL_KEY),
    hasPexels: Boolean(process.env.PEXELS_API_KEY),
    capUsd,
    targetCostUsd: TARGET_COST_USD,
    voiceId: BRIAN_VOICE_ID,
    topic: TOPIC,
    style: STYLE,
    execute,
  };
  console.log("[reel-cert:preflight]", JSON.stringify(preflight, null, 2));
  if (!preflight.directorAllowed) throw new Error("DIRECTOR_NOT_ALLOWED");
  if (IMAGE_SOURCE === "recraft" && !preflight.recraftAllowed) throw new Error("RECRAFT_NOT_ALLOWED");
  if (IMAGE_SOURCE === "flux" && !preflight.fluxAllowed) throw new Error("FLUX_NOT_ALLOWED");

  // Idempotency / anti-duplicate guard: inspect recent matching cert row BEFORE calling any paid provider.
  const sinceIso = new Date(Date.now() - 24 * 3600 * 1000).toISOString();
  const { data: recentRows, error: recentErr } = await service
    .from("video_requests")
    .select("id,status,progress_stage,error_message,video_path,created_at")
    .eq("user_id", owner.id)
    .eq("topic", TOPIC)
    .eq("reel_voice_id", BRIAN_VOICE_ID)
    .eq("reel_image_source", IMAGE_SOURCE)
    .gte("created_at", sinceIso)
    .order("created_at", { ascending: false })
    .limit(1);
  if (recentErr) throw new Error(`RECENT_LOOKUP_FAILED:${recentErr.code ?? recentErr.message}`);
  const existing = recentRows?.[0];
  if (existing) {
    if (existing.status === "completed" && existing.video_path && process.env.CERT_FORCE_NEW !== "true") {
      const audit = await auditFinishedReel(service, existing.id, outDir);
      await fs.writeFile(path.join(outDir, "audit.json"), JSON.stringify(audit, null, 2));
      safeAnnot("notice", "reel-cert-reused", JSON.stringify({
        id: audit.requestId.slice(0, 8), bytes: audit.bytes, att: audit.attestationMatches,
        fastStart: audit.mp4Structure.fastStart, lufs: audit.loudness.integratedLufs, tp: audit.loudness.truePeakDbtp,
        usd: audit.totalCommittedUsd, withinCap: audit.withinCap, withinTarget: audit.withinTarget,
        hasUrl: Boolean(audit.signedDownloadUrl),
      }));
      return;
    }
    if (execute && process.env.CERT_FORCE_NEW !== "true") {
      await fs.writeFile(path.join(outDir, "audit.json"), JSON.stringify({ existing }, null, 2));
      throw new Error(`EXISTING_ROW:${existing.id.slice(0, 8)} status=${existing.status} stage=${existing.progress_stage ?? "none"} err=${(existing.error_message ?? "none").slice(0, 240)}`);
    }
  }

  const probeAuth = async (name: string, fn: () => Promise<number>) => {
    try { return { name, status: await fn() }; } catch { return { name, status: -1 }; }
  };
  const authProbes = await Promise.all([
    probeAuth("gemini", async () => {
      const k = process.env.GEMINI_API_KEY?.trim();
      if (!k) return 0;
      const r = await fetch("https://generativelanguage.googleapis.com/v1beta/models", { headers: { "x-goog-api-key": k }, signal: AbortSignal.timeout(10_000) });
      return r.status;
    }),
    probeAuth("anthropic", async () => {
      const k = process.env.ANTHROPIC_API_KEY?.trim();
      if (!k) return 0;
      const r = await fetch("https://api.anthropic.com/v1/models", { headers: { "x-api-key": k, "anthropic-version": "2023-06-01" }, signal: AbortSignal.timeout(10_000) });
      return r.status;
    }),
    probeAuth("elevenlabs", async () => {
      const k = process.env.ELEVENLABS_API_KEY?.trim();
      if (!k) return 0;
      const r = await fetch("https://api.elevenlabs.io/v1/user", { headers: { "xi-api-key": k }, signal: AbortSignal.timeout(10_000) });
      return r.status;
    }),
    probeAuth("pexels", async () => {
      const k = process.env.PEXELS_API_KEY?.trim();
      if (!k) return 0;
      const r = await fetch("https://api.pexels.com/v1/curated?per_page=1", { headers: { Authorization: k }, signal: AbortSignal.timeout(10_000) });
      return r.status;
    }),
    probeAuth("fal_admin", async () => {
      const k = process.env.FAL_ADMIN_KEY?.trim();
      if (!k) return 0;
      const r = await fetch("https://api.fal.ai/v1/account/billing?expand=credits", { headers: { Authorization: `Key ${k}` }, signal: AbortSignal.timeout(10_000) });
      return r.status;
    }),
  ]);
  const authSummary = Object.fromEntries(authProbes.map((p) => [p.name, p.status]));

  if (!execute) {
    await fs.writeFile(path.join(outDir, "audit.json"), JSON.stringify({ preflight, authSummary, existingId: existing?.id?.slice(0, 8) ?? null }, null, 2));
    safeAnnot("notice", "reel-cert-preflight", JSON.stringify({ ok: true, scriptProvider: preflight.scriptProvider, auth: authSummary, existingId: existing?.id?.slice(0, 8) ?? null }));
    console.log("[reel-cert] Preflight PASS (execute=false, USD 0 gastados).", authSummary);
    return;
  }

  // Fail fast with exact auth statuses before attempting paid generation.
  if (useGemini) {
    if (authSummary.gemini !== 200) throw new Error(`GEMINI_AUTH_HTTP_${authSummary.gemini}`);
  } else {
    if (authSummary.anthropic !== 200) throw new Error(`ANTHROPIC_AUTH_HTTP_${authSummary.anthropic}`);
  }
  if (authSummary.elevenlabs !== 200) throw new Error(`ELEVENLABS_AUTH_HTTP_${authSummary.elevenlabs}`);

  // 1. Guion Premium 2.0 (con corrección literal autorizada por Hans) + doble QA editorial (determinista + contextual Gemini)
  //    + validación real de Gemini Visual Director ANTES de gastar en voz o imágenes.
  const targetWords = targetWordsFor(DURATION_SECONDS);
  const usePremiumV2Script = process.env.CERT_PREMIUM_V2 === "true";
  const scriptResult = usePremiumV2Script
    ? { script: PREMIUM_V2_SCRIPT, providerName: "gemini" }
    : await generateScriptForRequest({
        topic: TOPIC,
        style: STYLE,
        durationSeconds: DURATION_SECONDS,
        language: LANGUAGE,
      });
  const { script, providerName } = scriptResult;
  const quality = checkScriptQuality(script, { topic: TOPIC, targetWords, providerName });
  if (!quality.ok) throw new Error(`SCRIPT_QUALITY:${quality.issue}:${quality.detail}`);
  const editorialDet = checkScriptEditorialQuality(script, { language: LANGUAGE });
  if (!editorialDet.ok) {
    throw new Error(`EDITORIAL_DETERMINISTIC:${editorialDet.errors.map((e) => e.detail).join(" | ")}`);
  }
  const editorialCtx = await reviewScriptContextually(script, LANGUAGE);
  console.log("[reel-cert:editorial-review]", JSON.stringify(editorialCtx));
  if (!editorialCtx.approved) {
    throw new Error(`EDITORIAL_CONTEXTUAL_BLOCK:${editorialCtx.issues.map((i) => `${i.sceneIndex}:${i.original}->${i.correction}`).join(" | ")}`);
  }
  const precheckSb = await buildStoryboard(script, LANGUAGE);
  console.log("[reel-cert:storyboard-precheck]", JSON.stringify({ source: precheckSb.source, scenes: precheckSb.storyboard.scenes.length }));
  if (precheckSb.source !== "gemini") {
    throw new Error(`PREMIUM_STORYBOARD_SIMULATED:source=${precheckSb.source}`);
  }
  const retention = auditReelScriptRetention(script);
  const dirPreflight = directorReelPreflight(script);
  if (dirPreflight.blockers.length > 0) {
    throw new Error(`DIRECTOR_PREFLIGHT:${dirPreflight.blockers.map((b) => b.policyClass).join(",")}`);
  }
  const perSceneDur = DURATION_SECONDS / Math.max(1, script.segments.length);
  const storyboardAudit = auditReelStoryboard(
    script.segments.map((seg, i) => ({
      id: `scene-${i}`,
      durationSec: perSceneDur,
      assetKey: seg.visualQuery.trim().toLowerCase(),
      visualConcept: (seg.visualConcepts?.[0] ?? seg.visualQuery).trim().toLowerCase(),
      narration: seg.text,
      hasSafeZoneFraming: true,
    })),
  );
  console.log("[reel-cert:storyboard-audit]", JSON.stringify(storyboardAudit));
  if (!storyboardAudit.ok) {
    throw new Error(`STORYBOARD_PREFLIGHT:${storyboardAudit.blockers.join(" | ")}`);
  }

  const requestId = randomUUID();
  console.log("[reel-cert:script]", JSON.stringify({ requestId, providerName, segments: script.segments.length, retention }, null, 2));

  const createNewStyle = process.env.CERT_CREATE_NEW_STYLE === "true";
  const recraftMode = process.env.CERT_RECRAFT_MODE?.trim() === "standard" ? "standard" : "style";
  let recraftFields: Record<string, unknown> = {};
  if (IMAGE_SOURCE === "recraft") {
    if (recraftMode === "standard") {
      recraftFields = {
        reel_recraft_style: {
          mode: "standard" as const,
          styleId: null,
          referencePaths: [],
          match: null,
          styleNote:
            "Photorealistic 35mm documentary cinema aesthetic, natural film grain, distinct real-world location and lighting palette per scene, zero text, zero watermarks, anatomically accurate humans.",
          onMissingStyleId: "stop" as const,
        },
        reel_recraft_style_id: null,
      };
    } else if (createNewStyle) {
      const refDir = path.join(process.cwd(), "scripts", "assets", "recraft-style-v3");
      const refFiles = ["ref-1-daylight.jpg", "ref-2-interior.jpg", "ref-3-exterior.jpg"];
      const referencePaths: string[] = [];
      for (const f of refFiles) {
        const bytes = await fs.readFile(path.join(refDir, f));
        const dest = `${requestId}/style-refs/${f}`;
        const { error: upErr } = await service.storage
          .from("videos")
          .upload(dest, bytes, { contentType: "image/jpeg", upsert: true });
        if (upErr) throw new Error(`STYLE_REF_UPLOAD_FAILED:${f}:${upErr.message}`);
        referencePaths.push(dest);
      }
      recraftFields = {
        reel_recraft_style: {
          styleId: null,
          referencePaths,
          match: "flexible" as const,
          styleNote:
            "Photorealistic 35mm documentary cinema aesthetic, Kodak Portra grain, varied natural lighting per scene, zero text, zero dark starry sky, zero domed ceiling, avoid dense crowds of frontal faces.",
          onMissingStyleId: "stop" as const,
        },
        reel_recraft_style_id: null,
      };
    } else {
      recraftFields = {
        reel_recraft_style: {
          styleId: RECRAFT_STYLE_ID,
          referencePaths: [],
          match: "flexible" as const,
          styleNote:
            "Photorealistic cinematic vertical 9:16 documentary aesthetic, natural film grain, deep contrast, clean central focal band for subtitles, distinct environment per scene, no radio telescope or starry sky clichés unless narrated.",
          onMissingStyleId: "stop" as const,
        },
        reel_recraft_style_id: RECRAFT_STYLE_ID,
      };
    }
  }

  // 2. Insertar solicitud nueva e independiente (sin tocar 62ea6031 ni bajar REEL_MAX_PROVIDER_SPEND_USD global).
  const { error: insertErr } = await service.from("video_requests").insert({
    id: requestId,
    user_id: owner.id,
    topic: TOPIC,
    style: STYLE,
    duration_seconds: DURATION_SECONDS,
    language: LANGUAGE,
    mode: "visual",
    status: "processing",
    progress_stage: "queued",
    render_attempts: 1,
    render_started_at: new Date().toISOString(),
    provider_spend_cap_usd: capUsd,
    reel_voice_id: BRIAN_VOICE_ID,
    reel_image_source: IMAGE_SOURCE,
    ...recraftFields,
    director_requested: true,
    script_json: script,
  });
  if (insertErr) throw new Error(`INSERT_FAILED:${insertErr.code ?? "err"}:${insertErr.message}`);

  // 3. Ejecutar el worker real de producción (voz Brian + Recraft V4 + Gemini Visual Director + Remotion + mastering + QC HD).
  const startedAt = Date.now();
  await runRenderJob(requestId, 1);
  const elapsedSec = Math.round((Date.now() - startedAt) / 100) / 10;

  // 4. Auditar MP4 descargado + fotogramas reales (contact sheet + Gemini Vision) + costos reales del ledger.
  const audit = {
    ...(await auditFinishedReel(service, requestId, outDir)),
    elapsedSec,
    editorialReview: editorialCtx,
    storyboardPrecheckSource: precheckSb.source,
    scriptRetention: retention,
    scriptTitle: script.title,
    segmentCount: script.segments.length,
  };
  await fs.writeFile(path.join(outDir, "audit.json"), JSON.stringify(audit, null, 2));
  const vStream = audit.probe.streams?.find((s) => s.codec_type === "video");
  const dirSum = audit.directorSummary as { storyboardSource?: string; storyboardProvider?: string } | null;
  safeAnnot("notice", "reel-cert-complete", JSON.stringify({
    id: requestId.slice(0, 8),
    fullId: requestId,
    elapsedSec,
    bytes: audit.bytes,
    att: audit.attestationMatches,
    res: `${vStream?.width}x${vStream?.height}`,
    fps: vStream?.avg_frame_rate,
    dur: audit.probe.format?.duration,
    fastStart: audit.mp4Structure.fastStart,
    lufs: audit.loudness.integratedLufs,
    tp: audit.loudness.truePeakDbtp,
    usd: audit.totalCommittedUsd,
    withinCap: audit.withinCap,
    withinTarget: audit.withinTarget,
    sbSrc: dirSum?.storyboardSource ?? null,
    sbProv: dirSum?.storyboardProvider ?? null,
    sheet: audit.contactSheetCreated,
    frames: audit.extractedFrameCount,
  }));
  const opsBy = audit.operations.reduce<Record<string, { n: number; usd: number }>>((acc, o) => {
    const k = `${o.provider}:${o.method}`;
    const cur = acc[k] ?? { n: 0, usd: 0 };
    cur.n += 1;
    cur.usd = Math.round((cur.usd + (o.reconciled ? 0 : (o.committedUsd ?? o.reservedUsd))) * 10_000) / 10_000;
    acc[k] = cur;
    return acc;
  }, {});
  safeAnnot("notice", "reel-ops-summary", JSON.stringify({ opsBy, totalUsd: audit.totalCommittedUsd, capUsd }));
  const vRaw = audit.visionRawAudit as { visualEffective?: string; model?: string; overallScore?: number; visualDiversityScore?: number; approved?: boolean; summary?: string; scenes?: Array<{ sceneIndex: number; correspondenceScore: number; cinematicScore: number; anatomyPhysicsOk: boolean; verticalCompositionOk: boolean; unwantedTextOrArtifacts: boolean; skyHorizonRepetitionRisk: boolean }> } | null;
  if (vRaw) {
    safeAnnot("notice", "reel-vision-raw-summary", JSON.stringify({ eff: vRaw.visualEffective, overall: vRaw.overallScore, div: vRaw.visualDiversityScore, ok: vRaw.approved, summary: vRaw.summary }));
    if (vRaw.scenes?.length) {
      safeAnnot("notice", "reel-vision-raw-scenes", JSON.stringify(vRaw.scenes.map((s) => ({ i: s.sceneIndex, c: s.correspondenceScore, q: s.cinematicScore, an: s.anatomyPhysicsOk, v: s.verticalCompositionOk, tx: s.unwantedTextOrArtifacts, sky: s.skyHorizonRepetitionRisk }))));
    }
  }
  const vMp4 = audit.visionAudit as { visualEffective?: string; overallScore?: number; visualDiversityScore?: number; approved?: boolean; summary?: string } | null;
  if (vMp4) {
    safeAnnot("notice", "reel-vision-mp4-summary", JSON.stringify({ eff: vMp4.visualEffective, overall: vMp4.overallScore, div: vMp4.visualDiversityScore, ok: vMp4.approved, summary: vMp4.summary }));
  }
  console.log("[reel-cert:complete]", JSON.stringify({ ...audit, signedDownloadUrl: "[written-to-artifact-only]" }, null, 2));
}

main().catch(async (err) => {
  const msg = err instanceof Error ? `${err.name}: ${err.message}` : String(err);
  if (/StoryboardRequiredError|STORYBOARD_REQUIRED|storyboard/i.test(msg)) {
    safeAnnot("error", "reel-storyboard-failed", msg);
  }
  safeAnnot("error", "reel-cert-failed", msg);
  console.error("[reel-cert:FAILED]", msg);
  try {
    const outDir = process.env.CERT_OUT_DIR || "reel-cert-artifacts";
    await fs.mkdir(outDir, { recursive: true });
    await fs.writeFile(path.join(outDir, "error.json"), JSON.stringify({ error: msg }, null, 2));
  } catch { /* ignore */ }
  process.exit(1);
});
