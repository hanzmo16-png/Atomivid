/**
 * ATOMIVID — Producción real CINEMA ULTRA A (YouTube Long Form, 30 min, 16:9, 1920x1080)
 *
 * Autorización expresa del propietario (2026-12-30):
 *   - Techo estricto Producción A: USD 32.04 (incluye contingencia).
 *   - Canal: Crónicas y Misterios del Universo.
 *   - Título: «Las civilizaciones que pudieron existir antes de la humanidad: ¿qué huellas encontraríamos?»
 *   - Veo 3.1 Fast (60 s en 4/6/8 s vía Runway = $9.00) + Runway Gen-4.5 (60 s en 10 s = $7.20) = $16.20 video.
 *   - 48 imágenes 16:9 Recraft V4 Standard ($1.92) + 1 miniatura ($0.04) = $1.96.
 *   - Narración ElevenLabs Brian (nPczCjzI2devNBz1zQrb, ~$5.20).
 *   - Guion editorial + empaquetado YouTube vía Gemini (~$0.20).
 *   - Costo estimado total: ~$23.56 (muy por debajo del techo USD 32.04).
 *
 * SEGURIDAD:
 * - Caché idempotente por paso/chunk/clip/imagen en Supabase Storage (`cinema-ultra-cert/long-form-a/`).
 * - Comprobación estricta del techo USD 32.04 ANTES de cada llamada pagada.
 * - No se ejecuta si `CINEMA_ULTRA_EXECUTE !== "true"`.
 */
import "dotenv/config";
import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import ffprobeInstaller from "@ffprobe-installer/ffprobe";
import { createServiceClient } from "../src/lib/supabase/service";
import { runwayVideoProvider } from "../src/lib/providers/video-gen/runway";
import { recraftImageProvider } from "../src/lib/providers/image/recraft";
import { realVoiceProviderFor } from "../src/lib/providers/voice/real";
import { curatedLibraryMusicProvider } from "../src/lib/providers/music/real";
import { splitNarrationIntoSafeChunks } from "../src/lib/video/long-form/timeline";
import { buildCinemaUltraShotPlan } from "../src/lib/video/cinema-ultra-executor";
import { masterAudioLoudness, measureLoudness } from "../src/lib/video/audio-master";
import type { WordTiming } from "../src/lib/providers/types";

const run = promisify(execFile);
const BUCKET = "videos";
const PREFIX = process.env.CU_LF_PREFIX?.trim() || "cinema-ultra-cert/long-form-a";
const OUT_DIR = process.env.CU_LF_OUT_DIR?.trim() || "cinema-ultra-lf-artifacts";
const EXECUTE = process.env.CINEMA_ULTRA_EXECUTE === "true";
const HARD_CAP_USD = 32.04;
const BRIAN_VOICE_ID = "nPczCjzI2devNBz1zQrb";
const ELEVENLABS_USD_PER_1K = Number(process.env.PRICING_ELEVENLABS_USD_PER_1K_CHARS || 0.2);

const TOPIC = "Las civilizaciones que pudieron existir antes de la humanidad: ¿qué huellas encontraríamos?";
const CHANNEL = "Crónicas y Misterios del Universo";

type Chapter = {
  index: number;
  title: string;
  narration: string;
  visualPrompts: string[];
  heroPrompt?: string;
};

type ScriptPackage = {
  channel: string;
  topic: string;
  titles: string[];
  description: string;
  tags: string[];
  sources: string[];
  thumbnailPrompt: string;
  chapters: Chapter[];
};

const note = (title: string, obj: unknown) => {
  console.log(`::notice title=${title}::${JSON.stringify(obj).replace(/[\r\n]+/g, " ").slice(0, 1800)}`);
};

async function storageExists(supabase: ReturnType<typeof createServiceClient>, key: string): Promise<boolean> {
  const dir = path.posix.dirname(key);
  const name = path.posix.basename(key);
  const { data } = await supabase.storage.from(BUCKET).list(dir, { search: name, limit: 20 });
  return Boolean(data?.some((f) => f.name === name));
}

async function storageReadJson<T>(supabase: ReturnType<typeof createServiceClient>, key: string): Promise<T | null> {
  const { data, error } = await supabase.storage.from(BUCKET).download(key);
  if (error || !data) return null;
  try { return JSON.parse(await data.text()) as T; } catch { return null; }
}

async function storageReadBuffer(supabase: ReturnType<typeof createServiceClient>, key: string): Promise<Buffer | null> {
  const { data, error } = await supabase.storage.from(BUCKET).download(key);
  if (error || !data) return null;
  return Buffer.from(await data.arrayBuffer());
}

async function storageWrite(supabase: ReturnType<typeof createServiceClient>, key: string, body: Buffer | string, contentType: string) {
  const { error } = await supabase.storage.from(BUCKET).upload(key, body, { upsert: true, contentType });
  if (error) throw new Error(`Storage upload failed (${key}): ${error.message}`);
}

async function ffprobeDuration(filePath: string): Promise<number> {
  const { stdout } = await run(ffprobeInstaller.path, [
    "-v", "error", "-show_entries", "format=duration", "-of", "default=noprint_wrappers=1:nokey=1", filePath,
  ]);
  const n = Number(stdout.trim());
  return Number.isFinite(n) && n > 0 ? n : 0;
}

function fmtSrtTime(sec: number): string {
  const s = Math.max(0, sec);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const ss = Math.floor(s % 60);
  const ms = Math.round((s - Math.floor(s)) * 1000);
  return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}:${String(ss).padStart(2, "0")},${String(ms % 1000).padStart(3, "0")}`;
}

function buildSrtFromSegments(segments: Array<{ start: number; end: number; text: string }>): string {
  const cues: string[] = [];
  let idx = 1;
  for (const seg of segments) {
    const words = seg.text.trim().split(/\s+/).filter(Boolean);
    if (!words.length) continue;
    const dur = Math.max(0.5, seg.end - seg.start);
    const wordsPerCue = 10;
    const numCues = Math.ceil(words.length / wordsPerCue);
    for (let c = 0; c < numCues; c += 1) {
      const slice = words.slice(c * wordsPerCue, (c + 1) * wordsPerCue).join(" ");
      const t0 = seg.start + (c / numCues) * dur;
      const t1 = seg.start + ((c + 1) / numCues) * dur;
      cues.push(`${idx}\n${fmtSrtTime(t0)} --> ${fmtSrtTime(t1)}\n${slice}\n`);
      idx += 1;
    }
  }
  return cues.join("\n");
}

async function generateScriptWithGemini(): Promise<ScriptPackage> {
  const key = process.env.GEMINI_API_KEY?.trim();
  if (!key) throw new Error("GEMINI_API_KEY faltante");
  const candidates = [
    process.env.GEMINI_SCRIPT_MODEL?.trim(),
    "gemini-3.5-flash",
    "gemini-3.5-flash-lite",
    "gemini-3.6-flash",
  ].filter((m): m is string => Boolean(m));
  const prompt = `Eres guionista y director de documentales cinematográficos de ciencia e historia para YouTube ("${CHANNEL}").
Escribe un guion documental completo, intrigante, riguroso y emotivo en ESPAÑOL LATINO (natural, sin anglicismos forzados) sobre:
"${TOPIC}"

REQUISITOS:
- Exactamente 12 capítulos equilibrados que sumen aproximadamente 4,200 palabras totales (~30 minutos de narración pausada y cinematográfica).
- Diferencia SIEMPRE hechos geológicos/científicos comprobados, hipótesis científicas (como la Hipótesis Silúrica de Gavin Schmidt y Adam Frank, 2018, y el Máximo Térmico del Paleoceno-Eoceno) y especulación.
- Cubre: gancho impactante, profundidad del tiempo geológico, extinciones masivas, qué sobrevive 100 millones de años (isótopos, plásticos/carbono, anomalías de nitrógeno, metales raros), tectónica de placas y erosión, huellas industriales hipotéticas, comparación con la huella del Antropoceno, límites de la arqueología, hipótesis silúrica en serio, preguntas abiertas, conclusión memorable y llamada a la acción natural.
- Cada capítulo debe incluir:
  - "index": 1..12
  - "title": título cinematográfico corto
  - "narration": texto narrado (320-370 palabras por capítulo, sin acotaciones ni encabezados entre corchetes)
  - "visualPrompts": exactamente 4 prompts en INGLÉS, fotorrealistas, 16:9 widescreen, estilo documental IMAX/BBC, sin texto ni marcas de agua, variados (paisajes, laboratorios, núcleos geológicos, reconstrucciones prehistóricas, ciudades abandonadas, océanos profundos, espacio).
  - "heroPrompt": 1 prompt en INGLÉS de acción física en movimiento continuo para video generativo (sin texto, sin caras deformables, escena épica y clara).
- Incluye también "titles" (3 títulos optimizados para CTR sin clickbait falso), "description" (descripción SEO en español), "tags" (12 etiquetas), "sources" (mínimo 6 fuentes reales verificables como Schmidt & Frank 2018, IPCC, artículos geológicos), "thumbnailPrompt" (1 prompt cinematográfico 16:9 en inglés sin texto).

Devuelve ÚNICAMENTE JSON válido con esta forma exacta:
{
  "channel": "${CHANNEL}",
  "topic": "${TOPIC}",
  "titles": ["...", "...", "..."],
  "description": "...",
  "tags": ["..."],
  "sources": ["..."],
  "thumbnailPrompt": "...",
  "chapters": [
    { "index": 1, "title": "...", "narration": "...", "visualPrompts": ["...", "...", "...", "..."], "heroPrompt": "..." }
  ]
}`;

  let lastErr = "";
  let raw = "";
  for (const model of candidates) {
    console.log(`[1/5] Trying Gemini model: ${model}`);
    const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${key}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        contents: [{ role: "user", parts: [{ text: prompt }] }],
        generationConfig: { responseMimeType: "application/json", temperature: 0.7, maxOutputTokens: 32768 },
      }),
    });
    if (!res.ok) {
      lastErr = `HTTP ${res.status} (${model}): ${(await res.text().catch(() => "")).slice(0, 260)}`;
      if (res.status === 404) continue;
      throw new Error(`Gemini error ${lastErr}`);
    }
    const data = (await res.json()) as { candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }> };
    raw = data.candidates?.[0]?.content?.parts?.[0]?.text ?? "";
    if (raw.trim()) break;
    lastErr = `Respuesta vacía (${model})`;
  }
  if (!raw.trim()) throw new Error(`Gemini no devolvió guion: ${lastErr}`);
  const parsed = JSON.parse(raw) as ScriptPackage;
  if (!Array.isArray(parsed.chapters) || parsed.chapters.length < 8) {
    throw new Error(`Guion Gemini incompleto: ${parsed.chapters?.length ?? 0} capítulos`);
  }
  return parsed;
}

async function main() {
  if (!EXECUTE) {
    console.log("Dry-run: set CINEMA_ULTRA_EXECUTE=true to run Production A (cap USD 32.04).");
    return;
  }

  const startedAt = Date.now();
  const timings: Record<string, number> = {};
  const ledger: { geminiUsd: number; voiceUsd: number; videoUsd: number; imagesUsd: number; totalUsd: number } = {
    geminiUsd: 0, voiceUsd: 0, videoUsd: 0, imagesUsd: 0, totalUsd: 0,
  };
  const checkCap = (addUsd: number, label: string) => {
    const projected = Math.round((ledger.totalUsd + addUsd) * 10000) / 10000;
    if (projected > HARD_CAP_USD + 1e-4) {
      throw new Error(`HARD_CAP_EXCEEDED [${label}]: proyectado $${projected.toFixed(4)} > tope $${HARD_CAP_USD.toFixed(2)}`);
    }
  };

  await fs.mkdir(OUT_DIR, { recursive: true });
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "cu-lf-"));
  const supabase = createServiceClient();

  try {
    // 1. Guion + empaquetado YouTube (Gemini, cacheado)
    let t0 = Date.now();
    const scriptKey = `${PREFIX}/script.json`;
    let script = await storageReadJson<ScriptPackage>(supabase, scriptKey);
    if (!script) {
      checkCap(0.25, "gemini-script");
      console.log("[1/5] Generating 30-min documentary script with Gemini...");
      script = await generateScriptWithGemini();
      ledger.geminiUsd = 0.20;
      ledger.totalUsd += 0.20;
      await storageWrite(supabase, scriptKey, JSON.stringify(script, null, 2), "application/json");
    } else {
      console.log("[1/5] Reusing cached script from Storage.");
    }
    timings.scriptSec = Math.round((Date.now() - t0) / 1000);
    const totalWords = script.chapters.reduce((a, c) => a + c.narration.split(/\s+/).filter(Boolean).length, 0);
    console.log(`Script ready: ${script.chapters.length} chapters, ~${totalWords} words.`);

    // 2. Narración ElevenLabs Brian (cacheada por chunk)
    t0 = Date.now();
    const voice = realVoiceProviderFor(BRIAN_VOICE_ID);
    const audioFiles: string[] = [];
    const chapterTimestamps: Array<{ title: string; startSec: number }> = [];
    const srtSegments: Array<{ start: number; end: number; text: string }> = [];
    let cursorSec = 0;

    for (const ch of script.chapters) {
      chapterTimestamps.push({ title: ch.title, startSec: cursorSec });
      const chunks = splitNarrationIntoSafeChunks(ch.narration.trim(), 2200);
      for (let ci = 0; ci < chunks.length; ci += 1) {
        const text = chunks[ci];
        const mp3Key = `${PREFIX}/voice/ch-${String(ch.index).padStart(2, "0")}-${ci}.mp3`;
        const localMp3 = path.join(tmp, `ch-${String(ch.index).padStart(2, "0")}-${ci}.mp3`);
        let buf = await storageReadBuffer(supabase, mp3Key);
        if (!buf) {
          const estUsd = Math.round((text.length / 1000) * ELEVENLABS_USD_PER_1K * 10000) / 10000;
          checkCap(estUsd, `voice-${ch.index}-${ci}`);
          console.log(`[2/5] Synthesizing voice ch ${ch.index}.${ci} (${text.length} chars, ~$${estUsd.toFixed(4)})...`);
          const res = await voice.synthesize(text, "es");
          buf = res.audioBuffer;
          await storageWrite(supabase, mp3Key, buf, "audio/mpeg");
          ledger.voiceUsd = Math.round((ledger.voiceUsd + estUsd) * 10000) / 10000;
          ledger.totalUsd = Math.round((ledger.totalUsd + estUsd) * 10000) / 10000;
          const _unused: WordTiming[] = res.words;
          void _unused;
        }
        await fs.writeFile(localMp3, buf);
        const dur = await ffprobeDuration(localMp3);
        audioFiles.push(localMp3);
        srtSegments.push({ start: cursorSec, end: cursorSec + dur, text });
        cursorSec += dur;
      }
    }

    const concatAudioList = path.join(tmp, "audio-list.txt");
    await fs.writeFile(concatAudioList, audioFiles.map((f) => `file '${f}'`).join("\n"));
    const rawVoiceWav = path.join(tmp, "voice-full.wav");
    await run("ffmpeg", ["-y", "-f", "concat", "-safe", "0", "-i", concatAudioList, "-ar", "48000", "-ac", "2", rawVoiceWav]);
    const totalDurationSec = await ffprobeDuration(rawVoiceWav);
    const srtContent = buildSrtFromSegments(srtSegments);
    await fs.writeFile(path.join(OUT_DIR, "subtitles.srt"), srtContent, "utf8");
    await storageWrite(supabase, `${PREFIX}/subtitles.srt`, srtContent, "text/plain; charset=utf-8");
    timings.voiceSec = Math.round((Date.now() - t0) / 1000);
    console.log(`Voice ready: ${totalDurationSec.toFixed(1)}s (${(totalDurationSec / 60).toFixed(2)} min), $${ledger.voiceUsd.toFixed(4)}`);

    // 3. Video generativo hero: exactamente 120 s (60 s Veo 3.1 Fast en 4/6/8 s + 60 s Runway Gen-4.5)
    t0 = Date.now();
    const shotPlan = buildCinemaUltraShotPlan({ product: "long_form", durationSeconds: 1800 });
    const heroClips: Array<{ localPath: string; model: string; billedSec: number }> = [];
    const heroPrompts = script.chapters.map((c) => c.heroPrompt || c.visualPrompts[0]);

    for (let i = 0; i < shotPlan.shots.length; i += 1) {
      const shot = shotPlan.shots[i];
      const clipKey = `${PREFIX}/clips/${shot.id}.mp4`;
      const localClip = path.join(tmp, `${shot.id}.mp4`);
      let buf = await storageReadBuffer(supabase, clipKey);
      if (!buf) {
        checkCap(shot.estimatedCostUsd, `video-${shot.id}`);
        const promptText = `${heroPrompts[i % heroPrompts.length]} Cinematic 35mm IMAX documentary footage, natural physical motion, photorealistic lighting, widescreen 16:9.`.slice(0, 950);
        console.log(`[3/5] Generating hero clip ${i + 1}/${shotPlan.shots.length} (${shot.model} ${shot.billedDurationSeconds}s, ~$${shot.estimatedCostUsd.toFixed(2)})...`);
        const asset = await runwayVideoProvider.generateVideo({
          model: shot.model,
          durationSeconds: shot.billedDurationSeconds,
          audio: shot.audio,
          aspectRatio: "16:9",
          prompt: promptText,
          negativePrompt: "text, watermark, logo, cartoon, deformed faces, static photo",
          maxCostUsd: shot.estimatedCostUsd + 0.05,
        });
        buf = asset.buffer;
        await storageWrite(supabase, clipKey, buf, "video/mp4");
        ledger.videoUsd = Math.round((ledger.videoUsd + shot.estimatedCostUsd) * 10000) / 10000;
        ledger.totalUsd = Math.round((ledger.totalUsd + shot.estimatedCostUsd) * 10000) / 10000;
      }
      await fs.writeFile(localClip, buf);
      heroClips.push({ localPath: localClip, model: shot.model, billedSec: shot.billedDurationSeconds });
    }
    timings.videoGenSec = Math.round((Date.now() - t0) / 1000);
    console.log(`Hero video ready: ${heroClips.length} clips (${shotPlan.totalBilledAiVideoSeconds}s), $${ledger.videoUsd.toFixed(4)}`);

    // 4. Imágenes cinematográficas 16:9 Recraft V4 Standard (48 + miniatura)
    t0 = Date.now();
    const imagePrompts = script.chapters.flatMap((c) => c.visualPrompts.slice(0, 4)).slice(0, 48);
    const localImages: string[] = [];
    for (let i = 0; i < imagePrompts.length; i += 1) {
      const imgKey = `${PREFIX}/images/img-${String(i).padStart(2, "0")}.png`;
      const localImg = path.join(tmp, `img-${String(i).padStart(2, "0")}.png`);
      let buf = await storageReadBuffer(supabase, imgKey);
      if (!buf) {
        checkCap(0.04, `image-${i}`);
        console.log(`[4/5] Generating Recraft V4 16:9 image ${i + 1}/${imagePrompts.length} ($0.04)...`);
        const asset = await recraftImageProvider.generateImage({
          prompt: `${imagePrompts[i]} Photorealistic cinematic documentary still, 16:9 widescreen, dramatic natural lighting, no text, no watermark.`.slice(0, 950),
          aspectRatio: "16:9",
          style: { mode: "standard" },
          maxCostUsd: 0.05,
        });
        buf = asset.buffer;
        await storageWrite(supabase, imgKey, buf, asset.mimeType || "image/png");
        ledger.imagesUsd = Math.round((ledger.imagesUsd + 0.04) * 10000) / 10000;
        ledger.totalUsd = Math.round((ledger.totalUsd + 0.04) * 10000) / 10000;
      }
      await fs.writeFile(localImg, buf);
      localImages.push(localImg);
    }

    // Miniatura
    const thumbKey = `${PREFIX}/thumbnail.png`;
    const localThumb = path.join(OUT_DIR, "thumbnail.png");
    let thumbBuf = await storageReadBuffer(supabase, thumbKey);
    if (!thumbBuf) {
      checkCap(0.04, "thumbnail");
      const asset = await recraftImageProvider.generateImage({
        prompt: `${script.thumbnailPrompt} Epic high-contrast YouTube documentary thumbnail, cinematic lighting, zero text, no letters, no watermark.`.slice(0, 950),
        aspectRatio: "16:9",
        style: { mode: "standard" },
        maxCostUsd: 0.05,
      });
      thumbBuf = asset.buffer;
      await storageWrite(supabase, thumbKey, thumbBuf, asset.mimeType || "image/png");
      ledger.imagesUsd = Math.round((ledger.imagesUsd + 0.04) * 10000) / 10000;
      ledger.totalUsd = Math.round((ledger.totalUsd + 0.04) * 10000) / 10000;
    }
    await fs.writeFile(localThumb, thumbBuf);
    timings.imagesSec = Math.round((Date.now() - t0) / 1000);
    console.log(`Images ready: ${localImages.length} + thumbnail, $${ledger.imagesUsd.toFixed(4)}`);

    // 5. Ensamblaje FFmpeg Full HD 1920x1080 + mastering audio (-16 LUFS / -1.5 dBTP)
    t0 = Date.now();
    const totalHeroSec = heroClips.reduce((a, c) => a + c.billedSec, 0);
    const remainingSec = Math.max(60, totalDurationSec - totalHeroSec);
    const perImageSec = Math.max(4, remainingSec / localImages.length);

    const segments: string[] = [];
    let heroIdx = 0;
    const perChapterImgs = Math.max(1, Math.floor(localImages.length / Math.max(1, heroClips.length)));

    for (let i = 0; i < localImages.length; i += 1) {
      if (heroIdx < heroClips.length && i % perChapterImgs === 0) {
        const segPath = path.join(tmp, `seg-h-${heroIdx}.mp4`);
        await run("ffmpeg", [
          "-y", "-i", heroClips[heroIdx].localPath,
          "-vf", "scale=1920:1080:force_original_aspect_ratio=increase,crop=1920:1080,fps=30,format=yuv420p",
          "-an", "-c:v", "libx264", "-preset", "veryfast", "-crf", "20", "-g", "60", segPath,
        ]);
        segments.push(segPath);
        heroIdx += 1;
      }
      const segPath = path.join(tmp, `seg-i-${i}.mp4`);
      const frames = Math.max(30, Math.round(perImageSec * 30));
      const modeIdx = i % 4;
      const zExpr =
        modeIdx === 0 ? `min(zoom+0.0006,1.12)` :
        modeIdx === 1 ? `if(eq(on,1),1.12,max(zoom-0.0006,1.0))` :
        `1.08`;
      const xExpr =
        modeIdx === 2 ? `(iw-iw/zoom)*on/${frames}` :
        modeIdx === 3 ? `(iw-iw/zoom)*(1-on/${frames})` :
        `iw/2-(iw/zoom/2)`;
      await run("ffmpeg", [
        "-y", "-loop", "1", "-i", localImages[i],
        "-vf", `scale=1920:1080:force_original_aspect_ratio=increase,crop=1920:1080,zoompan=z='${zExpr}':x='${xExpr}':y='ih/2-(ih/zoom/2)':d=${frames}:s=1920x1080:fps=30,format=yuv420p`,
        "-t", perImageSec.toFixed(3),
        "-an", "-c:v", "libx264", "-preset", "veryfast", "-crf", "21", "-g", "60", segPath,
      ]);
      segments.push(segPath);
    }

    const concatVidList = path.join(tmp, "video-list.txt");
    await fs.writeFile(concatVidList, segments.map((f) => `file '${f}'`).join("\n"));
    const silentVideo = path.join(tmp, "silent.mp4");
    await run("ffmpeg", ["-y", "-f", "concat", "-safe", "0", "-i", concatVidList, "-c", "copy", silentVideo]);

    // Música con ducking dinámico + mastering -16 LUFS / -1.5 dBTP
    const musicTrack = await curatedLibraryMusicProvider.getTrack({
      durationSeconds: totalDurationSec,
      style: "cinematic",
      topic: TOPIC,
      scriptText: script.chapters.map((c) => c.narration).join("\n"),
    });
    const musicLocal = path.join(tmp, `music.${musicTrack.extension || "mp3"}`);
    await fs.writeFile(musicLocal, musicTrack.audioBuffer);

    const mixedWav = path.join(tmp, "mixed.wav");
    await run("ffmpeg", [
      "-y", "-i", rawVoiceWav, "-stream_loop", "-1", "-i", musicLocal,
      "-filter_complex",
      `[1:a]volume=0.14,aformat=sample_rates=48000:channel_layouts=stereo[bg];[0:a]aformat=sample_rates=48000:channel_layouts=stereo[vox];[bg][vox]sidechaincompress=threshold=0.03:ratio=6:attack=40:release=450[duck];[vox][duck]amix=inputs=2:duration=first:dropout_transition=2[out]`,
      "-map", "[out]", "-ar", "48000", "-ac", "2", mixedWav,
    ]);

    const premasterMp4 = path.join(tmp, "premaster.mp4");
    await run("ffmpeg", [
      "-y", "-i", silentVideo, "-i", mixedWav,
      "-map", "0:v:0", "-map", "1:a:0",
      "-c:v", "copy", "-c:a", "aac", "-b:a", "192k", "-ar", "48000", "-ac", "2", "-shortest",
      premasterMp4,
    ]);

    const finalMp4 = path.join(OUT_DIR, "youtube-long-form-cinema-ultra.mp4");
    const masterResult = await masterAudioLoudness(premasterMp4, finalMp4, {
      faststart: true,
      truePeakMarginDb: 0.2,
      sampleRate: 48000,
    });
    const loudness = masterResult.after;
    timings.renderSec = Math.round((Date.now() - t0) / 1000);

    // Auditoría técnica real con ffprobe + upload a Supabase Storage
    const stat = await fs.stat(finalMp4);
    const { stdout: probeOut } = await run(ffprobeInstaller.path, [
      "-v", "error", "-show_entries", "format=duration,size:stream=codec_name,width,height,r_frame_rate", "-of", "json", finalMp4,
    ]);
    const probe = JSON.parse(probeOut);

    const mp4Key = `${PREFIX}/final/youtube-long-form-cinema-ultra.mp4`;
    const mp4Buf = await fs.readFile(finalMp4);
    await storageWrite(supabase, mp4Key, mp4Buf, "video/mp4");
    const { data: signedMp4 } = await supabase.storage.from(BUCKET).createSignedUrl(mp4Key, 7 * 86400);
    const { data: signedSrt } = await supabase.storage.from(BUCKET).createSignedUrl(`${PREFIX}/subtitles.srt`, 7 * 86400);
    const { data: signedThumb } = await supabase.storage.from(BUCKET).createSignedUrl(thumbKey, 7 * 86400);

    const ytPackage = {
      channel: CHANNEL,
      titles: script.titles,
      description: script.description,
      chapters: chapterTimestamps.map((c) => ({
        title: c.title,
        timestamp: `${String(Math.floor(c.startSec / 60)).padStart(2, "0")}:${String(Math.floor(c.startSec % 60)).padStart(2, "0")}`,
      })),
      tags: script.tags,
      sources: script.sources,
    };
    const report = {
      production: "A_youtube_long_form_cinema_ultra",
      topic: TOPIC,
      totalElapsedSec: Math.round((Date.now() - startedAt) / 1000),
      timings,
      ledger,
      hardCapUsd: HARD_CAP_USD,
      withinCap: ledger.totalUsd <= HARD_CAP_USD,
      bytes: stat.size,
      sizeMiB: +(stat.size / 1048576).toFixed(2),
      durationSeconds: +totalDurationSec.toFixed(2),
      heroClips: heroClips.length,
      heroBilledSeconds: totalHeroSec,
      imagesCount: localImages.length,
      loudness,
      probe,
      storagePath: mp4Key,
      signedUrl7d: signedMp4?.signedUrl ?? null,
      srtSignedUrl7d: signedSrt?.signedUrl ?? null,
      thumbnailSignedUrl7d: signedThumb?.signedUrl ?? null,
      youtubePackage: ytPackage,
    };
    await fs.writeFile(path.join(OUT_DIR, "audit-report.json"), JSON.stringify(report, null, 2));
    await fs.writeFile(path.join(OUT_DIR, "youtube-package.json"), JSON.stringify(ytPackage, null, 2));
    await storageWrite(supabase, `${PREFIX}/audit-report.json`, JSON.stringify(report, null, 2), "application/json");

    note("cinema_ultra_lf_report", {
      ok: true,
      durationMin: +(totalDurationSec / 60).toFixed(2),
      sizeMiB: report.sizeMiB,
      totalUsd: ledger.totalUsd,
      hardCapUsd: HARD_CAP_USD,
      lufs: loudness.integratedLufs,
      truePeak: loudness.truePeakDbtp,
      storagePath: mp4Key,
      elapsedMin: +(report.totalElapsedSec / 60).toFixed(2),
    });
    const _unused = storageExists;
    void _unused;
  } finally {
    await fs.rm(tmp, { recursive: true, force: true }).catch(() => undefined);
  }
}

main().catch((err) => {
  const msg = err instanceof Error ? err.message : String(err);
  console.log(`::error title=cinema_ultra_lf_error::${msg.replace(/[\r\n]+/g, " ").slice(0, 1500)}`);
  console.error("[cinema-ultra-lf] FAILED:", err);
  process.exit(1);
});
