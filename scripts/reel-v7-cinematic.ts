/**
 * ATOMIVID — V7: TRUE CINEMATIC EXPERIENCE (Option B — Hybrid Cinema + Audio Nativo)
 *
 * Brand-new theatrical trailer-grade 30s vertical Reel (1080x1920, 30fps):
 *   - 0% reuse of V4/V5/V6 Recraft stills or scripts.
 *   - 7 brand-new Text-to-Video action clips (40s raw AI video = USD 5.40):
 *       * 3x Google Veo 3.1 Fast with native audio (20s @ $0.15/s = $3.00)
 *       * 4x Runway Gen-4.5 Text-to-Video (20s @ $0.12/s = $1.80) + 1 extra gen4.5? Wait:
 *         Exact: c0(veo 8s=$1.20) + c1(g45 5s=$0.60) + c2(g45 5s=$0.60) + c3(veo 6s=$0.90)
 *                + c4(g45 5s=$0.60) + c5(g45 5s=$0.60) + c6(veo 6s=$0.90) = $5.40 exact.
 *   - 14 interleaved non-repeating rapid trailer cuts (~2.14s avg), ZERO overlapping windows.
 *   - Native Veo ambient audio enabled on every Veo cut (ducked cleanly beneath Brian).
 *   - 1 fresh ElevenLabs Brian narration call (nPczCjzI2devNBz1zQrb, ~$0.10), adjusted locally if needed.
 *   - Hard cap: USD 5.80 checked BEFORE every single paid call.
 *   - Every clip & voice cached in Supabase Storage (`v7-cinematic-pilot/`) for strict idempotency.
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
import { runwayVideoProvider, estimateRunwayCostUsd } from "../src/lib/providers/video-gen/runway";
import { realVoiceProviderFor } from "../src/lib/providers/voice/real";
import { curatedLibraryMusicProvider } from "../src/lib/providers/music/real";
import { auditImagesWithGeminiVision, type SceneImageInput } from "../src/lib/video/gemini-vision-audit";
import { masterAudioLoudness, measureLoudness } from "../src/lib/video/audio-master";
import { verifyDeliverableMp4 } from "../src/lib/video/deliverable-check";
import { getAccentColor, shouldShowLogo } from "../src/lib/video/brand";
import type { Caption, Scene } from "../remotion/VerticalReel";
import type { NarrationGap } from "../remotion/audio-mix";
import type { WordTiming } from "../src/lib/providers/types";

const run = promisify(execFile);
const BUCKET = "videos";
const STORAGE_PREFIX = process.env.V7_STORAGE_PREFIX?.trim() || "v7-cinematic-pilot";
const COMPOSITION_ID = "VerticalReel";
const BRIAN_VOICE_ID = "nPczCjzI2devNBz1zQrb";
const HARD_CAP_USD = 5.80;
const OUT_DIR = process.env.V7_OUT_DIR?.trim() || "reel-v7-artifacts";
const RENDER_CRF = Math.max(16, Math.min(24, Number(process.env.V7_CRF || 20)));
const EXECUTE = process.env.V7_EXECUTE === "true";
const TARGET_DURATION_SECONDS = 30.0;
const ELEVENLABS_USD_PER_1K = Number(process.env.PRICING_ELEVENLABS_USD_PER_1K_CHARS || 0.2);

const V7_TOPIC = "El día en que el Sol se apagó por 8 minutos: qué pasaría segundo a segundo";
const V7_SCRIPT_TEXT =
  "¿Qué pasaría si el Sol se apagara ahora mismo? Durante ocho minutos, nadie en la Tierra lo sabría. La luz seguiría viajando por el espacio mientras el mundo vive un día normal. Pero en el segundo exacto en que se corta, el cielo cae en una noche total. Las ciudades encienden sus luces, los mares se congelan en penumbra y las auroras rugen sobre el horizonte. En órbita, un silencio absoluto envuelve el planeta... hasta que un destello dorado devuelve la vida.";

const EMPHASIS_WORDS = new Set([
  "sol",
  "apagara",
  "ocho",
  "minutos",
  "nadie",
  "noche",
  "total",
  "mares",
  "congelan",
  "auroras",
  "rugen",
  "silencio",
  "destello",
  "dorado",
  "vida",
]);

type ClipSpec = {
  id: string;
  model: "gen4.5" | "veo3.1_fast";
  durationSeconds: number;
  audio: boolean;
  prompt: string;
  negativePrompt?: string;
  description: string;
};

const CLIPS: ClipSpec[] = [
  {
    id: "c0-solar-flare",
    model: "veo3.1_fast",
    durationSeconds: 8,
    audio: true,
    description: "Solar flare erupts in deep space, then abruptly dims into eerie blue eclipse darkness",
    prompt:
      "Cinematic IMAX sci-fi sequence in deep space: first, an immense fiery solar flare violently erupts from the boiling golden surface of the Sun, hurling incandescent plasma arcs across black space; midway through, the solar surface abruptly collapses and dims into an eerie cold sapphire darkness, faint glowing corona fading out. Dynamic subtle orbital camera movement, photorealistic astrophysics VFX, deep resonant low solar rumble fading into tense space hush.",
    negativePrompt: "text, watermark, logo, cartoon, illustration, static frame",
  },
  {
    id: "c1-city-shadow",
    model: "gen4.5",
    durationSeconds: 5,
    audio: false,
    description: "Aerial drone dives down glass skyscraper canyon as eclipse shadow wall races across downtown",
    prompt:
      "High-speed cinematic aerial drone diving forward through a bustling sunlit glass skyscraper canyon. Halfway through the shot, a colossal sharp eclipse shadow front races rapidly across the boulevard below, plunging streets from bright daylight into deep dusk; cars visibly brake, brake lights and white headlights blaze on simultaneously down the avenue. Natural motion blur, photorealistic 35mm theatrical film look, dynamic camera energy.",
    negativePrompt: "text, watermark, logo, cartoon, static photo, morphing cars",
  },
  {
    id: "c2-bridge-crowd",
    model: "gen4.5",
    durationSeconds: 5,
    audio: false,
    description: "Commuters on suspension bridge freeze and look skyward as midday drops to twilight and lamps ignite",
    prompt:
      "Cinematic tracking shot along a crowded modern suspension bridge at noon. Dozens of pedestrians walk briskly in sunlight; suddenly the sky darkens rapidly into deep twilight blue, people stop walking and tilt their heads upward in silent awe while warm amber bridge streetlamps flicker and snap on in a receding wave down the cables. Realistic human faces and motion, shallow depth of field, 35mm film grain.",
    negativePrompt: "text, watermark, logo, deformed hands, distorted faces, cartoon",
  },
  {
    id: "c3-jets-terminator",
    model: "veo3.1_fast",
    durationSeconds: 6,
    audio: true,
    description: "Two supersonic fighter jets race along the razor-sharp twilight terminator above storm clouds",
    prompt:
      "Dynamic aerial wing-mounted chase shot flying right alongside two supersonic fighter jets streaking forward above churning storm clouds, racing right along the dramatic razor-sharp boundary between blinding golden daylight and pitch-black night sky. Condensation vapor trails rip off the wings, afterburners glow bright blue-orange against the darkening horizon. Intense realistic roaring jet engines and rushing high-altitude wind.",
    negativePrompt: "text, watermark, logo, cartoon, deformed wings, static frame",
  },
  {
    id: "c4-arctic-aurora",
    model: "gen4.5",
    durationSeconds: 5,
    audio: false,
    description: "Low tracking shot skimming dark crashing Arctic ocean waves as emerald-violet auroras erupt overhead",
    prompt:
      "Visceral low-angle camera skimming rapidly over violently crashing dark Arctic ocean waves, cold sea spray hitting near the lens. Above the jagged horizon, colossal emerald-green and violet aurora curtains violently ignite and ripple swiftly across the pitch-black starry sky, casting eerie electric green reflections across the churning whitewater. High-end theatrical nature cinematography, 35mm anamorphic.",
    negativePrompt: "text, watermark, logo, cartoon, flat image, static waves",
  },
  {
    id: "c5-nordic-harbor",
    model: "gen4.5",
    durationSeconds: 5,
    audio: false,
    description: "Snowy Nordic harbor town in sudden noon darkness with spinning lighthouse beam and swirling snow",
    prompt:
      "Handheld cinematic street-level shot inside a snowy Nordic coastal harbor town suddenly plunged into midnight darkness at noon. Dense snow swirls aggressively through bright beams of car headlights and a sweeping lighthouse beacon rotating across wooden piers and dark fjord water, icy wind rippling flags. Natural documentary realism, deep blue-and-amber color contrast, rich atmospheric depth.",
    negativePrompt: "text, watermark, logo, cartoon, deformed people, static frame",
  },
  {
    id: "c6-orbital-sunrise",
    model: "veo3.1_fast",
    durationSeconds: 6,
    audio: true,
    description: "Astronaut floats to orbital cupola window gripping handrail as blinding golden sunrise blasts across Earth",
    prompt:
      "Breathtaking zero-gravity interior shot inside a realistic orbital spacecraft cupola looking out over a darkened blue Earth curve. An astronaut wearing a sleek white flight suit glides forward and firmly grips the metallic window handrail; halfway through, an explosive blinding golden sunrise bursts cleanly over Earth's curved horizon, flooding the cabin and reflective helmet visor with warm golden lens flare. Subtle resonant spacecraft hum rising into awe-inspiring warm shimmer.",
    negativePrompt: "text, watermark, logo, cartoon, deformed hands, distorted face",
  },
];

type CutSpec = {
  clipId: string;
  trimStart: number;
  duration: number;
  useNativeAudio: boolean;
  clipVolume: number;
  note: string;
};

// 14 interleaved non-adjacent rapid trailer cuts = 30.00s exact, ZERO overlapping source windows!
const CUTS: CutSpec[] = [
  { clipId: "c0-solar-flare", trimStart: 0.10, duration: 2.10, useNativeAudio: true, clipVolume: 0.30, note: "HOOK: Erupción solar violenta" },
  { clipId: "c1-city-shadow", trimStart: 0.00, duration: 2.10, useNativeAudio: false, clipVolume: 0, note: "Dron baja entre rascacielos soleados" },
  { clipId: "c2-bridge-crowd", trimStart: 0.00, duration: 2.10, useNativeAudio: false, clipVolume: 0, note: "Multitud caminando en puente iluminado" },
  { clipId: "c0-solar-flare", trimStart: 2.60, duration: 2.20, useNativeAudio: true, clipVolume: 0.25, note: "Arcos de plasma cruzando el espacio" },
  { clipId: "c3-jets-terminator", trimStart: 0.10, duration: 2.10, useNativeAudio: true, clipVolume: 0.26, note: "Cazas supersónicos sobre nubes" },
  { clipId: "c1-city-shadow", trimStart: 2.50, duration: 2.10, useNativeAudio: false, clipVolume: 0, note: "Sombra barre avenida y faros se encienden" },
  { clipId: "c0-solar-flare", trimStart: 5.30, duration: 2.10, useNativeAudio: true, clipVolume: 0.30, note: "El Sol colapsa en oscuridad azul" },
  { clipId: "c2-bridge-crowd", trimStart: 2.50, duration: 2.10, useNativeAudio: false, clipVolume: 0, note: "Gente se detiene y luces del puente encienden" },
  { clipId: "c5-nordic-harbor", trimStart: 0.00, duration: 2.10, useNativeAudio: false, clipVolume: 0, note: "Puerto nórdico en penumbra con faro girando" },
  { clipId: "c4-arctic-aurora", trimStart: 0.00, duration: 2.20, useNativeAudio: false, clipVolume: 0, note: "Olas árticas negras rompiendo con bruma" },
  { clipId: "c3-jets-terminator", trimStart: 3.10, duration: 2.10, useNativeAudio: true, clipVolume: 0.26, note: "Cazas cruzan la línea día/noche" },
  { clipId: "c4-arctic-aurora", trimStart: 2.50, duration: 2.10, useNativeAudio: false, clipVolume: 0, note: "Auroras esmeralda/violeta rugen sobre el mar" },
  { clipId: "c6-orbital-sunrise", trimStart: 0.10, duration: 2.10, useNativeAudio: true, clipVolume: 0.26, note: "Astronauta flota y toma pasamanos en órbita" },
  { clipId: "c6-orbital-sunrise", trimStart: 3.10, duration: 2.50, useNativeAudio: true, clipVolume: 0.34, note: "CLÍMAX: Destello dorado irrumpe sobre la Tierra" },
];

function safeAnnot(level: "notice" | "warning" | "error", title: string, msg: string) {
  const clean = msg.replace(/[\r\n]+/g, " ").slice(0, 1900);
  console.log(`::${level} title=${title}::${clean}`);
}

async function listFolder(service: ReturnType<typeof createServiceClient>, prefix: string): Promise<string[]> {
  const { data, error } = await service.storage.from(BUCKET).list(prefix, { limit: 200 });
  if (error) return [];
  return (data ?? []).map((f) => f.name);
}

async function downloadBuf(service: ReturnType<typeof createServiceClient>, objPath: string): Promise<Buffer> {
  const { data, error } = await service.storage.from(BUCKET).download(objPath);
  if (error || !data) throw new Error(`STORAGE_DOWNLOAD_FAILED(${objPath}): ${error?.message ?? "empty"}`);
  return Buffer.from(await data.arrayBuffer());
}

async function probeDuration(filePath: string): Promise<number> {
  const { stdout } = await run(
    ffprobeInstaller.path,
    ["-v", "error", "-show_entries", "format=duration", "-of", "default=noprint_wrappers=1:nokey=1", filePath],
    { timeout: 15_000 },
  );
  return Number(stdout.trim());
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

function buildCaptions(words: WordTiming[], targetDuration: number): Caption[] {
  const captions: Caption[] = [];
  const MAX_WORDS = 4;
  let chunk: WordTiming[] = [];
  const flush = () => {
    if (!chunk.length) return;
    const text = chunk.map((w) => w.text).join(" ");
    const emphasisWords = chunk
      .map((w) => w.text.replace(/[^\p{L}\p{N}]/gu, "").toLowerCase())
      .filter((w) => EMPHASIS_WORDS.has(w));
    const startSeconds = Math.max(0, chunk[0].startSeconds);
    const endSeconds = Math.min(targetDuration, Math.max(startSeconds + 0.35, chunk[chunk.length - 1].endSeconds + 0.08));
    captions.push({ text, startSeconds, endSeconds, ...(emphasisWords.length ? { emphasisWords } : {}) });
    chunk = [];
  };
  for (let i = 0; i < words.length; i++) {
    chunk.push(words[i]);
    const endsSentence = /[.!?…]$/.test(words[i].text);
    const endsPause = /[,;:]$/.test(words[i].text) && chunk.length >= 3;
    if (chunk.length >= MAX_WORDS || endsSentence || endsPause) flush();
  }
  flush();
  return captions;
}

function detectNarrationGaps(words: WordTiming[]): NarrationGap[] {
  const gaps: NarrationGap[] = [];
  for (let i = 1; i < words.length; i++) {
    const gap = words[i].startSeconds - words[i - 1].endSeconds;
    if (gap >= 0.28) {
      gaps.push({ startSeconds: words[i - 1].endSeconds, endSeconds: words[i].startSeconds });
    }
  }
  return gaps;
}

function startStaticServer(dir: string): Promise<{ baseUrl: string; close: () => Promise<void> }> {
  const MIME: Record<string, string> = {
    ".mp4": "video/mp4",
    ".wav": "audio/wav",
    ".mp3": "audio/mpeg",
    ".m4a": "audio/mp4",
    ".ogg": "audio/ogg",
    ".png": "image/png",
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

async function main() {
  const ffmpeg = process.env.FFMPEG_BIN || "ffmpeg";
  await fs.mkdir(OUT_DIR, { recursive: true });
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "atomivid-v7-"));
  const service = createServiceClient();

  const estimatedVideoUsd = CLIPS.reduce(
    (sum, c) => sum + estimateRunwayCostUsd({ model: c.model, durationSeconds: c.durationSeconds, audio: c.audio }),
    0,
  );
  const estimatedVoiceUsd = Math.round((V7_SCRIPT_TEXT.length / 1000) * ELEVENLABS_USD_PER_1K * 10000) / 10000;
  const estimatedTotalUsd = Math.round((estimatedVideoUsd + estimatedVoiceUsd + 0.05) * 10000) / 10000;
  safeAnnot(
    "notice",
    "v7-plan",
    `clips=${CLIPS.length} cuts=${CUTS.length} estVideo=$${estimatedVideoUsd.toFixed(2)} estVoice=$${estimatedVoiceUsd.toFixed(4)} estTotal=$${estimatedTotalUsd.toFixed(4)} cap=$${HARD_CAP_USD.toFixed(2)} execute=${EXECUTE}`,
  );
  if (estimatedVideoUsd + estimatedVoiceUsd > HARD_CAP_USD) {
    throw new Error(`V7_PLAN_EXCEEDS_CAP: est=$${(estimatedVideoUsd + estimatedVoiceUsd).toFixed(4)} > cap=$${HARD_CAP_USD}`);
  }
  if (!EXECUTE) {
    safeAnnot("notice", "v7-dry-run", "V7_EXECUTE != true — dry run completed with USD 0.00 spent.");
    return;
  }

  let spentUsd = 0;
  const ledger: Array<{ step: string; model: string; costUsd: number; cached: boolean; jobId?: string }> = [];

  const cachedRoot = await listFolder(service, STORAGE_PREFIX);
  const cachedClips = await listFolder(service, `${STORAGE_PREFIX}/clips`);

  // 1. Fresh Brian TTS (1 single call, cached idempotently in Storage)
  const voiceFile = path.join(tmpDir, "voice.mp3");
  let words: WordTiming[];
  let rawVoiceDuration: number;
  if (cachedRoot.includes("voice.mp3") && cachedRoot.includes("voice-words.json")) {
    await fs.writeFile(voiceFile, await downloadBuf(service, `${STORAGE_PREFIX}/voice.mp3`));
    words = JSON.parse((await downloadBuf(service, `${STORAGE_PREFIX}/voice-words.json`)).toString("utf8")) as WordTiming[];
    rawVoiceDuration = await probeDuration(voiceFile);
    ledger.push({ step: "voice-brian", model: "elevenlabs", costUsd: 0, cached: true });
    console.log(`[v7] Reused cached Brian TTS (${rawVoiceDuration.toFixed(2)}s)`);
  } else {
    if (spentUsd + estimatedVoiceUsd > HARD_CAP_USD) throw new Error("V7_CAP_EXCEEDED_VOICE");
    const voice = realVoiceProviderFor(BRIAN_VOICE_ID);
    const result = await voice.synthesize(V7_SCRIPT_TEXT, "es");
    await fs.writeFile(voiceFile, result.audioBuffer);
    words = result.words;
    rawVoiceDuration = await probeDuration(voiceFile);
    await service.storage.from(BUCKET).upload(`${STORAGE_PREFIX}/voice.mp3`, result.audioBuffer, { contentType: "audio/mpeg", upsert: true });
    await service.storage.from(BUCKET).upload(`${STORAGE_PREFIX}/voice-words.json`, Buffer.from(JSON.stringify(words)), { contentType: "application/json", upsert: true });
    spentUsd = Math.round((spentUsd + estimatedVoiceUsd) * 10000) / 10000;
    ledger.push({ step: "voice-brian", model: "elevenlabs-brian", costUsd: estimatedVoiceUsd, cached: false });
    console.log(`[v7] Generated fresh Brian TTS (${rawVoiceDuration.toFixed(2)}s, ~$${estimatedVoiceUsd.toFixed(4)})`);
  }

  // Fit voice cleanly to ~29.2s (leaving ~0.8s dramatic tail before 30.0s end) with LOCAL FFmpeg tempo (zero extra TTS!).
  const TARGET_VOICE_END = 29.2;
  let finalVoiceFile = voiceFile;
  if (rawVoiceDuration > 29.6 || rawVoiceDuration < 26.5) {
    const tempo = Math.max(0.85, Math.min(1.25, rawVoiceDuration / TARGET_VOICE_END));
    const adjustedFile = path.join(tmpDir, "voice-fit.mp3");
    await run(ffmpeg, ["-y", "-i", voiceFile, "-filter:a", `atempo=${tempo.toFixed(4)}`, "-c:a", "libmp3lame", "-b:a", "192k", adjustedFile], { timeout: 30_000 });
    finalVoiceFile = adjustedFile;
    words = words.map((w) => ({
      text: w.text,
      startSeconds: Math.round((w.startSeconds / tempo) * 1000) / 1000,
      endSeconds: Math.round((w.endSeconds / tempo) * 1000) / 1000,
    }));
    console.log(`[v7] Locally time-fitted Brian voice: ${rawVoiceDuration.toFixed(2)}s -> ${(await probeDuration(finalVoiceFile)).toFixed(2)}s (tempo=${tempo.toFixed(3)})`);
  }

  // 2. Curated cinematic music bed (USD 0.00)
  let musicName: string | undefined;
  try {
    const music = await curatedLibraryMusicProvider.getTrack({
      durationSeconds: TARGET_DURATION_SECONDS,
      style: "Documental cinematográfico",
      topic: V7_TOPIC,
      scriptText: V7_SCRIPT_TEXT,
      language: "es",
      seed: "v7-solar-eclipse-trailer",
    });
    musicName = `music.${music.extension}`;
    await fs.writeFile(path.join(tmpDir, musicName), music.audioBuffer);
    console.log(`[v7] Selected music track: ${music.track?.title ?? "curated"} (${music.durationSeconds.toFixed(1)}s)`);
  } catch (err) {
    safeAnnot("warning", "v7-music-skip", err instanceof Error ? err.message : String(err));
  }

  // 3. Generate all 7 brand-new T2V clips sequentially with strict per-clip idempotency & hard cap
  const rawClipPaths = new Map<string, string>();
  for (const clip of CLIPS) {
    const storageName = `${clip.id}.mp4`;
    const localPath = path.join(tmpDir, storageName);
    if (cachedClips.includes(storageName)) {
      await fs.writeFile(localPath, await downloadBuf(service, `${STORAGE_PREFIX}/clips/${storageName}`));
      rawClipPaths.set(clip.id, localPath);
      ledger.push({ step: clip.id, model: clip.model, costUsd: 0, cached: true });
      console.log(`[v7] Reused cached clip ${clip.id}`);
      continue;
    }
    const cost = estimateRunwayCostUsd({ model: clip.model, durationSeconds: clip.durationSeconds, audio: clip.audio });
    if (spentUsd + cost > HARD_CAP_USD) {
      throw new Error(`V7_CAP_EXCEEDED: spent=$${spentUsd.toFixed(2)} + next=$${cost.toFixed(2)} > cap=$${HARD_CAP_USD.toFixed(2)}`);
    }
    console.log(`[v7] Generating ${clip.id} (${clip.model}, ${clip.durationSeconds}s, audio=${clip.audio}, $${cost.toFixed(2)})...`);
    const asset = await runwayVideoProvider.generateVideo({
      model: clip.model,
      audio: clip.audio,
      prompt: clip.prompt,
      negativePrompt: clip.negativePrompt,
      aspectRatio: "9:16",
      durationSeconds: clip.durationSeconds,
      maxCostUsd: cost,
      metadata: { version: "v7", clipId: clip.id },
    });
    await fs.writeFile(localPath, asset.buffer);
    await service.storage.from(BUCKET).upload(`${STORAGE_PREFIX}/clips/${storageName}`, asset.buffer, {
      contentType: "video/mp4",
      upsert: true,
    });
    spentUsd = Math.round((spentUsd + asset.costUsd) * 10000) / 10000;
    ledger.push({ step: clip.id, model: asset.model, costUsd: asset.costUsd, cached: false, jobId: asset.providerJobId });
    rawClipPaths.set(clip.id, localPath);
    console.log(`[v7] Saved ${clip.id} (${(asset.buffer.byteLength / 1024 / 1024).toFixed(2)} MiB, job=${asset.providerJobId}, spent=$${spentUsd.toFixed(2)})`);
  }

  // 4. Slice 14 distinct non-overlapping trailer cuts (1080x1920, 30fps, Lanczos polish, preserving Veo native audio!)
  const scenes: Scene[] = [];
  const cutLocalNames: string[] = [];
  let cursor = 0;
  for (let i = 0; i < CUTS.length; i++) {
    const cut = CUTS[i];
    const srcPath = rawClipPaths.get(cut.clipId)!;
    const srcDur = await probeDuration(srcPath);
    const safeStart = Math.max(0, Math.min(cut.trimStart, Math.max(0, srcDur - cut.duration - 0.05)));
    const outName = `cut-${String(i).padStart(2, "0")}.mp4`;
    const outPath = path.join(tmpDir, outName);

    const videoArgs = [
      "-y",
      "-ss", safeStart.toFixed(3),
      "-t", cut.duration.toFixed(3),
      "-i", srcPath,
      "-vf", "scale=1080:1920:force_original_aspect_ratio=increase:flags=lanczos,crop=1080:1920,unsharp=3:3:0.35:3:3:0.0,fps=30,format=yuv420p",
      "-c:v", "libx264",
      "-preset", "medium",
      "-crf", "18",
    ];
    if (cut.useNativeAudio) {
      // Preserve native Veo audio stream cleanly at 48kHz stereo.
      await run(ffmpeg, [...videoArgs, "-c:a", "aac", "-ar", "48000", "-ac", "2", "-b:a", "192k", "-movflags", "+faststart", outPath], { timeout: 60_000 });
    } else {
      await run(ffmpeg, [...videoArgs, "-an", "-movflags", "+faststart", outPath], { timeout: 60_000 });
    }

    const startSeconds = Math.round(cursor * 1000) / 1000;
    const endSeconds = Math.round((cursor + cut.duration) * 1000) / 1000;
    cursor += cut.duration;
    cutLocalNames.push(outName);
    scenes.push({
      mediaUrl: `__BASE__/${outName}`,
      mediaType: "video",
      startSeconds,
      endSeconds,
      clipAudioVolume: cut.useNativeAudio ? cut.clipVolume : 0,
      direction: {
        motion: "real",
        transitionIn: i === 0 ? "fade" : "cut",
        transitionOut: i === CUTS.length - 1 ? "fade" : "cut",
        audio: cut.useNativeAudio ? "clip" : "muted",
        label: "recreacion_ia",
      },
    });
  }

  // Copy voice into tmpDir with simple filename
  const voiceName = path.basename(finalVoiceFile);
  const captions = buildCaptions(words, TARGET_DURATION_SECONDS);
  const narrationGaps = detectNarrationGaps(words);

  // 5. Render final 1080x1920 30fps Reel via Remotion VerticalReel over local HTTP server (no signed URLs!)
  const server = await startStaticServer(tmpDir);
  const rawMp4 = path.join(tmpDir, "v7-raw.mp4");
  const finalMp4 = path.join(OUT_DIR, "reel-v7-cinematic.mp4");
  try {
    const resolvedScenes = scenes.map((s) => ({
      ...s,
      mediaUrl: s.mediaUrl.replace("__BASE__", server.baseUrl),
    }));
    const inputProps = {
      audioUrl: `${server.baseUrl}/${voiceName}`,
      ...(musicName ? { musicUrl: `${server.baseUrl}/${musicName}` } : {}),
      durationSeconds: TARGET_DURATION_SECONDS,
      scenes: resolvedScenes,
      captions,
      narrationGaps,
      accentColor: getAccentColor(),
      showLogo: shouldShowLogo(),
      endCardText: "Síguenos para más",
    };

    const bundled = await bundle({ entryPoint: path.resolve("remotion/index.ts") });
    const composition = await selectComposition({ serveUrl: bundled, id: COMPOSITION_ID, inputProps });
    await renderMedia({
      composition,
      serveUrl: bundled,
      codec: "h264",
      outputLocation: rawMp4,
      inputProps,
      crf: RENDER_CRF,
      pixelFormat: "yuv420p",
    });
  } finally {
    await server.close();
  }

  // 6. Loudness mastering (-16 LUFS / -1.5 dBTP) & faststart
  const loudnessBefore = await measureLoudness(rawMp4).catch(() => null);
  await masterAudioLoudness(rawMp4, finalMp4, { faststart: true });
  const loudnessAfter = await measureLoudness(finalMp4).catch(() => null);
  const probe = await probeMp4(finalMp4);
  const deliverable = await verifyDeliverableMp4(finalMp4);

  // 7. Build 14-cut contact sheet (7x2 grid) & run honest Gemini Vision MP4 audit (phase="mp4")
  const frameInputs: SceneImageInput[] = [];
  const framePaths: string[] = [];
  for (let i = 0; i < CUTS.length; i++) {
    const mid = (scenes[i].startSeconds + scenes[i].endSeconds) / 2;
    const fp = path.join(tmpDir, `v7-f-${i}.png`);
    await run(ffmpeg, ["-y", "-ss", mid.toFixed(3), "-i", finalMp4, "-frames:v", "1", fp], { timeout: 20_000 });
    framePaths.push(fp);
    frameInputs.push({
      sceneIndex: i,
      narrationText: `Corte ${i + 1}/14 (${CUTS[i].clipId}, ${CUTS[i].useNativeAudio ? "Veo 3.1 Fast + audio nativo" : "Runway Gen-4.5"}): ${CUTS[i].note}`,
      mimeType: "image/png",
      bytes: await fs.readFile(fp),
    });
  }
  const sheetPath = path.join(OUT_DIR, "contact-sheet-v7.png");
  const filterIn = framePaths.map((_, i) => `[${i}:v]scale=270:480[v${i}]`).join(";");
  const tileIn = framePaths.map((_, i) => `[v${i}]`).join("");
  const layout = [
    "0_0", "w0_0", "w0+w1_0", "w0+w1+w2_0", "w0+w1+w2+w3_0", "w0+w1+w2+w3+w4_0", "w0+w1+w2+w3+w4+w5_0",
    "0_h0", "w0_h0", "w0+w1_h0", "w0+w1+w2_h0", "w0+w1+w2+w3_h0", "w0+w1+w2+w3+w4_h0", "w0+w1+w2+w3+w4+w5_h0",
  ].join("|");
  await run(
    ffmpeg,
    ["-y", ...framePaths.flatMap((p) => ["-i", p]), "-filter_complex", `${filterIn};${tileIn}xstack=inputs=14:layout=${layout}[out]`, "-map", "[out]", sheetPath],
    { timeout: 45_000 },
  );

  let visionAudit: Awaited<ReturnType<typeof auditImagesWithGeminiVision>> | { error: string } | null = null;
  if (process.env.GEMINI_API_KEY?.trim()) {
    try {
      visionAudit = await auditImagesWithGeminiVision(frameInputs, { phase: "mp4" });
      spentUsd = Math.round((spentUsd + 0.02) * 10000) / 10000;
    } catch (err) {
      visionAudit = { error: err instanceof Error ? err.message : String(err) };
    }
  }

  // 8. Upload final MP4 to private Supabase Storage and mint 7-day signed download URL
  const finalBytes = await fs.readFile(finalMp4);
  const finalStoragePath = `${STORAGE_PREFIX}/final/reel-v7-cinematic.mp4`;
  await service.storage.from(BUCKET).upload(finalStoragePath, finalBytes, { contentType: "video/mp4", upsert: true });
  const { data: signed } = await service.storage.from(BUCKET).createSignedUrl(finalStoragePath, 7 * 24 * 60 * 60);

  const report = {
    version: "V7-Option-B-Hybrid-Cinema-Audio-Nativo",
    topic: V7_TOPIC,
    script: V7_SCRIPT_TEXT,
    voice: { provider: "elevenlabs", voiceId: BRIAN_VOICE_ID, rawDurationSeconds: rawVoiceDuration },
    clips: CLIPS.map((c) => ({ id: c.id, model: c.model, durationSeconds: c.durationSeconds, nativeAudio: c.audio })),
    cutCount: CUTS.length,
    veoNativeAudioCuts: CUTS.filter((c) => c.useNativeAudio).length,
    avgCutSeconds: Math.round((TARGET_DURATION_SECONDS / CUTS.length) * 100) / 100,
    spentIncrementalUsd: spentUsd,
    fromScratchEstimatedUsd: estimatedTotalUsd,
    hardCapUsd: HARD_CAP_USD,
    ledger,
    crf: RENDER_CRF,
    sizeMiB: Math.round((finalBytes.byteLength / (1024 * 1024)) * 100) / 100,
    probe,
    deliverable,
    loudnessBefore,
    loudnessAfter,
    visionAudit,
    signedUrlAvailable: Boolean(signed?.signedUrl),
  };

  await fs.writeFile(path.join(OUT_DIR, "audit-v7.json"), JSON.stringify(report, null, 2));
  if (signed?.signedUrl) {
    await fs.writeFile(path.join(OUT_DIR, "download-url-v7.txt"), signed.signedUrl + "\n");
  }

  const va = visionAudit && !("error" in visionAudit) ? visionAudit : null;
  safeAnnot(
    "notice",
    "v7-result",
    `dur=${probe.format?.duration}s size=${report.sizeMiB}MiB cuts=${CUTS.length} veoAudioCuts=${report.veoNativeAudioCuts} lufs=${loudnessAfter?.integratedLufs} tp=${loudnessAfter?.truePeakDbtp} spent=$${spentUsd.toFixed(4)}/${HARD_CAP_USD.toFixed(2)} vision=${va?.overallScore ?? "n/a"}/${va?.visualDiversityScore ?? "n/a"}`,
  );
  if (signed?.signedUrl) {
    console.log(`[v7] 7-day private download URL ready (saved in ${OUT_DIR}/download-url-v7.txt)`);
  }
  await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
}

main().catch((err) => {
  const msg = err instanceof Error ? err.message : String(err);
  safeAnnot("error", "v7-failed", msg);
  console.error(err);
  process.exit(1);
});
