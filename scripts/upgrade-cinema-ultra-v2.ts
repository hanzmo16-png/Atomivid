/**
 * ATOMIVID — Motor de mejora y render CINEMA ULTRA v2 (Long Form)
 *
 * Reutiliza el 100 % de los activos pagados existentes (voz Brian, 120 s hero IA,
 * 48 imágenes Recraft) y eleva el montaje al estándar comercial real CINEMA ULTRA:
 *   - >= 70 % de movimiento físico auténtico (video generativo IA + Pexels HD real).
 *   - Ninguna imagen fija sostenida > 7.0 s (estricto 4.5–6.5 s).
 *   - Audio nativo de Veo 3.1 Fast PRESERVADO y mezclado bajo la voz de Brian.
 *   - 4 pistas musicales reales distintas por arco narrativo con acrossfade y ducking.
 *   - Ampliación editorial dentro de los capítulos para Extraterrestres (24:30–25:30).
 *   - Auditoría real con `auditCinemaUltraDirection()` + `ffprobe` + hoja de contacto 4×3.
 *   - Cero URLs firmadas expuestas en informes ni logs.
 */
import "dotenv/config";
import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import ffprobeInstaller from "@ffprobe-installer/ffprobe";
import { createServiceClient } from "../src/lib/supabase/service";
import { MUSIC_MANIFEST } from "../src/lib/providers/music/manifest";
import { signMusicLibraryUrl } from "../src/lib/providers/music/storage";
import { realVoiceProviderFor } from "../src/lib/providers/voice/real";
import { splitNarrationIntoSafeChunks } from "../src/lib/video/long-form/timeline";
import { masterAudioLoudness } from "../src/lib/video/audio-master";
import {
  buildDurationTargetSpec,
  canAffordEditorialExpansion,
  evaluateStrictNarrationDuration,
} from "../src/lib/video/long-form/duration-target-guard";
import {
  auditCinemaUltraDirection,
  type TimelineShotRecord,
} from "../src/lib/video/long-form/cinema-ultra-direction";

const run = promisify(execFile);
const BUCKET = "videos";
const BRIAN_VOICE_ID = "nPczCjzI2devNBz1zQrb";
const ELEVENLABS_USD_PER_1K = Number(process.env.PRICING_ELEVENLABS_USD_PER_1K_CHARS || 0.2);

type TargetId = "long-form-a" | "extraterrestres-01";

const TARGET_CFG: Record<TargetId, {
  prefix: string;
  outFile: string;
  outDir: string;
  targetMinutes: number;
  toleranceSeconds: number;
  expandIfShort: boolean;
  priorSpendUsd: number;
  hardCapUsd: number;
  pexelsQueries: string[];
}> = {
  "long-form-a": {
    prefix: "cinema-ultra-cert/long-form-a",
    outFile: "youtube-long-form-cinema-ultra-v2.mp4",
    outDir: "cinema-ultra-lf-v2-artifacts",
    targetMinutes: 22.43,
    toleranceSeconds: 90,
    expandIfShort: false,
    priorSpendUsd: 23.56,
    hardCapUsd: 32.04,
    pexelsQueries: [
      "planet earth from space orbit",
      "volcano lava eruption aerial",
      "deep ocean underwater dark",
      "geology rock layers canyon",
      "desert dunes ancient ruins aerial",
      "abandoned city architecture",
      "asteroid meteor night sky stars",
      "ice glacier arctic aerial",
      "fossil excavation science laboratory",
      "tectonic mountains dramatic clouds",
      "milky way galaxy timelapse",
      "microscope laboratory scientist",
    ],
  },
  "extraterrestres-01": {
    prefix: "cinema-ultra-cert/extraterrestres-01",
    outFile: "extraterrestres-cinema-ultra-v2.mp4",
    outDir: "cinema-ultra-ext-v2-artifacts",
    targetMinutes: 25,
    toleranceSeconds: 30,
    expandIfShort: true,
    priorSpendUsd: 20.867,
    hardCapUsd: 26.0,
    pexelsQueries: [
      "deep space nebula stars galaxy",
      "planet earth space sunrise",
      "dna helix science laboratory",
      "futuristic technology laboratory",
      "mesopotamia ancient desert ruins",
      "egypt pyramids aerial sunset",
      "ancient maya temple jungle",
      "andes mountains machu picchu",
      "human eye macro closeup",
      "observatory telescope night sky",
      "prehistoric forest fog sunrise",
      "lightning storm dramatic sky",
    ],
  },
};

type ScriptChapter = {
  index: number;
  title: string;
  narration: string;
  visualPrompts?: string[];
};
type ScriptFile = {
  channel?: string;
  topic?: string;
  titles?: string[];
  description?: string;
  tags?: string[];
  sources?: string[];
  chapters: ScriptChapter[];
};

const note = (title: string, obj: unknown) => {
  console.log(`::notice title=${title}::${JSON.stringify(obj).replace(/[\r\n]+/g, " ").slice(0, 1800)}`);
};

async function storageReadJson<T>(sb: ReturnType<typeof createServiceClient>, key: string): Promise<T | null> {
  const { data, error } = await sb.storage.from(BUCKET).download(key);
  if (error || !data) return null;
  try { return JSON.parse(await data.text()) as T; } catch { return null; }
}

async function storageReadBuf(sb: ReturnType<typeof createServiceClient>, key: string): Promise<Buffer | null> {
  const { data, error } = await sb.storage.from(BUCKET).download(key);
  if (error || !data) return null;
  return Buffer.from(await data.arrayBuffer());
}

async function storageWrite(sb: ReturnType<typeof createServiceClient>, key: string, body: Buffer | string, contentType: string) {
  const { error } = await sb.storage.from(BUCKET).upload(key, body, { upsert: true, contentType });
  if (error) throw new Error(`Storage upload failed (${key}): ${error.message}`);
}

async function ffprobeDuration(filePath: string): Promise<number> {
  const { stdout } = await run(ffprobeInstaller.path, [
    "-v", "error", "-show_entries", "format=duration", "-of", "default=noprint_wrappers=1:nokey=1", filePath,
  ]);
  const n = Number(stdout.trim());
  return Number.isFinite(n) && n > 0 ? n : 0;
}

async function hasAudioStream(filePath: string): Promise<boolean> {
  const { stdout } = await run(ffprobeInstaller.path, [
    "-v", "error", "-select_streams", "a:0", "-show_entries", "stream=codec_type", "-of", "default=noprint_wrappers=1:nokey=1", filePath,
  ]).catch(() => ({ stdout: "" }));
  return stdout.trim() === "audio";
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
      cues.push(`${idx}\n${fmtSrtTime(seg.start + (c / numCues) * dur)} --> ${fmtSrtTime(seg.start + ((c + 1) / numCues) * dur)}\n${slice}\n`);
      idx += 1;
    }
  }
  return cues.join("\n");
}

async function expandChaptersInPlaceWithGemini(
  script: ScriptFile,
  additionalWordsNeeded: number,
): Promise<ScriptFile> {
  const key = process.env.GEMINI_API_KEY?.trim();
  if (!key) throw new Error("GEMINI_API_KEY faltante para ampliación editorial");
  const targetChapters = script.chapters.filter((c) => c.index >= 2 && c.index <= 9);
  const perChapterExtra = Math.ceil(additionalWordsNeeded / Math.max(1, targetChapters.length));

  const prompt = `Eres editor jefe de documentales cinematográficos de ciencia e historia en español latino.
Debes AMPLIAR editorialmente los capítulos 2 al 9 del siguiente guion sobre "${script.topic}".
NO agregues relleno, NO repitas ideas, NO inventes datos científicos ni anomalías genéticas.
Diferencia SIEMPRE hechos comprobados, hipótesis científicas y especulación.
Agrega aproximadamente ${perChapterExtra} palabras NUEVAS de profundo valor narrativo y científico a CADA capítulo del 2 al 9 (profundizando en evolución humana, genética, cromosoma 2, mitología sumeria/Anunnaki, relatos comparados, panspermia dirigida de Crick y Orgel, civilizaciones tecnológicas hipotéticas y objeciones científicas).
Mantén exactamente la voz sobria, misteriosa, elegante y natural del documental.

Devuelve ÚNICAMENTE JSON válido con la forma:
{ "expansions": [ { "index": 2, "addition": "texto narrado adicional que continúa naturalmente el capítulo..." }, ... ] }

Capítulos actuales:
${targetChapters.map((c) => `Capítulo ${c.index} (${c.title}):\n${c.narration.slice(-300)}`).join("\n\n")}`;

  const candidates = ["gemini-3.5-flash", "gemini-3.5-flash-lite", "gemini-3.6-flash"];
  let raw = "";
  let lastErr = "";
  for (const model of candidates) {
    const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${key}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        contents: [{ role: "user", parts: [{ text: prompt }] }],
        generationConfig: { responseMimeType: "application/json", temperature: 0.65, maxOutputTokens: 24576 },
      }),
    });
    if (!res.ok) {
      lastErr = `HTTP ${res.status} (${model})`;
      if (res.status === 404) continue;
      throw new Error(`Gemini expansion failed: ${lastErr}`);
    }
    const json = (await res.json()) as { candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }> };
    raw = json.candidates?.[0]?.content?.parts?.[0]?.text ?? "";
    if (raw.trim()) break;
  }
  if (!raw.trim()) throw new Error(`Gemini expansion empty: ${lastErr}`);
  const parsed = JSON.parse(raw) as { expansions?: Array<{ index: number; addition: string }> };
  const addMap = new Map<number, string>();
  for (const e of parsed.expansions ?? []) {
    if (typeof e.index === "number" && typeof e.addition === "string" && e.addition.trim().length > 40) {
      addMap.set(e.index, e.addition.trim());
    }
  }
  return {
    ...script,
    chapters: script.chapters.map((c) => ({
      ...c,
      narration: addMap.has(c.index) ? `${c.narration.trim()}\n\n${addMap.get(c.index)}` : c.narration,
    })),
  };
}

type PexelsCandidate = { id: number; url: string; duration: number };

async function fetchUniquePexelsClips(queries: string[], targetCount: number, tmpDir: string): Promise<Array<{ id: number; localPath: string; duration: number }>> {
  const apiKey = process.env.PEXELS_API_KEY?.trim();
  if (!apiKey) throw new Error("PEXELS_API_KEY faltante: se requiere para alcanzar >= 70% de movimiento real sin costo extra.");

  const seenIds = new Set<number>();
  const candidates: PexelsCandidate[] = [];

  for (const q of queries) {
    if (candidates.length >= targetCount + 25) break;
    const url = `https://api.pexels.com/videos/search?query=${encodeURIComponent(q)}&orientation=landscape&size=medium&per_page=20`;
    const res = await fetch(url, { headers: { Authorization: apiKey }, signal: AbortSignal.timeout(20_000) });
    if (!res.ok) continue;
    const data = (await res.json()) as {
      videos?: Array<{
        id: number;
        duration: number;
        video_files?: Array<{ link: string; width?: number; height?: number; file_type?: string }>;
      }>;
    };
    for (const v of data.videos ?? []) {
      if (seenIds.has(v.id)) continue;
      if (v.duration < 4) continue;
      const files = (v.video_files ?? [])
        .filter((f) => f.file_type === "video/mp4" && (f.width ?? 0) >= 1280 && (f.width ?? 0) >= (f.height ?? 0))
        .sort((a, b) => Math.abs((a.width ?? 1920) - 1920) - Math.abs((b.width ?? 1920) - 1920));
      if (!files[0]?.link) continue;
      seenIds.add(v.id);
      candidates.push({ id: v.id, url: files[0].link, duration: v.duration });
      if (candidates.length >= targetCount + 25) break;
    }
  }

  const downloaded: Array<{ id: number; localPath: string; duration: number }> = [];
  for (const c of candidates) {
    if (downloaded.length >= targetCount) break;
    try {
      const res = await fetch(c.url, { signal: AbortSignal.timeout(30_000) });
      if (!res.ok) continue;
      const buf = Buffer.from(await res.arrayBuffer());
      if (buf.length < 50_000) continue;
      const localPath = path.join(tmpDir, `px-${c.id}.mp4`);
      await fs.writeFile(localPath, buf);
      downloaded.push({ id: c.id, localPath, duration: Math.min(c.duration, 8) });
    } catch {
      // omitir clip fallido sin interrumpir el montaje
    }
  }
  return downloaded;
}

async function fetchArcMusicTracks(
  sb: ReturnType<typeof createServiceClient>,
  tmpDir: string,
): Promise<Array<{ id: string; localPath: string }>> {
  const desiredIds = [
    "elevenlabs-cinematic-1",
    "elevenlabs-tension-1",
    "elevenlabs-technology-1",
    "elevenlabs-reflective-1",
  ];
  const tracks: Array<{ id: string; localPath: string }> = [];
  for (const id of desiredIds) {
    const entry = MUSIC_MANIFEST.find((t) => t.id === id);
    if (!entry) continue;
    try {
      const signed = await signMusicLibraryUrl(sb, entry.storagePath);
      const res = await fetch(signed, { signal: AbortSignal.timeout(30_000) });
      if (!res.ok) continue;
      const buf = Buffer.from(await res.arrayBuffer());
      const ext = path.extname(entry.storagePath) || ".mp3";
      const localPath = path.join(tmpDir, `music-${id}${ext}`);
      await fs.writeFile(localPath, buf);
      tracks.push({ id, localPath });
      console.log(`[v2] Music track loaded: ${id}`);
    } catch (err) {
      console.warn(`[v2] Music track failed (${id}):`, err instanceof Error ? err.message : String(err));
    }
  }
  return tracks;
}

async function main() {
  const targetArg = (process.env.CU_V2_TARGET?.trim() || "long-form-a") as TargetId;
  const cfg = TARGET_CFG[targetArg];
  if (!cfg) throw new Error(`Unknown CU_V2_TARGET: ${targetArg}`);

  const startedAt = Date.now();
  const ledger = { geminiUsd: 0, voiceUsd: 0, pexelsUsd: 0, musicUsd: 0, incrementalUsd: 0 };
  const remainingCap = Math.max(0, cfg.hardCapUsd - cfg.priorSpendUsd);

  await fs.mkdir(cfg.outDir, { recursive: true });
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "cu-v2-"));
  const sb = createServiceClient();

  try {
    // 1. Cargar guion cacheado (y expandir dentro de capítulos si aplica)
    let script = await storageReadJson<ScriptFile>(sb, `${cfg.prefix}/script.json`);
    if (!script?.chapters?.length) throw new Error(`script.json faltante en ${cfg.prefix}`);

    const voice = realVoiceProviderFor(BRIAN_VOICE_ID);
    const loadVoiceAndMeasure = async (s: ScriptFile, voicePrefix: string) => {
      const files: string[] = [];
      const segs: Array<{ start: number; end: number; text: string }> = [];
      const chaptersTs: Array<{ title: string; startSec: number }> = [];
      let cursor = 0;
      for (const ch of s.chapters) {
        chaptersTs.push({ title: ch.title, startSec: cursor });
        const chunks = splitNarrationIntoSafeChunks(ch.narration.trim(), 2200);
        for (let ci = 0; ci < chunks.length; ci += 1) {
          const text = chunks[ci];
          const key = `${cfg.prefix}/${voicePrefix}/ch-${String(ch.index).padStart(2, "0")}-${ci}.mp3`;
          const localMp3 = path.join(tmp, `${voicePrefix}-${String(ch.index).padStart(2, "0")}-${ci}.mp3`);
          let buf = await storageReadBuf(sb, key);
          if (!buf) {
            const estUsd = Math.round((text.length / 1000) * ELEVENLABS_USD_PER_1K * 10000) / 10000;
            if (ledger.incrementalUsd + estUsd > remainingCap + 0.01) {
              throw new Error(`HARD_CAP_EXCEEDED en voz v2: $${(cfg.priorSpendUsd + ledger.incrementalUsd + estUsd).toFixed(3)} > $${cfg.hardCapUsd}`);
            }
            const r = await voice.synthesize(text, "es");
            buf = r.audioBuffer;
            await storageWrite(sb, key, buf, "audio/mpeg");
            ledger.voiceUsd = Math.round((ledger.voiceUsd + estUsd) * 10000) / 10000;
            ledger.incrementalUsd = Math.round((ledger.incrementalUsd + estUsd) * 10000) / 10000;
          }
          await fs.writeFile(localMp3, buf);
          const dur = await ffprobeDuration(localMp3);
          files.push(localMp3);
          segs.push({ start: cursor, end: cursor + dur, text });
          cursor += dur;
        }
      }
      const listPath = path.join(tmp, `${voicePrefix}-list.txt`);
      await fs.writeFile(listPath, files.map((f) => `file '${f}'`).join("\n"));
      const wavPath = path.join(tmp, `${voicePrefix}-full.wav`);
      await run("ffmpeg", ["-y", "-f", "concat", "-safe", "0", "-i", listPath, "-ar", "48000", "-ac", "2", wavPath]);
      return { wavPath, durationSec: await ffprobeDuration(wavPath), segs, chaptersTs };
    };

    let activeScript = script;
    const baseWords = script.chapters.reduce((a, c) => a + c.narration.split(/\s+/).filter(Boolean).length, 0);
    let voiceData = await loadVoiceAndMeasure(script, "voice");
    let voicePrefixUsed = "voice";

    if (cfg.expandIfShort) {
      const spec = buildDurationTargetSpec(cfg.targetMinutes, cfg.toleranceSeconds);
      const gate = evaluateStrictNarrationDuration({
        measuredSeconds: voiceData.durationSec,
        totalWords: baseWords,
        spec,
      });
      if (gate.status === "too_short") {
        const cachedExp = await storageReadJson<ScriptFile>(sb, `${cfg.prefix}/script-v2.json`);
        if (cachedExp) {
          activeScript = cachedExp;
        } else {
          const check = canAffordEditorialExpansion({
            additionalWords: gate.recommendedAdditionalWords,
            remainingBudgetUsd: remainingCap,
            elevenUsdPer1kChars: ELEVENLABS_USD_PER_1K,
          });
          if (!check.allowed) throw new Error(`EXPANSION_BUDGET_BLOCKED: ${check.reason}`);
          activeScript = await expandChaptersInPlaceWithGemini(script, gate.recommendedAdditionalWords);
          ledger.geminiUsd = 0.08;
          ledger.incrementalUsd = Math.round((ledger.incrementalUsd + 0.08) * 10000) / 10000;
          await storageWrite(sb, `${cfg.prefix}/script-v2.json`, JSON.stringify(activeScript, null, 2), "application/json");
        }
        voiceData = await loadVoiceAndMeasure(activeScript, "voice-v2");
        voicePrefixUsed = "voice-v2";
      }
    }

    const totalDurationSec = voiceData.durationSec;
    const srtContent = buildSrtFromSegments(voiceData.segs);
    await fs.writeFile(path.join(cfg.outDir, "subtitles-v2.srt"), srtContent, "utf8");
    await storageWrite(sb, `${cfg.prefix}/subtitles-v2.srt`, srtContent, "text/plain; charset=utf-8");

    // 2. Descargar clips hero IA ya pagados (y detectar audio nativo de Veo)
    const { data: clipList } = await sb.storage.from(BUCKET).list(`${cfg.prefix}/clips`, { limit: 50 });
    const heroAssets: Array<{ key: string; localPath: string; duration: number; hasAudio: boolean }> = [];
    for (const f of (clipList ?? []).filter((x) => x.name.endsWith(".mp4")).sort((a, b) => a.name.localeCompare(b.name))) {
      const buf = await storageReadBuf(sb, `${cfg.prefix}/clips/${f.name}`);
      if (!buf) continue;
      const localPath = path.join(tmp, `hero-${f.name}`);
      await fs.writeFile(localPath, buf);
      heroAssets.push({
        key: f.name,
        localPath,
        duration: await ffprobeDuration(localPath),
        hasAudio: await hasAudioStream(localPath),
      });
    }

    // 3. Descargar imágenes Recraft V4 ya pagadas
    const { data: imgList } = await sb.storage.from(BUCKET).list(`${cfg.prefix}/images`, { limit: 100 });
    const imgAssets: Array<{ key: string; localPath: string }> = [];
    for (const f of (imgList ?? []).filter((x) => /\.(png|jpg|jpeg|webp)$/i.test(x.name)).sort((a, b) => a.name.localeCompare(b.name))) {
      const buf = await storageReadBuf(sb, `${cfg.prefix}/images/${f.name}`);
      if (!buf) continue;
      const localPath = path.join(tmp, `img-${f.name}`);
      await fs.writeFile(localPath, buf);
      imgAssets.push({ key: f.name, localPath });
    }

    // 4. Descargar clips HD reales de Pexels ($0.00) para garantizar >= 70% de movimiento auténtico
    const heroTotalSec = heroAssets.reduce((a, c) => a + c.duration, 0);
    const maxImgTotalSec = imgAssets.length * 5.5; // cada imagen <= 5.5 s (estrictamente < 7.0 s)
    const targetStockSec = Math.max(120, totalDurationSec - heroTotalSec - maxImgTotalSec + 60);
    const targetPexelsCount = Math.min(200, Math.ceil(targetStockSec / 5.2));
    console.log(`[v2] Downloading ~${targetPexelsCount} unique Pexels HD clips ($0.00)...`);
    const pexelsClips = await fetchUniquePexelsClips(cfg.pexelsQueries, targetPexelsCount, tmp);
    console.log(`[v2] Downloaded ${pexelsClips.length} real HD Pexels clips.`);

    // 5. Construir línea de tiempo cinematográfica (>= 70% movimiento real, fotos <= 5.5s)
    const timeline: TimelineShotRecord[] = [];
    const segPaths: string[] = [];
    const veoAudioSegments: Array<{ localPath: string; startSec: number; duration: number }> = [];
    let cursor = 0;
    let hIdx = 0;
    let pIdx = 0;
    let iIdx = 0;
    const perImgSec = Math.min(5.5, Math.max(3.5, (totalDurationSec * 0.22) / Math.max(1, imgAssets.length)));

    // Intercalado dinámico: hero IA -> Pexels -> Pexels -> Pexels -> Imagen Recraft (<= 5.5s) -> ...
    let step = 0;
    while (cursor < totalDurationSec - 0.5) {
      const remaining = totalDurationSec - cursor;
      let kind: "ai_video" | "stock_video" | "still_image" = "stock_video";

      if (hIdx < heroAssets.length && (step < 2 || step % 14 === 0)) {
        kind = "ai_video";
      } else if (iIdx < imgAssets.length && step % 5 === 3) {
        kind = "still_image";
      } else if (pIdx < pexelsClips.length) {
        kind = "stock_video";
      } else if (iIdx < imgAssets.length) {
        kind = "still_image";
      } else if (hIdx < heroAssets.length) {
        kind = "ai_video";
      } else {
        // último recurso: reutilizar clip de Pexels con offset diferente (nunca congelar)
        kind = "stock_video";
      }

      const segPath = path.join(tmp, `seg-${String(step).padStart(4, "0")}.mp4`);

      if (kind === "ai_video") {
        const h = heroAssets[hIdx++];
        const dur = Math.min(h.duration, remaining);
        await run("ffmpeg", [
          "-y", "-i", h.localPath, "-t", dur.toFixed(3),
          "-vf", "scale=1920:1080:force_original_aspect_ratio=increase,crop=1920:1080,fps=30,format=yuv420p",
          "-an", "-c:v", "libx264", "-preset", "veryfast", "-crf", "20", "-g", "60", segPath,
        ]);
        if (h.hasAudio) {
          veoAudioSegments.push({ localPath: h.localPath, startSec: cursor, duration: dur });
        }
        timeline.push({ id: `ai-${hIdx}`, kind: "ai_video", durationSeconds: dur, assetKey: `clips/${h.key}`, hasNativeAudio: h.hasAudio });
        segPaths.push(segPath);
        cursor += dur;
      } else if (kind === "stock_video") {
        const p = pexelsClips[pIdx % pexelsClips.length];
        pIdx += 1;
        const dur = Math.min(Math.max(4.0, Math.min(p.duration, 6.2)), remaining);
        await run("ffmpeg", [
          "-y", "-i", p.localPath, "-t", dur.toFixed(3),
          "-vf", "scale=1920:1080:force_original_aspect_ratio=increase,crop=1920:1080,fps=30,format=yuv420p",
          "-an", "-c:v", "libx264", "-preset", "veryfast", "-crf", "21", "-g", "60", segPath,
        ]);
        timeline.push({ id: `px-${pIdx}`, kind: "stock_video", durationSeconds: dur, assetKey: `pexels/${p.id}` });
        segPaths.push(segPath);
        cursor += dur;
      } else {
        const im = imgAssets[iIdx++];
        const dur = Math.min(perImgSec, remaining);
        const frames = Math.max(30, Math.round(dur * 30));
        const mode = iIdx % 4;
        const zExpr = mode === 0 ? "min(zoom+0.0012,1.10)" : mode === 1 ? "if(eq(on,1),1.10,max(zoom-0.0012,1.0))" : "1.06";
        const xExpr = mode === 2 ? `(iw-iw/zoom)*on/${frames}` : mode === 3 ? `(iw-iw/zoom)*(1-on/${frames})` : "iw/2-(iw/zoom/2)";
        await run("ffmpeg", [
          "-y", "-loop", "1", "-i", im.localPath,
          "-vf", `scale=1920:1080:force_original_aspect_ratio=increase,crop=1920:1080,zoompan=z='${zExpr}':x='${xExpr}':y='ih/2-(ih/zoom/2)':d=${frames}:s=1920x1080:fps=30,format=yuv420p`,
          "-t", dur.toFixed(3),
          "-an", "-c:v", "libx264", "-preset", "veryfast", "-crf", "21", "-g", "60", segPath,
        ]);
        timeline.push({ id: `img-${iIdx}`, kind: "still_image", durationSeconds: dur, assetKey: `images/${im.key}` });
        segPaths.push(segPath);
        cursor += dur;
      }
      step += 1;
    }

    const concatList = path.join(tmp, "video-list.txt");
    await fs.writeFile(concatList, segPaths.map((f) => `file '${f}'`).join("\n"));
    const silentMp4 = path.join(tmp, "silent-v2.mp4");
    await run("ffmpeg", ["-y", "-f", "concat", "-safe", "0", "-i", concatList, "-c", "copy", silentMp4]);

    // 6. Música cinematográfica multi-pista (4 pistas distintas con acrossfade) + audio nativo Veo + ducking
    const arcTracks = await fetchArcMusicTracks(sb, tmp);
    const musicBedWav = path.join(tmp, "music-bed.wav");
    if (arcTracks.length >= 2) {
      const segDur = totalDurationSec / arcTracks.length + 4;
      const normed: string[] = [];
      for (let m = 0; m < arcTracks.length; m += 1) {
        const out = path.join(tmp, `m-norm-${m}.wav`);
        await run("ffmpeg", ["-y", "-stream_loop", "-1", "-i", arcTracks[m].localPath, "-t", segDur.toFixed(2), "-ar", "48000", "-ac", "2", out]);
        normed.push(out);
      }
      const args: string[] = ["-y"];
      normed.forEach((f) => args.push("-i", f));
      const filters: string[] = [];
      let prev = "[0:a]";
      for (let m = 1; m < normed.length; m += 1) {
        const label = m === normed.length - 1 ? "[mout]" : `[mx${m}]`;
        filters.push(`${prev}[${m}:a]acrossfade=d=3:c1=tri:c2=tri${label}`);
        prev = label;
      }
      args.push("-filter_complex", filters.join(";"), "-map", "[mout]", "-t", totalDurationSec.toFixed(2), "-ar", "48000", "-ac", "2", musicBedWav);
      await run("ffmpeg", args);
    } else if (arcTracks.length === 1) {
      await run("ffmpeg", ["-y", "-stream_loop", "-1", "-i", arcTracks[0].localPath, "-t", totalDurationSec.toFixed(2), "-ar", "48000", "-ac", "2", musicBedWav]);
    } else {
      throw new Error("No se pudieron descargar pistas musicales de music-library");
    }

    // Mezclar voz Brian + música ducked + pistas ambientales nativas de Veo (si existen)
    const mixArgs = ["-y", "-i", voiceData.wavPath, "-i", musicBedWav];
    const mixFilters = [
      "[0:a]aformat=sample_rates=48000:channel_layouts=stereo[vox]",
      "[1:a]volume=0.14,aformat=sample_rates=48000:channel_layouts=stereo[bg]",
      "[bg][vox]sidechaincompress=threshold=0.03:ratio=6:attack=40:release=450[duck]",
    ];
    let inputsToMix = "[vox][duck]";
    let mixCount = 2;
    for (let v = 0; v < veoAudioSegments.length; v += 1) {
      const seg = veoAudioSegments[v];
      const inputIdx = 2 + v;
      const delayMs = Math.max(0, Math.round(seg.startSec * 1000));
      mixArgs.push("-i", seg.localPath);
      mixFilters.push(
        `[${inputIdx}:a]atrim=0:${seg.duration.toFixed(3)},volume=0.22,aformat=sample_rates=48000:channel_layouts=stereo,adelay=${delayMs}|${delayMs}[va${v}]`,
      );
      inputsToMix += `[va${v}]`;
      mixCount += 1;
    }
    mixFilters.push(`${inputsToMix}amix=inputs=${mixCount}:duration=first:dropout_transition=2:normalize=0[out]`);
    const mixedWav = path.join(tmp, "mixed-v2.wav");
    await run("ffmpeg", [...mixArgs, "-filter_complex", mixFilters.join(";"), "-map", "[out]", "-ar", "48000", "-ac", "2", mixedWav]);

    const premasterMp4 = path.join(tmp, "premaster-v2.mp4");
    await run("ffmpeg", [
      "-y", "-i", silentMp4, "-i", mixedWav,
      "-map", "0:v:0", "-map", "1:a:0",
      "-c:v", "copy", "-c:a", "aac", "-b:a", "192k", "-ar", "48000", "-ac", "2", "-shortest",
      premasterMp4,
    ]);

    const finalMp4 = path.join(cfg.outDir, cfg.outFile);
    const masterResult = await masterAudioLoudness(premasterMp4, finalMp4, {
      faststart: true,
      truePeakMarginDb: 0.2,
      sampleRate: 48000,
    });
    const loudness = masterResult.after;
    const finalDur = await ffprobeDuration(finalMp4);
    const stat = await fs.stat(finalMp4);

    // 7. Auditoría comercial REAL (dirección + duración + hoja de contacto 4×3)
    const directionAudit = auditCinemaUltraDirection({
      profile: "cinema_ultra",
      shots: timeline,
      uniqueMusicTracks: arcTracks.length,
      nativeAudioClipsPreserved: veoAudioSegments.length,
    });
    const durationGate = evaluateStrictNarrationDuration({
      measuredSeconds: finalDur,
      totalWords: activeScript.chapters.reduce((a, c) => a + c.narration.split(/\s+/).filter(Boolean).length, 0),
      spec: buildDurationTargetSpec(cfg.targetMinutes, cfg.toleranceSeconds),
    });

    const contactLocal = path.join(cfg.outDir, "contact-sheet-v2.jpg");
    const interval = Math.max(10, finalDur / 12);
    await run("ffmpeg", [
      "-y", "-i", finalMp4,
      "-vf", `fps=1/${interval.toFixed(2)},scale=480:270,tile=4x3:margin=6:padding=4:color=black`,
      "-frames:v", "1", "-q:v", "3", contactLocal,
    ]).catch(() => undefined);
    const contactBuf = await fs.readFile(contactLocal).catch(() => null);
    const contactKey = `${cfg.prefix}/contact-sheet-v2.jpg`;
    if (contactBuf) await storageWrite(sb, contactKey, contactBuf, "image/jpeg");

    const mp4Key = `${cfg.prefix}/final/${cfg.outFile}`;
    await storageWrite(sb, mp4Key, await fs.readFile(finalMp4), "video/mp4");

    const report = {
      target: targetArg,
      elapsedMin: +((Date.now() - startedAt) / 60000).toFixed(2),
      ledger,
      priorSpendUsd: cfg.priorSpendUsd,
      cumulativeUsd: +(cfg.priorSpendUsd + ledger.incrementalUsd).toFixed(4),
      hardCapUsd: cfg.hardCapUsd,
      sizeMiB: +(stat.size / 1048576).toFixed(2),
      durationSeconds: +finalDur.toFixed(2),
      durationMinutes: +(finalDur / 60).toFixed(2),
      loudness,
      voicePrefixUsed,
      musicTracksUsed: arcTracks.map((t) => t.id),
      veoNativeAudioMixed: veoAudioSegments.length,
      directionAudit,
      durationGate,
      storagePath: mp4Key,
      srtStoragePath: `${cfg.prefix}/subtitles-v2.srt`,
      contactSheetStoragePath: contactBuf ? contactKey : null,
      youtubePackage: {
        channel: activeScript.channel ?? "Crónicas y Misterios del Universo",
        titles: activeScript.titles ?? [activeScript.topic],
        description: activeScript.description ?? "",
        chapters: voiceData.chaptersTs.map((c) => ({
          title: c.title,
          timestamp: `${String(Math.floor(c.startSec / 60)).padStart(2, "0")}:${String(Math.floor(c.startSec % 60)).padStart(2, "0")}`,
        })),
        tags: activeScript.tags ?? [],
        sources: activeScript.sources ?? [],
      },
    };
    await fs.writeFile(path.join(cfg.outDir, "audit-report-v2.json"), JSON.stringify(report, null, 2));
    await storageWrite(sb, `${cfg.prefix}/audit-report-v2.json`, JSON.stringify(report, null, 2), "application/json");

    note("cu_v2_report", {
      target: targetArg,
      ok: directionAudit.commercialApproved && durationGate.status === "within_tolerance",
      durationMin: report.durationMinutes,
      durationStatus: durationGate.status,
      sizeMiB: report.sizeMiB,
      authenticMotionPct: directionAudit.metrics.authenticMotionPct,
      aiVideoPct: directionAudit.metrics.aiVideoPct,
      stockVideoPct: directionAudit.metrics.stockVideoPct,
      stillImagePct: directionAudit.metrics.stillImagePct,
      maxStillHoldSec: directionAudit.metrics.maxStillHoldSeconds,
      totalShots: directionAudit.metrics.totalShots,
      musicTracks: arcTracks.length,
      veoAudioMixed: veoAudioSegments.length,
      incrementalUsd: ledger.incrementalUsd,
      cumulativeUsd: report.cumulativeUsd,
      lufs: loudness.integratedLufs,
      truePeak: loudness.truePeakDbtp,
      issues: directionAudit.issues,
    });
  } finally {
    await fs.rm(tmp, { recursive: true, force: true }).catch(() => undefined);
  }
}

main().catch((err) => {
  const msg = err instanceof Error ? err.message : String(err);
  console.log(`::error title=cu_v2_error::${msg.replace(/[\r\n]+/g, " ").slice(0, 1500)}`);
  console.error("[cu-v2] FAILED:", err);
  process.exit(1);
});
