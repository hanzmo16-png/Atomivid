/**
 * ATOMIVID — Producción real CINEMA ULTRA — Documental Comercial YouTube #1
 *
 * Canal: Crónicas y Misterios del Universo
 * Título: «¿Y si los extraterrestres diseñaron a la humanidad?»
 * Duración objetivo: 25 minutos (tolerancia 24:30–25:30 min).
 * Formato: 16:9 horizontal, 1920x1080, 30 fps, español latino.
 * Voz confirmada por Hans (2026-12-30): Brian (nPczCjzI2devNBz1zQrb).
 *
 * SEGURIDAD:
 * - NO ejecuta ninguna llamada pagada si `EXTRATER_EXECUTE !== "true"`.
 * - Prefijo aislado en Supabase Storage: `cinema-ultra-cert/extraterrestres-01/`.
 *   No sobrescribe ni toca `cinema-ultra-cert/long-form-a/` (Producción A).
 * - Caché idempotente por guion, chunk de voz, clip de video e imagen.
 * - Comprobación estricta del techo `EXTRATER_HARD_CAP_USD` ANTES de cada llamada pagada.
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
import { masterAudioLoudness } from "../src/lib/video/audio-master";
import {
  buildDurationTargetSpec,
  canAffordEditorialExpansion,
  evaluateStrictNarrationDuration,
} from "../src/lib/video/long-form/duration-target-guard";
import type { WordTiming } from "../src/lib/providers/types";

const run = promisify(execFile);
const BUCKET = "videos";
const PREFIX = process.env.EXTRATER_PREFIX?.trim() || "cinema-ultra-cert/extraterrestres-01";
const OUT_DIR = process.env.EXTRATER_OUT_DIR?.trim() || "cinema-ultra-extraterrestres-artifacts";
const EXECUTE = process.env.EXTRATER_EXECUTE === "true";
const HARD_CAP_USD = Number(process.env.EXTRATER_HARD_CAP_USD || 26.0);
const HERO_MODE = process.env.EXTRATER_HERO_MODE === "100s" ? "100s" : "120s";
const BRIAN_VOICE_ID = "nPczCjzI2devNBz1zQrb";
const ELEVENLABS_USD_PER_1K = Number(process.env.PRICING_ELEVENLABS_USD_PER_1K_CHARS || 0.2);

const CHANNEL = "Crónicas y Misterios del Universo";
const MAIN_TITLE = "¿Y si los extraterrestres diseñaron a la humanidad?";
const ALT_TITLES = [
  "¿Somos el experimento de una civilización extraterrestre?",
  "El misterio de nuestro origen: ¿alguien intervino en la evolución humana?",
];

type HeroShot = {
  id: string;
  model: "veo3.1_fast" | "gen4.5";
  billedDurationSeconds: number;
  estimatedCostUsd: number;
  audio: boolean;
  chapterIndex: number;
};

/**
 * Plan hero de video generativo 100% compatible con RUNWAY_MODEL_SPECS:
 * - veo3.1_fast: solo 4 | 6 | 8 s ($0.15/s vía Runway).
 * - gen4.5: hasta 10 s ($0.12/s vía Runway).
 *
 * Modo 100s (proporcional a 25 min): 50 s Veo ($7.50) + 50 s Gen-4.5 ($6.00) = $13.50.
 * Modo 120s (completo):               60 s Veo ($9.00) + 60 s Gen-4.5 ($7.20) = $16.20.
 */
function buildHeroPlan(mode: "100s" | "120s"): HeroShot[] {
  if (mode === "120s") {
    return [
      { id: "v-01-hook", model: "veo3.1_fast", billedDurationSeconds: 8, estimatedCostUsd: 1.2, audio: true, chapterIndex: 1 },
      { id: "r-01-hook", model: "gen4.5", billedDurationSeconds: 10, estimatedCostUsd: 1.2, audio: false, chapterIndex: 1 },
      { id: "v-02-evo", model: "veo3.1_fast", billedDurationSeconds: 8, estimatedCostUsd: 1.2, audio: true, chapterIndex: 2 },
      { id: "r-02-sumer", model: "gen4.5", billedDurationSeconds: 10, estimatedCostUsd: 1.2, audio: false, chapterIndex: 3 },
      { id: "v-03-gods", model: "veo3.1_fast", billedDurationSeconds: 6, estimatedCostUsd: 0.9, audio: true, chapterIndex: 4 },
      { id: "r-03-dna", model: "gen4.5", billedDurationSeconds: 10, estimatedCostUsd: 1.2, audio: false, chapterIndex: 5 },
      { id: "v-04-eng1", model: "veo3.1_fast", billedDurationSeconds: 8, estimatedCostUsd: 1.2, audio: true, chapterIndex: 6 },
      { id: "r-04-eng2", model: "gen4.5", billedDurationSeconds: 10, estimatedCostUsd: 1.2, audio: false, chapterIndex: 6 },
      { id: "v-05-pansp", model: "veo3.1_fast", billedDurationSeconds: 8, estimatedCostUsd: 1.2, audio: true, chapterIndex: 7 },
      { id: "r-05-why", model: "gen4.5", billedDurationSeconds: 10, estimatedCostUsd: 1.2, audio: false, chapterIndex: 8 },
      { id: "v-06-sci", model: "veo3.1_fast", billedDurationSeconds: 8, estimatedCostUsd: 1.2, audio: true, chapterIndex: 9 },
      { id: "v-07-close", model: "veo3.1_fast", billedDurationSeconds: 8, estimatedCostUsd: 1.2, audio: true, chapterIndex: 10 },
      { id: "v-08-teaser", model: "veo3.1_fast", billedDurationSeconds: 6, estimatedCostUsd: 0.9, audio: true, chapterIndex: 10 },
      { id: "r-06-close", model: "gen4.5", billedDurationSeconds: 10, estimatedCostUsd: 1.2, audio: false, chapterIndex: 10 },
    ];
  }
  return [
    { id: "v-01-hook", model: "veo3.1_fast", billedDurationSeconds: 8, estimatedCostUsd: 1.2, audio: true, chapterIndex: 1 },
    { id: "r-01-hook", model: "gen4.5", billedDurationSeconds: 10, estimatedCostUsd: 1.2, audio: false, chapterIndex: 1 },
    { id: "v-02-evo", model: "veo3.1_fast", billedDurationSeconds: 8, estimatedCostUsd: 1.2, audio: true, chapterIndex: 2 },
    { id: "r-02-sumer", model: "gen4.5", billedDurationSeconds: 10, estimatedCostUsd: 1.2, audio: false, chapterIndex: 3 },
    { id: "v-03-gods", model: "veo3.1_fast", billedDurationSeconds: 6, estimatedCostUsd: 0.9, audio: true, chapterIndex: 4 },
    { id: "r-03-dna", model: "gen4.5", billedDurationSeconds: 10, estimatedCostUsd: 1.2, audio: false, chapterIndex: 5 },
    { id: "v-04-eng1", model: "veo3.1_fast", billedDurationSeconds: 8, estimatedCostUsd: 1.2, audio: true, chapterIndex: 6 },
    { id: "r-04-eng2", model: "gen4.5", billedDurationSeconds: 10, estimatedCostUsd: 1.2, audio: false, chapterIndex: 6 },
    { id: "v-05-pansp", model: "veo3.1_fast", billedDurationSeconds: 6, estimatedCostUsd: 0.9, audio: true, chapterIndex: 7 },
    { id: "v-06-why", model: "veo3.1_fast", billedDurationSeconds: 6, estimatedCostUsd: 0.9, audio: true, chapterIndex: 8 },
    { id: "v-07-close", model: "veo3.1_fast", billedDurationSeconds: 8, estimatedCostUsd: 1.2, audio: true, chapterIndex: 10 },
    { id: "r-05-close", model: "gen4.5", billedDurationSeconds: 10, estimatedCostUsd: 1.2, audio: false, chapterIndex: 10 },
  ];
}

type Chapter = {
  index: number;
  timeRange: string;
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

  const prompt = `Eres guionista y director de documentales cinematográficos premium para YouTube en el canal "${CHANNEL}".
Escribe un guion documental completo, misterioso, elegante, inteligente y emocionalmente inquietante en ESPAÑOL LATINO (natural, sin anglicismos forzados, sin relleno, sin saludos convencionales) sobre:
"${MAIN_TITLE}"

DURACIÓN Y EXTENSIÓN:
- Objetivo: 25 minutos reales (tolerancia 24:30–25:30).
- Total aproximado: 3,300 a 3,600 palabras narradas distribuidas en EXACTAMENTE 10 capítulos con la estructura obligatoria:
  1. (00:00–01:30, ~210 palabras) "EL EXPERIMENTO" — Comienza directamente con este gancho (puedes pulir ritmo sin perder impacto):
     "¿Y si la humanidad fuera el resultado de un experimento iniciado hace cientos de miles de años? Imagina que una civilización millones de años más avanzada que nosotros hubiera llegado a la Tierra y decidido intervenir en la evolución de una especie primitiva. ¿Cómo podríamos descubrirlo? ¿Dónde habría quedado registrada esa intervención? Y, más inquietante todavía... ¿Qué pasaría si ese experimento aún no hubiera terminado?"
  2. (01:30–04:00, ~350 palabras) "EL ORIGEN DE NUESTRA INTELIGENCIA" — Evolución humana, desarrollo cerebral, lenguaje, pensamiento abstracto, conciencia, capacidad tecnológica. Explica correctamente los conocimientos científicos actuales.
  3. (04:00–07:00, ~420 palabras) "LOS ANUNNAKI" — Civilización sumeria, mitología mesopotámica, relatos antiguos de creación, interpretaciones modernas sobre visitantes extraterrestres. Distingue traducciones académicas de especulación.
  4. (07:00–10:00, ~420 palabras) "LOS DIOSES QUE DESCENDIERON DEL CIELO" — Relatos de Mesopotamia, Egipto, India, Mesoamérica y civilizaciones andinas. Analiza semejanzas y diferencias sin presentarlos como prueba de contacto extraterrestre.
  5. (10:00–13:00, ~420 palabras) "EL CÓDIGO DE LA VIDA" — ADN humano, genética evolutiva, cromosoma 2, herencia genética, similitudes con otros primates, cómo se investigaría una intervención genética hipotética. No inventes anomalías genéticas.
  6. (13:00–16:00, ~420 palabras) "LOS INGENIEROS DE LA HUMANIDAD" — Escenario hipotético de una civilización capaz de modificar organismos: tecnología, motivaciones, por qué la Tierra, cómo detectar la intervención. Escenas monumentales y espectaculares.
  7. (16:00–19:00, ~420 palabras) "LA PANSPERMIA DIRIGIDA" — Propuestas de Francis Crick y Leslie Orgel y su contexto científico. Diferencia claramente siembra microbiana deliberada de modificación posterior de humanos.
  8. (19:00–22:00, ~420 palabras) "¿PARA QUÉ NOS HABRÍAN CREADO?" — Escenarios especulativos: investigación científica, preservación, experimento evolutivo, desarrollo de inteligencia, colonización futura, observación, creación de otra civilización tecnológica. Progresión emocional creciente.
  9. (22:00–24:00, ~280 palabras) "LO QUE DICE LA CIENCIA" — Objeciones científicas principales, evidencia de la evolución natural, reconocer que no existe evidencia científica aceptada de diseño extraterrestre, manteniendo preguntas legítimas.
  10. (24:00–25:00, ~170 palabras) "¿Y SI TODAVÍA NOS OBSERVAN?" — Cierre reflexivo inspirado en: "Quizá nunca encontremos una nave enterrada bajo la arena... Si nosotros somos capaces de hacerlo, ¿por qué otra civilización no habría podido intentarlo antes? ¿Seguiremos formando parte de su experimento?" + puente directo al próximo episodio: "¿Y si la humanidad ya fue destruida seis veces?" + identidad del canal y llamada breve y natural a suscribirse.

REGLAS DE CALIDAD:
- Evita excesos de preguntas consecutivas, repeticiones, frases robóticas o errores gramaticales.
- Sin acotaciones ni encabezados entre corchetes dentro de "narration".
- Cada capítulo incluye:
  - "index": 1..10
  - "timeRange": rango exacto
  - "title": título del capítulo
  - "narration": texto narrado en español latino
  - "visualPrompts": exactamente 5 prompts en INGLÉS (48–50 en total), fotorrealistas, 16:9 widescreen, estilo cine documental IMAX, sin texto ni marcas de agua, estéticamente consistentes pero con gran variedad conceptual (espacio profundo, naves monumentales, Tierra primitiva, laboratorios futuristas, ADN humano, homínidos, Mesopotamia, templos andinos/egipcios/mesoamericanos, tecnología extraterrestre, ojos humanos).
  - "heroPrompt": 1 prompt en INGLÉS con acción física continua real para video generativo (sin texto, sin caras deformables).
- Incluye "titles": ["${MAIN_TITLE}", "${ALT_TITLES[0]}", "${ALT_TITLES[1]}"], "description" (SEO en español), "tags" (14 etiquetas), "sources" (mínimo 6 fuentes reales verificables como Crick & Orgel 1973 sobre panspermia dirigida, estudios del cromosoma 2 humano, textos académicos sumerios, evolución de Homo sapiens), "thumbnailPrompt" (1 prompt épico 16:9 en inglés sin texto).

Devuelve ÚNICAMENTE JSON válido con esta estructura exacta:
{
  "channel": "${CHANNEL}",
  "topic": "${MAIN_TITLE}",
  "titles": ["...", "...", "..."],
  "description": "...",
  "tags": ["..."],
  "sources": ["..."],
  "thumbnailPrompt": "...",
  "chapters": [
    { "index": 1, "timeRange": "00:00–01:30", "title": "...", "narration": "...", "visualPrompts": ["...", "...", "...", "...", "..."], "heroPrompt": "..." }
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
  if (!Array.isArray(parsed.chapters) || parsed.chapters.length !== 10) {
    throw new Error(`Guion Gemini incompleto: ${parsed.chapters?.length ?? 0} capítulos (se esperaban 10)`);
  }
  return parsed;
}

async function main() {
  const heroShots = buildHeroPlan(HERO_MODE);
  const heroVideoUsd = Math.round(heroShots.reduce((a, s) => a + s.estimatedCostUsd, 0) * 100) / 100;
  if (!EXECUTE) {
    console.log(JSON.stringify({
      dryRun: true,
      title: MAIN_TITLE,
      channel: CHANNEL,
      voice: { name: "Brian", id: BRIAN_VOICE_ID },
      heroMode: HERO_MODE,
      heroClips: heroShots.length,
      heroVideoSeconds: heroShots.reduce((a, s) => a + s.billedDurationSeconds, 0),
      heroVideoUsd,
      estimatedImagesUsd: 1.96,
      estimatedVoiceUsd: 4.7,
      estimatedGeminiUsd: 0.2,
      hardCapUsd: HARD_CAP_USD,
      prefix: PREFIX,
      message: "Dry-run seguro: define EXTRATER_EXECUTE=true tras confirmación presupuestaria de Hans.",
    }, null, 2));
    return;
  }

  const startedAt = Date.now();
  const timings: Record<string, number> = {};
  const ledger = { geminiUsd: 0, voiceUsd: 0, videoUsd: 0, imagesUsd: 0, totalUsd: 0 };
  const checkCap = (addUsd: number, label: string) => {
    const projected = Math.round((ledger.totalUsd + addUsd) * 10000) / 10000;
    if (projected > HARD_CAP_USD + 1e-4) {
      throw new Error(`HARD_CAP_EXCEEDED [${label}]: proyectado $${projected.toFixed(4)} > tope $${HARD_CAP_USD.toFixed(2)}`);
    }
  };

  await fs.mkdir(OUT_DIR, { recursive: true });
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "cu-ext-"));
  const supabase = createServiceClient();

  try {
    // 0. Preflight real de saldos inmediatamente antes del primer gasto (fail-closed)
    const rwKey = process.env.RUNWAY_API_KEY?.trim();
    const elKey = process.env.ELEVENLABS_API_KEY?.trim();
    let runwayCredits: number | null = null;
    let runwayUsd: number | null = null;
    let elevenRemainingChars: number | null = null;
    if (rwKey) {
      const rwRes = await fetch("https://api.dev.runwayml.com/v1/organization", {
        headers: { Authorization: `Bearer ${rwKey}`, "X-Runway-Version": "2024-11-06" },
      });
      if (rwRes.ok) {
        const rwJson = (await rwRes.json()) as { creditBalance?: number };
        runwayCredits = typeof rwJson.creditBalance === "number" ? rwJson.creditBalance : null;
        runwayUsd = runwayCredits !== null ? Math.round(runwayCredits) / 100 : null;
      }
    }
    if (elKey) {
      const elRes = await fetch("https://api.elevenlabs.io/v1/user/subscription", {
        headers: { "xi-api-key": elKey },
      });
      if (elRes.ok) {
        const elJson = (await elRes.json()) as { character_limit?: number; character_count?: number };
        if (typeof elJson.character_limit === "number" && typeof elJson.character_count === "number") {
          elevenRemainingChars = Math.max(0, elJson.character_limit - elJson.character_count);
        }
      }
    }
    note("extraterrestres_preflight", {
      runwayCredits,
      runwayUsd,
      neededRunwayUsd: heroVideoUsd,
      elevenRemainingChars,
      hardCapUsd: HARD_CAP_USD,
      heroMode: HERO_MODE,
    });
    if (runwayUsd !== null && runwayUsd + 0.01 < heroVideoUsd) {
      let cachedClips = 0;
      for (const shot of heroShots) {
        if (await storageReadBuffer(supabase, `${PREFIX}/clips/${shot.id}.mp4`)) cachedClips += 1;
      }
      if (cachedClips < heroShots.length) {
        throw new Error(`RUNWAY_BALANCE_INSUFFICIENT: saldo Runway $${runwayUsd.toFixed(2)} < requerido $${heroVideoUsd.toFixed(2)} (${cachedClips}/${heroShots.length} clips cacheados). Sin recarga ni degradación silenciosa.`);
      }
    }

    // 1. Guion + empaquetado YouTube (Gemini 3.5 Flash, cacheado)
    let t0 = Date.now();
    const scriptKey = `${PREFIX}/script.json`;
    let script = await storageReadJson<ScriptPackage>(supabase, scriptKey);
    if (!script) {
      checkCap(0.25, "gemini-script");
      console.log("[1/5] Generating 25-min documentary script with Gemini...");
      script = await generateScriptWithGemini();
      ledger.geminiUsd = 0.2;
      ledger.totalUsd += 0.2;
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
          console.log(`[2/5] Synthesizing Brian voice ch ${ch.index}.${ci} (${text.length} chars, ~$${estUsd.toFixed(4)})...`);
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

    // Control B + C: duración real medida con ffprobe + presupuesto disponible para ampliación editorial
    const voiceGate = evaluateStrictNarrationDuration({
      measuredSeconds: totalDurationSec,
      totalWords,
      spec: buildDurationTargetSpec(25, 30),
    });
    const expansionBudget = voiceGate.status === "too_short"
      ? canAffordEditorialExpansion({
          additionalWords: voiceGate.recommendedAdditionalWords,
          remainingBudgetUsd: Math.max(0, HARD_CAP_USD - ledger.totalUsd),
          elevenUsdPer1kChars: ELEVENLABS_USD_PER_1K,
        })
      : { allowed: true, estimatedUsd: 0, reason: "Duración dentro de tolerancia." };
    note("extraterrestres_duration_gate", {
      stage: "after_voice",
      measuredSec: +totalDurationSec.toFixed(1),
      measuredMin: +(totalDurationSec / 60).toFixed(2),
      observedWpm: voiceGate.observedWordsPerMinute,
      status: voiceGate.status,
      recommendedAdditionalWords: voiceGate.recommendedAdditionalWords,
      expansionBudget,
    });

    // 3. Video generativo hero (Veo 3.1 Fast en 4/6/8 s + Runway Gen-4.5 en 10 s)
    t0 = Date.now();
    const heroClips: Array<{ localPath: string; model: string; billedSec: number }> = [];
    for (let i = 0; i < heroShots.length; i += 1) {
      const shot = heroShots[i];
      const ch = script.chapters[Math.min(script.chapters.length - 1, Math.max(0, shot.chapterIndex - 1))];
      const clipKey = `${PREFIX}/clips/${shot.id}.mp4`;
      const localClip = path.join(tmp, `${shot.id}.mp4`);
      let buf = await storageReadBuffer(supabase, clipKey);
      if (!buf) {
        checkCap(shot.estimatedCostUsd, `video-${shot.id}`);
        const promptBase = ch.heroPrompt || ch.visualPrompts[0];
        const promptText = `${promptBase} Epic 35mm IMAX documentary footage, monumental scale, natural physical motion, photorealistic cinematic lighting, widescreen 16:9.`.slice(0, 950);
        console.log(`[3/5] Generating hero clip ${i + 1}/${heroShots.length} (${shot.model} ${shot.billedDurationSeconds}s, ~$${shot.estimatedCostUsd.toFixed(2)})...`);
        const asset = await runwayVideoProvider.generateVideo({
          model: shot.model,
          durationSeconds: shot.billedDurationSeconds,
          audio: shot.audio,
          aspectRatio: "16:9",
          prompt: promptText,
          negativePrompt: "text, watermark, logo, cartoon, deformed faces, static photo, anime",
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
    console.log(`Hero video ready: ${heroClips.length} clips, $${ledger.videoUsd.toFixed(4)}`);

    // 4. Imágenes cinematográficas 16:9 Recraft V4 Standard (48 + miniatura)
    t0 = Date.now();
    const imagePrompts = script.chapters.flatMap((c) => c.visualPrompts.slice(0, 5)).slice(0, 48);
    const localImages: string[] = [];
    for (let i = 0; i < imagePrompts.length; i += 1) {
      const imgKey = `${PREFIX}/images/img-${String(i).padStart(2, "0")}.png`;
      const localImg = path.join(tmp, `img-${String(i).padStart(2, "0")}.png`);
      let buf = await storageReadBuffer(supabase, imgKey);
      if (!buf) {
        checkCap(0.04, `image-${i}`);
        console.log(`[4/5] Generating Recraft V4 16:9 image ${i + 1}/${imagePrompts.length} ($0.04)...`);
        const asset = await recraftImageProvider.generateImage({
          prompt: `${imagePrompts[i]} Photorealistic cinematic documentary still, 16:9 widescreen, dramatic natural lighting, monumental scale, no text, no watermark.`.slice(0, 950),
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

    const thumbKey = `${PREFIX}/thumbnail.png`;
    const localThumb = path.join(OUT_DIR, "thumbnail.png");
    let thumbBuf = await storageReadBuffer(supabase, thumbKey);
    if (!thumbBuf) {
      checkCap(0.04, "thumbnail");
      const asset = await recraftImageProvider.generateImage({
        prompt: `${script.thumbnailPrompt} Epic high-contrast YouTube documentary thumbnail, cinematic mysterious lighting, zero text, no letters, no watermark.`.slice(0, 950),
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

    // 5. Ensamblaje FFmpeg 1920x1080 + ducking musical + mastering MP4 (-16 LUFS / -1.5 dBTP)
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

    const musicTrack = await curatedLibraryMusicProvider.getTrack({
      durationSeconds: totalDurationSec,
      style: "cinematic",
      topic: MAIN_TITLE,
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

    const finalMp4 = path.join(OUT_DIR, "extraterrestres-cinema-ultra.mp4");
    const masterResult = await masterAudioLoudness(premasterMp4, finalMp4, {
      faststart: true,
      truePeakMarginDb: 0.2,
      sampleRate: 48000,
    });
    const loudness = masterResult.after;
    timings.renderSec = Math.round((Date.now() - t0) / 1000);

    const stat = await fs.stat(finalMp4);
    const { stdout: probeOut } = await run(ffprobeInstaller.path, [
      "-v", "error", "-show_entries", "format=duration,size:stream=codec_name,width,height,r_frame_rate", "-of", "json", finalMp4,
    ]);
    const probe = JSON.parse(probeOut);

    const finalDurationSec = await ffprobeDuration(finalMp4);
    const durationSpec = buildDurationTargetSpec(25, 30); // 24:30–25:30 exacto
    const durationGate = evaluateStrictNarrationDuration({
      measuredSeconds: finalDurationSec,
      totalWords,
      spec: durationSpec,
    });

    // Hoja de contacto real 4x3 (12 muestras repartidas a lo largo de todo el documental)
    const contactSheetLocal = path.join(OUT_DIR, "contact-sheet.jpg");
    const sampleInterval = Math.max(10, finalDurationSec / 12);
    await run("ffmpeg", [
      "-y", "-i", finalMp4,
      "-vf", `fps=1/${sampleInterval.toFixed(2)},scale=480:270,tile=4x3:margin=6:padding=4:color=black`,
      "-frames:v", "1", "-q:v", "3",
      contactSheetLocal,
    ]).catch(() => undefined);
    const contactSheetKey = `${PREFIX}/contact-sheet.jpg`;
    const contactBuf = await fs.readFile(contactSheetLocal).catch(() => null);
    if (contactBuf) {
      await storageWrite(supabase, contactSheetKey, contactBuf, "image/jpeg");
    }

    const mp4Key = `${PREFIX}/final/extraterrestres-cinema-ultra.mp4`;
    const mp4Buf = await fs.readFile(finalMp4);
    await storageWrite(supabase, mp4Key, mp4Buf, "video/mp4");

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
      nextEpisodeTeaser: "¿Y si la humanidad ya fue destruida seis veces?",
    };

    const report = {
      production: "extraterrestres_01_cinema_ultra",
      topic: MAIN_TITLE,
      voice: { name: "Brian", id: BRIAN_VOICE_ID },
      heroMode: HERO_MODE,
      totalElapsedSec: Math.round((Date.now() - startedAt) / 1000),
      timings,
      ledger,
      hardCapUsd: HARD_CAP_USD,
      withinCap: ledger.totalUsd <= HARD_CAP_USD,
      bytes: stat.size,
      sizeMiB: +(stat.size / 1048576).toFixed(2),
      durationSeconds: +finalDurationSec.toFixed(2),
      durationMinutes: +(finalDurationSec / 60).toFixed(2),
      withinDurationTolerance: durationGate.status === "within_tolerance",
      durationGate,
      heroClips: heroClips.length,
      heroBilledSeconds: totalHeroSec,
      imagesCount: localImages.length,
      loudness,
      probe,
      storagePath: mp4Key,
      srtStoragePath: `${PREFIX}/subtitles.srt`,
      thumbnailStoragePath: thumbKey,
      contactSheetStoragePath: contactBuf ? contactSheetKey : null,
      youtubePackage: ytPackage,
    };

    await fs.writeFile(path.join(OUT_DIR, "audit-report.json"), JSON.stringify(report, null, 2));
    await fs.writeFile(path.join(OUT_DIR, "youtube-package.json"), JSON.stringify(ytPackage, null, 2));
    await storageWrite(supabase, `${PREFIX}/audit-report.json`, JSON.stringify(report, null, 2), "application/json");

    note("extraterrestres_report", {
      ok: durationGate.status === "within_tolerance",
      durationMin: report.durationMinutes,
      durationStatus: durationGate.status,
      recommendedAdditionalWords: durationGate.recommendedAdditionalWords,
      sizeMiB: report.sizeMiB,
      totalUsd: ledger.totalUsd,
      hardCapUsd: HARD_CAP_USD,
      lufs: loudness.integratedLufs,
      truePeak: loudness.truePeakDbtp,
      storagePath: mp4Key,
      contactSheetStoragePath: contactBuf ? contactSheetKey : null,
      elapsedMin: +(report.totalElapsedSec / 60).toFixed(2),
    });

    if (durationGate.status !== "within_tolerance" && process.env.ALLOW_SHORT_ARCHIVE !== "true") {
      throw new Error(`DURATION_OUT_OF_TOLERANCE: ${report.durationMinutes} min (${durationGate.status}); faltan ~${durationGate.recommendedAdditionalWords} palabras para 24:30–25:30.`);
    }
  } finally {
    await fs.rm(tmp, { recursive: true, force: true }).catch(() => undefined);
  }
}

main().catch((err) => {
  const msg = err instanceof Error ? err.message : String(err);
  console.log(`::error title=extraterrestres_error::${msg.replace(/[\r\n]+/g, " ").slice(0, 1500)}`);
  console.error("[extraterrestres] FAILED:", err);
  process.exit(1);
});
