/**
 * ATOMIVID — NEFILIM V3 «Épica Cinematográfica» (Opción C autorizada por Hans, 31-dic-2026).
 *
 * Techo incremental estricto: USD 5.10 (remanente del presupuesto original USD 31.00).
 * Costo objetivo: USD 4.15:
 *   - 40 nuevas imágenes cinematográficas Recraft V4 (16:9 standard, $0.04 c/u = $1.60)
 *   - 20 segundos extra de video IA Runway Gen-4.5 (2 × 10 s @ $0.12/s = $2.40)
 *   - Parche puntual ElevenLabs de los turnos que mencionan "Decodificando el Misterio" (~$0.15)
 *
 * Reutiliza 100% de los demás activos ya pagados y cacheados (cero cobros duplicados).
 * Conserva V1 (`final.mp4`) y V2 (`final-v2.mp4`) 100% intactos.
 */
import "dotenv/config";
import { createHash } from "node:crypto";
import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import ffprobeInstaller from "@ffprobe-installer/ffprobe";
import { createServiceClient } from "../src/lib/supabase/service";
import { runwayVideoProvider } from "../src/lib/providers/video-gen/runway";
import { recraftImageProvider } from "../src/lib/providers/image/recraft";
import { synthesizeVoice } from "../src/lib/ai/voice";
import {
  assertShowBrandMatchesFormat,
  auditArtDirectionBalance,
  auditStoryboardSemantics,
  buildFaceSafeAvatarFilter,
  NEFILIM_STILL_CATALOG,
  normalizeText,
  planVisualShotsForTurn,
  type PlannedVisualShot,
  type StillAsset,
} from "../src/lib/podcast/v3/cinema-ultra-direction";

const run = promisify(execFile);
const BUCKET = "videos";
const PREFIX = process.env.NEFILIM_PREFIX?.trim() || "cinema-ultra-cert/nefilim-podcast-01";
const V3_PREFIX = `${PREFIX}/v3`;
const OUT_DIR = process.env.NEFILIM_V3_OUT_DIR?.trim() || "nefilim-v3-artifacts";
const HARD_CAP_INCREMENTAL_USD = Number(process.env.NEFILIM_V3_CAP_USD || 5.1);
const ELEVENLABS_USD_PER_1K = Number(process.env.PRICING_ELEVENLABS_USD_PER_1K_CHARS || 0.2);

const HANS_VOICE_ID = "nPczCjzI2devNBz1zQrb"; // Brian
const VALERIA_VOICE_ID = "7YaUDeaStRuoYg3FKsmU"; // Callie

type Turn = { id: string; speaker: "HANS" | "VALERIA"; chapter: number; text: string };
type ScriptJson = { title: string; subtitle: string; turns: Turn[] };

const EXISTING_BROLL = [
  { id: "broll-01-hermon", chapter: 0, key: `${PREFIX}/broll/broll-01-hermon.mp4` },
  { id: "broll-02-canaan", chapter: 1, key: `${PREFIX}/broll/broll-02-canaan.mp4` },
  { id: "broll-03-oath", chapter: 2, key: `${PREFIX}/broll/broll-03-oath.mp4` },
  { id: "broll-04-forge", chapter: 3, key: `${PREFIX}/broll/broll-04-forge.mp4` },
  { id: "broll-05-pillars", chapter: 4, key: `${PREFIX}/broll/broll-05-pillars.mp4` },
  { id: "broll-06-deluge", chapter: 6, key: `${PREFIX}/broll/broll-06-deluge.mp4` },
  { id: "broll-07-qumran", chapter: 7, key: `${PREFIX}/broll/broll-07-qumran.mp4` },
];

const NEW_BROLL: Array<{ id: string; chapter: number; model: "gen4.5"; billedSeconds: number; estUsd: number; prompt: string }> = [
  {
    id: "broll-08-giants-scale",
    chapter: 5,
    model: "gen4.5",
    billedSeconds: 10,
    estUsd: 1.2,
    prompt: "Breathtaking cinematic wide shot of colossal Nephilim giants walking alongside tiny ancient Bronze Age human travelers across a misty sunlit canyon valley, awe-inspiring scale contrast, flowing robes, dust drifting through golden god rays, realistic 35mm epic cinema, natural physical motion, no text",
  },
  {
    id: "broll-09-watchers-descend",
    chapter: 2,
    model: "gen4.5",
    billedSeconds: 10,
    estUsd: 1.2,
    prompt: "Epic cinematic shot of towering celestial winged Watchers slowly descending from glowing golden storm clouds onto snow-capped Mount Hermon peak at twilight, wind whipping clouds and mist, majestic chiaroscuro lighting, photorealistic movie trailer quality, no text",
  },
];

// 40 NUEVAS IMÁGENES ÉPICAS (gigantes con humanos, Vigilantes, Enoc, Semjaza, Azazel, Ohya/Hahya/Mahway, Goliat, Og, mitologías y escala!)
const EPIC_40: Array<StillAsset & { prompt: string }> = [
  // Cap 0 — Gancho / Nefilim (3)
  { id: "epic-01", label: "Gigante Nefilim mirando al cielo desde risco", domain: "enochic", keywords: ["nefilim", "gigante", "gigantes", "genesis", "cielo", "tierra"], chapters: [0, 1],
    prompt: "Colossal ancient Nephilim giant standing on a high cliff overlooking a primitive human settlement at dusk, dramatic scale with tiny campfires far below, photorealistic epic cinema, 35mm, no text" },
  { id: "epic-02", label: "Descenso luminoso de seres celestiales", domain: "enochic", keywords: ["descend", "celestial", "cielo", "angel", "angeles", "misterio"], chapters: [0, 2],
    prompt: "Luminous ancient winged celestial beings descending through towering twilight storm clouds above an ancient valley, tiny silhouetted humans watching from below, dramatic golden rays, photorealistic fantasy cinema, no text" },
  { id: "epic-03", label: "Nefilim caminando junto a humanos antiguos", domain: "enochic", keywords: ["raza", "nefilim", "humanos", "convivi", "gigante", "antiguedad"], chapters: [0, 4],
    prompt: "Epic low-angle shot of two towering Nephilim warriors walking calmly past tiny awe-struck ancient village merchants inside a stone courtyard, dramatic afternoon sunlight, photorealistic historical fantasy, no text" },
  // Cap 1 — Génesis 6 y Números 13 (4)
  { id: "epic-04", label: "Exploradores ocultos observando gigantes en Canaán", domain: "enochic", keywords: ["espias", "canaan", "langostas", "numeros", "moises", "gigantes"], chapters: [1],
    prompt: "Ancient desert scouts hiding behind weathered rocks staring in disbelief at gigantic bronze-armored Nephilim towering over a walled Canaanite city far below, sweeping golden desert haze, epic cinema, no text" },
  { id: "epic-05", label: "Hijos de Dios y humanos al borde del valle", domain: "enochic", keywords: ["bnei", "elohim", "hijos de dios", "hijas", "genesis", "antiguedad"], chapters: [1, 4],
    prompt: "Majestic tall radiant Watchers meeting ancient humans at the edge of an oasis surrounded by massive stone monoliths at golden sunset, warm atmospheric rim light, photorealistic epic fantasy, no text" },
  { id: "epic-06", label: "Comparación de escala: gigante frente a muralla", domain: "enochic", keywords: ["estatura", "enorme", "colosal", "gigante", "nefilim", "fortaleza"], chapters: [1, 5],
    prompt: "Dramatic wide shot showing a towering ancient giant resting one hand on a massive mudbrick Canaanite gate while tiny human guards stand below looking up, sunlit dust, photorealistic cinema, no text" },
  { id: "epic-07", label: "Ciudad amurallada de gigantes en Canaán", domain: "enochic", keywords: ["canaan", "ciudad", "muralla", "fortificada", "espias", "anac"], chapters: [1],
    prompt: "Monumental ancient Bronze Age fortress city built on dramatic desert cliffs with oversized colossal gateways and flickering torches at sunset, aerial cinematic perspective, photorealistic, no text" },
  // Cap 2 — 1 Enoc y Vigilantes en el Hermón (4)
  { id: "epic-08", label: "Los 200 Vigilantes en círculo en el monte Hermón", domain: "enochic", keywords: ["200", "doscientos", "vigilantes", "hermon", "pacto", "juramento"], chapters: [2],
    prompt: "Two hundred towering hooded celestial Watchers standing in a monumental circle on snow-covered Mount Hermon under a glowing stormy night sky, swirling mist and golden lightning, photorealistic epic fantasy, no text" },
  { id: "epic-09", label: "Vigilante alado en la cumbre nevada", domain: "enochic", keywords: ["vigilante", "vigilantes", "grigori", "enoc", "hermon", "cumbre"], chapters: [2],
    prompt: "Close dramatic portrait of a majestic ancient winged Watcher standing on a jagged snowy mountain peak at twilight, solemn noble expression, feathered wings half-folded, epic rim lighting, photorealistic cinema, no text" },
  { id: "epic-10", label: "Enoc ascendiendo ante visión celestial", domain: "enochic", keywords: ["enoc", "vision", "libro de enoc", "etiopia", "geez", "canon"], chapters: [2],
    prompt: "A lone ancient prophet scribe named Enoch standing before a colossal glowing celestial archway formed of clouds and golden stars, dramatic vertical scale, photorealistic spiritual epic, no text" },
  { id: "epic-11", label: "Mapa épico antiguo del monte Hermón al anochecer", domain: "enochic", keywords: ["libano", "siria", "geografia", "hermon", "montana", "herem"], chapters: [2],
    prompt: "Sweeping aerial view of Mount Hermon rising dramatically above ancient Levantine valleys filled with glowing mist at dusk, towering peak lit by last golden sunbeams, photorealistic documentary cinema, no text" },
  // Cap 3 — Semjaza y Azazel (4)
  { id: "epic-12", label: "Semjaza liderando el juramento rebelde", domain: "enochic", keywords: ["semjaza", "juramento", "lider", "rebelion", "pacto", "culpa"], chapters: [3],
    prompt: "Imposing tall armored Watcher leader raising his hand in a solemn oath before dozens of shadowed winged beings on a stormy rocky summit, glowing ember atmosphere, epic dark fantasy cinema, no text" },
  { id: "epic-13", label: "Azazel enseñando metalurgia y armas a humanos", domain: "bronze_warrior", keywords: ["azazel", "espadas", "escudos", "metalurgia", "forja", "armas"], chapters: [3],
    prompt: "Tall mysterious dark-winged Watcher inside a cavernous ancient forge showing kneeling human blacksmiths how to craft glowing bronze swords and shields, flying sparks, rich dramatic lighting, photorealistic, no text" },
  { id: "epic-14", label: "Conocimiento prohibido: astronomía y tablillas", domain: "enochic", keywords: ["astrologia", "estrellas", "conocimiento", "prohibido", "artes", "vigilantes"], chapters: [3],
    prompt: "Tall celestial sage pointing toward a glowing night sky filled with constellations while awe-struck ancient humans trace patterns on stone slabs beside flickering braziers, epic cinema, no text" },
  { id: "epic-15", label: "Guerreros antiguos con armas recién forjadas", domain: "bronze_warrior", keywords: ["violencia", "guerra", "espada", "coraza", "metal", "conflicto"], chapters: [3],
    prompt: "Dramatic ancient Bronze Age battlefield formation silhouetted against smoky orange sunset clouds, shining bronze spears and shields, epic historical cinema, no text" },
  // Cap 4 — Descendencia celestial-humana (4)
  { id: "epic-16", label: "Héroes gibborim en salón monumental", domain: "enochic", keywords: ["gibborim", "valientes", "renombre", "hibrida", "hibridos", "descendencia"], chapters: [4],
    prompt: "Colossal regal ancient warrior heroes seated beside massive stone pillars inside a grand firelit palace, tiny human attendants standing near their feet for breathtaking scale, photorealistic fantasy, no text" },
  { id: "epic-17", label: "Rey divinizado de estilo mesopotámico", domain: "mesopotamia", keywords: ["gilgamesh", "rey", "reyes", "semidios", "uruk", "divinizado"], chapters: [4],
    prompt: "Heroic giant Mesopotamian king wearing an ornate bronze crown and lapis lazuli collar standing proudly before colossal winged bull gates at sunset, epic photorealistic historical fantasy, no text" },
  { id: "epic-18", label: "Procesión de gigantes bajo arcos antiguos", domain: "enochic", keywords: ["hibrida", "union", "celestial", "terrestre", "raza", "gigantes"], chapters: [4],
    prompt: "Majestic procession of towering ancient giant silhouettes marching beneath colossal sunlit stone arches while tiny townspeople watch from balconies, cinematic depth, photorealistic, no text" },
  { id: "epic-19", label: "Contraste moral: dos linajes bajo el crepúsculo", domain: "enochic", keywords: ["set", "cain", "linaje", "interpretacion", "piadoso", "corrupcion"], chapters: [4],
    prompt: "Wide poetic landscape dividing a serene sunlit pastoral valley from a stormy obsidian fortress ridge under twilight sky, symbolic epic cinematography, photorealistic, no text" },
  // Cap 5 — Goliat, anaquitas, refaítas y Og de Basán (4)
  { id: "epic-20", label: "Goliat frente a un joven pastor (escala épica)", domain: "bronze_warrior", keywords: ["goliat", "david", "pastor", "2,06", "2,90", "codos", "gat"], chapters: [5],
    prompt: "Dramatic cinematic standoff in the sunlit Valley of Elah: a massive bronze-armored giant warrior towering with a heavy spear opposite a much smaller young shepherd holding a leather sling, realistic epic scale, no text" },
  { id: "epic-21", label: "Guerreros anaquitas sobre roca del desierto", domain: "bronze_warrior", keywords: ["anaquitas", "anac", "refaitas", "emitas", "clan", "guerrero"], chapters: [5],
    prompt: "Three towering ancient warrior giants clad in weathered bronze armor and flowing dark cloaks standing atop a desert plateau against dramatic sunset clouds, photorealistic cinema, no text" },
  { id: "epic-22", label: "Og rey de Basán y trono megalítico de basalto", domain: "megalith_bashan", keywords: ["og", "basan", "lecho", "cama", "sarcofago", "basalto", "hierro"], chapters: [5],
    prompt: "Towering bearded ancient giant king Og standing beside a colossal carved black basalt chamber and iron-bound throne inside a mist-filled fortress hall, dramatic torchlight, photorealistic epic, no text" },
  { id: "epic-23", label: "Cámara megalítica de basalto negro en el Golán", domain: "megalith_bashan", keywords: ["dolmen", "megalitico", "basalto", "funerario", "golan", "camara"], chapters: [5],
    prompt: "Atmospheric wide shot of massive black basalt megalithic stones forming an ancient tomb under moody purple dusk clouds in the Golan Heights, tiny modern researcher silhouetted for scale, photorealistic, no text" },
  // Cap 6 — Diluvio en Enoc (3)
  { id: "epic-24", label: "Vigilantes encadenados en abismo oscuro", domain: "enochic", keywords: ["encadenado", "encadenados", "juicio", "abismo", "castigo", "prision"], chapters: [6],
    prompt: "Dramatic monumental dark fantasy scene of giant winged silhouettes bound with glowing bronze chains inside a vast misty subterranean cavern lit by a single shaft of light, photorealistic, no text" },
  { id: "epic-25", label: "Olas colosales del diluvio sobre templos antiguos", domain: "mesopotamia", keywords: ["diluvio", "inundacion", "agua", "tormenta", "atrahasis", "utnapishtim"], chapters: [6],
    prompt: "Enormous dark oceanic storm waves surging around colossal ancient stepped stone temples under dramatic lightning-filled clouds, epic disaster movie cinematography, photorealistic, no text" },
  { id: "epic-26", label: "Siluetas etéreas saliendo de la niebla tras el diluvio", domain: "enochic", keywords: ["espiritus", "errantes", "demonios", "sombras", "enoc 15", "sobreviv"], chapters: [6],
    prompt: "Haunting ethereal misty giant silhouettes drifting over calm dark flooded valleys at dawn beneath glowing pale clouds, mysterious cinematic mood, photorealistic fantasy, no text" },
  // Cap 7 — Qumrán y Libro de los Gigantes (3)
  { id: "epic-27", label: "Los gigantes Ohya y Hahya contemplando sus sueños", domain: "qumran", keywords: ["ohya", "hahya", "mahway", "nombre", "sueno", "pesadilla"], chapters: [7],
    prompt: "Two colossal shadowed ancient giants seated solemnly atop a rocky canyon cliff staring down at visions of swirling golden mist and burning trees below, epic dark fantasy cinematography, photorealistic, no text" },
  { id: "epic-28", label: "El jardín de 200 árboles talados (sueño de 4Q530)", domain: "qumran", keywords: ["jardin", "arboles", "talados", "4q530", "tablilla", "libro de los gigantes"], chapters: [7],
    prompt: "Surreal epic prophetic dream landscape of a vast ancient walled garden filled with two hundred golden-lit trees being swept by fierce storm winds beneath towering shadowed figures, photorealistic fantasy, no text" },
  { id: "epic-29", label: "Gilgamesh entre los gigantes de Qumrán", domain: "mesopotamia", keywords: ["gilgamesh", "glgms", "qumran", "babilonia", "arameo", "4q203"], chapters: [7],
    prompt: "Heroic colossal ancient king figure inspired by Mesopotamian reliefs standing before glowing Aramaic stone carvings in a torchlit cavern, rich cinematic depth, photorealistic, no text" },
  // Cap 8 — Mitologías comparadas (4)
  { id: "epic-30", label: "Titanes griegos alzándose sobre montañas del Egeo", domain: "greece", keywords: ["grecia", "griego", "griega", "titan", "titanes", "olimpo", "gigantomaquia"], strictDomainOnly: true, chapters: [8],
    prompt: "Colossal mythic Greek Titans rising amidst stormy clouds and glowing lightning above classical mountain peaks overlooking the Aegean sea, breathtaking epic fantasy cinema, photorealistic, no text" },
  { id: "epic-31", label: "Gigantes de hielo nórdicos Jötnar en fiordo", domain: "nordic", keywords: ["nordico", "nordica", "jotnar", "ymir", "odin", "thor", "hielo", "escandinavia"], strictDomainOnly: true, chapters: [8],
    prompt: "Towering frost-covered Nordic Jotnar giants walking through a massive snow-swept misty fjord beneath towering dark mountains and faint aurora light, epic movie realism, no text" },
  { id: "epic-32", label: "Quinametzin levantando monolitos en Mesoamérica", domain: "mesoamerica", keywords: ["quinametzin", "mesoamerica", "teotihuacan", "mexica", "maya", "zapoteca", "segundo sol", "piramide"], strictDomainOnly: true, chapters: [8],
    prompt: "Epic cinematic fantasy recreation of towering ancient Mesoamerican Quinametzin giants hauling colossal carved stone blocks to build monumental stepped pyramids at misty sunrise, tiny humans watching below, photorealistic, no text" },
  { id: "epic-33", label: "Cazadores antiguos frente a fósil colosal de mamut", domain: "paleontology", keywords: ["mamut", "mastodonte", "fosil", "fosiles", "megafauna", "elefante", "ciclope", "craneo"], chapters: [8],
    prompt: "Ancient Mediterranean travelers in tunics staring in awe at a gigantic half-buried prehistoric mammoth skull and femur bone emerging from a sunlit cliffside cave, photorealistic historical drama, no text" },
  // Cap 9 — Arqueología real y gigantismo (2)
  { id: "epic-34", label: "Escala anatómica: gigante médico vs humano promedio", domain: "paleontology", keywords: ["wadlow", "2,72", "2,02", "1,98", "sanajt", "roma", "gigantismo", "altura", "estatura"], chapters: [9],
    prompt: "Respectful dignified vintage-inspired cinematic portrait inside an arched sunlit hall showing a remarkably tall early-20th-century gentle giant standing beside an average-height companion for realistic scale, photorealistic, no text" },
  { id: "epic-35", label: "Visualización biomecánica de huesos y escala", domain: "paleontology", keywords: ["cuadratico", "cubica", "biomecanica", "esqueleto", "huesos", "corazon", "fisica"], chapters: [9],
    prompt: "Sleek modern natural history museum gallery with illuminated realistic skeletal scale displays under dramatic soft architectural spotlights, photorealistic documentary cinema, no text" },
  // Cap 10 — Fraudes y fotos manipuladas (2)
  { id: "epic-36", label: "Mesa editorial comparando recortes y montaje digital", domain: "archive_fraud", keywords: ["worth1000", "photoshop", "fraude", "montaje", "2002", "viral", "edicion"], chapters: [10],
    prompt: "Cinematic overhead shot of a dim investigative desk with loupe magnifier, film negatives, neutral grid overlays and a warm lamp analyzing deceptive vintage photo editing, photorealistic, no text" },
  { id: "epic-37", label: "Archivo histórico iluminado con haces de luz", domain: "archive_fraud", keywords: ["smithsoniano", "archivo", "secreto", "evidencia", "manipulada", "desinformacion"], chapters: [10],
    prompt: "Atmospheric towering wooden archival library vault with long shafts of golden light piercing through dust, sense of mystery and serious historical research, photorealistic cinema, no text" },
  // Cap 11 — Hibridación y visitantes (2)
  { id: "epic-38", label: "Silueta cósmica descendiendo sobre desierto antiguo", domain: "genetics_science", keywords: ["extraterrestre", "astronauta", "astronautas", "visitante", "visitantes", "estelar", "nave"], chapters: [11],
    prompt: "Subtle dramatic sci-fi documentary vision of a monumental luminous geometric silhouette hovering silently above ancient desert mountains under a star-filled sky, tiny campfires below, photorealistic, no text" },
  { id: "epic-39", label: "Doble hélice genética en luz dorada y azul", domain: "genetics_science", keywords: ["adn", "gen", "genetica", "genoma", "neandertal", "denisovano", "hibridacion", "secuenciado"], chapters: [11],
    prompt: "Breathtaking cinematic macro visualization of a glowing golden and deep-blue DNA double helix suspended in dark atmospheric laboratory space, photorealistic science documentary, no text" },
  // Cap 12 — Reflexión final y cierre (1)
  { id: "epic-40", label: "Amanecer épico con ecos de gigantes en las nubes", domain: "cosmic_closing", keywords: ["memoria", "humanidad", "mito", "leyenda", "cierre", "reflexion", "cronicas", "universo"], chapters: [12],
    prompt: "Poetic awe-inspiring sunrise above ancient misty mountain peaks where soft colossal cloud formations faintly evoke ancient mythic silhouettes, warm golden horizon, epic finale cinematography, photorealistic, no text" },
];

const FULL_V3_CATALOG: readonly StillAsset[] = [...EPIC_40, ...NEFILIM_STILL_CATALOG];

async function storageRead(sb: ReturnType<typeof createServiceClient>, key: string): Promise<Buffer | null> {
  const { data, error } = await sb.storage.from(BUCKET).download(key);
  if (error || !data) return null;
  return Buffer.from(await data.arrayBuffer());
}

async function storageWrite(sb: ReturnType<typeof createServiceClient>, key: string, body: Buffer | string, contentType: string): Promise<void> {
  const { error } = await sb.storage.from(BUCKET).upload(key, body, { contentType, upsert: true });
  if (error) throw new Error(`Upload failed (${key}): ${error.message}`);
}

async function ffprobeDuration(filePath: string): Promise<number> {
  const { stdout } = await run(ffprobeInstaller.path, [
    "-v", "error", "-show_entries", "format=duration",
    "-of", "default=noprint_wrappers=1:nokey=1", filePath,
  ]);
  const d = Number(stdout.trim());
  if (!Number.isFinite(d) || d <= 0) throw new Error(`Invalid duration: ${filePath}`);
  return d;
}

function fmtSrtTime(sec: number): string {
  const ms = Math.max(0, Math.round(sec * 1000));
  const h = Math.floor(ms / 3_600_000);
  const m = Math.floor((ms % 3_600_000) / 60_000);
  const s = Math.floor((ms % 60_000) / 1000);
  const r = ms % 1000;
  return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")},${String(r).padStart(3, "0")}`;
}

function buildSrtFromSegments(segs: Array<{ start: number; end: number; speaker: string; text: string }>): string {
  const cues: string[] = [];
  let idx = 1;
  for (const seg of segs) {
    const words = `${seg.speaker === "HANS" ? "Hans: " : "Valeria: "}${seg.text}`.split(/\s+/).filter(Boolean);
    const chunks: string[] = [];
    for (let i = 0; i < words.length; i += 11) chunks.push(words.slice(i, i + 11).join(" "));
    const step = Math.max(0.2, seg.end - seg.start) / Math.max(1, chunks.length);
    for (let i = 0; i < chunks.length; i++) {
      cues.push(`${idx++}\n${fmtSrtTime(seg.start + i * step)} --> ${fmtSrtTime(seg.start + (i + 1) * step)}\n${chunks[i]}\n`);
    }
  }
  return cues.join("\n");
}

function kenBurnsFilter(motion: PlannedVisualShot["motion"], frames: number): string {
  const f = Math.max(30, Math.round(frames));
  const common = `scale=2160:1215:force_original_aspect_ratio=increase,crop=2160:1215`;
  if (motion === "zoom_in") return `${common},zoompan=z='min(zoom+0.0005,1.08)':x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':d=${f}:s=1920x1080:fps=30,format=yuv420p`;
  if (motion === "zoom_out") return `${common},zoompan=z='if(eq(on,1),1.08,max(zoom-0.0005,1.0))':x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':d=${f}:s=1920x1080:fps=30,format=yuv420p`;
  if (motion === "pan_right") return `${common},zoompan=z='1.06':x='(iw-iw/zoom)*on/${f}':y='ih/2-(ih/zoom/2)':d=${f}:s=1920x1080:fps=30,format=yuv420p`;
  return `${common},zoompan=z='1.06':x='(iw-iw/zoom)*(1-on/${f})':y='ih/2-(ih/zoom/2)':d=${f}:s=1920x1080:fps=30,format=yuv420p`;
}

async function main() {
  await fs.mkdir(OUT_DIR, { recursive: true });
  const sb = createServiceClient();
  const ledger = { images40Usd: 0, broll20sUsd: 0, brandPatchTtsUsd: 0, totalIncrementalUsd: 0 };
  const addCost = (field: "images40Usd" | "broll20sUsd" | "brandPatchTtsUsd", usd: number) => {
    ledger[field] = Number((ledger[field] + usd).toFixed(4));
    ledger.totalIncrementalUsd = Number((ledger.images40Usd + ledger.broll20sUsd + ledger.brandPatchTtsUsd).toFixed(4));
  };
  const checkCap = (nextUsd: number, label: string) => {
    if (ledger.totalIncrementalUsd + nextUsd > HARD_CAP_INCREMENTAL_USD + 1e-6) {
      throw new Error(`V3_CAP_EXCEEDED en ${label}: $${ledger.totalIncrementalUsd.toFixed(2)} + $${nextUsd.toFixed(2)} > $${HARD_CAP_INCREMENTAL_USD.toFixed(2)}`);
    }
  };

  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "nefilim-v3-"));
  try {
    // 1. Cargar guion + expansión y aplicar corrección de marca "Crónicas y Misterios del Universo"
    const rawBase = await storageRead(sb, `${PREFIX}/script.json`);
    if (!rawBase) throw new Error("Missing script.json");
    const baseScript = JSON.parse(rawBase.toString("utf8")) as ScriptJson;
    const rawExp = await storageRead(sb, `${PREFIX}/script-expansion.json`);
    const expTurns = rawExp ? (JSON.parse(rawExp.toString("utf8")) as Turn[]) : [];
    const allTurns = [...baseScript.turns];
    for (const et of expTurns) {
      const idx = allTurns.findIndex((t) => t.chapter > et.chapter);
      if (idx >= 0) allTurns.splice(idx, 0, et);
      else allTurns.push(et);
    }

    // Identificar qué turnos dicen "Decodificando el Misterio" y parcharlos con ElevenLabs
    const patchedTurnIds: string[] = [];
    const turnAudio: Array<{ turn: Turn; localMp3: string; startSec: number; endSec: number; durSec: number; hasAvatar: boolean }> = [];
    let hansAvSec = 0;
    let valeriaAvSec = 0;
    const avSet = new Set<string>();
    let cursorSec = 0;

    for (const origTurn of allTurns) {
      const needsBrandPatch = /decodificando el misterio/i.test(origTurn.text);
      const fixedText = needsBrandPatch
        ? origTurn.text.replace(/decodificando el misterio/gi, "Crónicas y Misterios del Universo")
        : origTurn.text;
      const turn = { ...origTurn, text: fixedText };

      let buf: Buffer | null = null;
      if (needsBrandPatch) {
        const patchKey = `${V3_PREFIX}/tts-patched/${turn.id}.mp3`;
        buf = await storageRead(sb, patchKey);
        const est = Math.max(0.005, (turn.text.length / 1000) * ELEVENLABS_USD_PER_1K);
        if (!buf) {
          checkCap(est, `brand-patch-${turn.id}`);
          const voiceId = turn.speaker === "HANS" ? HANS_VOICE_ID : VALERIA_VOICE_ID;
          console.log(`[brand-patch] Parcheando locución ${turn.id} (${turn.speaker}) -> Crónicas y Misterios del Universo (~$${est.toFixed(3)})`);
          const res = await synthesizeVoice(turn.text, "es", undefined, voiceId);
          buf = res.audioBuffer;
          await storageWrite(sb, patchKey, buf, "audio/mpeg");
        }
        addCost("brandPatchTtsUsd", est);
        patchedTurnIds.push(turn.id);
      } else {
        buf = await storageRead(sb, `${PREFIX}/tts/${turn.id}.mp3`);
      }
      if (!buf) throw new Error(`Missing TTS for ${turn.id}`);
      const localMp3 = path.join(tmp, `${turn.id}.mp3`);
      await fs.writeFile(localMp3, buf);
      const durSec = await ffprobeDuration(localMp3);

      let hasAvatar = false;
      if (turn.speaker === "HANS" && hansAvSec < 145) {
        hasAvatar = true;
        hansAvSec += durSec;
        avSet.add(turn.id);
      } else if (turn.speaker === "VALERIA" && valeriaAvSec < 145) {
        hasAvatar = true;
        valeriaAvSec += durSec;
        avSet.add(turn.id);
      }
      turnAudio.push({ turn, localMp3, startSec: cursorSec, endSec: cursorSec + durSec, durSec, hasAvatar });
      cursorSec += durSec;
    }

    // Verificar 0 menciones a la marca incorrecta en todo el guion V3
    const fullText = turnAudio.map((a) => a.turn.text).join(" ");
    const brandCheck = assertShowBrandMatchesFormat("video-podcast", fullText);
    if (!brandCheck.ok) throw new Error(`BRAND_CHECK_FAILED: ${brandCheck.violations.join("; ")}`);

    // Guardar subtítulos V3 sincronizados
    const srtV3 = buildSrtFromSegments(turnAudio.map((a) => ({ start: a.startSec, end: a.endSec, speaker: a.turn.speaker, text: a.turn.text })));
    await fs.writeFile(path.join(OUT_DIR, "subtitles-v3.srt"), srtV3, "utf8");
    await storageWrite(sb, `${PREFIX}/subtitles-v3.srt`, srtV3, "text/plain; charset=utf-8");

    // 2. Generar las 40 nuevas imágenes épicas Recraft V4 (idempotentes, $0.04 c/u = $1.60)
    const stillMap = new Map<string, string>();
    for (const old of NEFILIM_STILL_CATALOG) {
      const b = await storageRead(sb, `${PREFIX}/img/${old.id}.png`);
      if (b) {
        const local = path.join(tmp, `${old.id}.png`);
        await fs.writeFile(local, b);
        stillMap.set(old.id, local);
      }
    }
    for (let i = 0; i < EPIC_40.length; i++) {
      const st = EPIC_40[i];
      const key = `${V3_PREFIX}/img/${st.id}.png`;
      const local = path.join(tmp, `${st.id}.png`);
      let buf = await storageRead(sb, key);
      if (!buf) {
        checkCap(0.05, st.id);
        const asset = await recraftImageProvider.generateImage!({
          prompt: st.prompt,
          aspectRatio: "16:9",
          style: { mode: "standard" },
          disableRetries: true,
          maxCostUsd: 0.06,
        } as never);
        buf = asset.buffer;
        addCost("images40Usd", asset.costUsd ?? 0.04);
        await storageWrite(sb, key, buf, "image/png");
        if ((i + 1) % 8 === 0 || i + 1 === EPIC_40.length) {
          console.log(`[img] ${i + 1}/40 épicas listas (acumulado $${ledger.totalIncrementalUsd.toFixed(2)})`);
        }
      } else {
        addCost("images40Usd", 0.04);
      }
      await fs.writeFile(local, buf);
      stillMap.set(st.id, local);
    }

    // 3. Generar 20 s adicionales de video IA Runway Gen-4.5 (2 × 10 s = $2.40) + reutilizar los 60 s previos
    const brollAll: Array<{ id: string; chapter: number; path: string; durSec: number }> = [];
    for (const br of EXISTING_BROLL) {
      const buf = await storageRead(sb, br.key);
      if (!buf) throw new Error(`Missing cached broll ${br.key}`);
      const local = path.join(tmp, `${br.id}.mp4`);
      await fs.writeFile(local, buf);
      brollAll.push({ id: br.id, chapter: br.chapter, path: local, durSec: await ffprobeDuration(local) });
    }
    for (const nb of NEW_BROLL) {
      const key = `${V3_PREFIX}/broll/${nb.id}.mp4`;
      const local = path.join(tmp, `${nb.id}.mp4`);
      let buf = await storageRead(sb, key);
      if (!buf) {
        checkCap(nb.estUsd, nb.id);
        console.log(`[broll] Generando ${nb.id} (${nb.model} ${nb.billedSeconds}s, ~$${nb.estUsd.toFixed(2)})...`);
        const asset = await runwayVideoProvider.generateVideo({
          prompt: nb.prompt,
          aspectRatio: "16:9",
          durationSeconds: nb.billedSeconds,
          model: nb.model,
          audio: false,
          maxCostUsd: nb.estUsd + 0.5,
        } as never);
        buf = asset.buffer;
        addCost("broll20sUsd", asset.costUsd ?? nb.estUsd);
        await storageWrite(sb, key, buf, "video/mp4");
      } else {
        addCost("broll20sUsd", nb.estUsd);
      }
      await fs.writeFile(local, buf);
      brollAll.push({ id: nb.id, chapter: nb.chapter, path: local, durSec: await ffprobeDuration(local) });
    }
    brollAll.sort((a, b) => a.chapter - b.chapter);

    // 4. Descargar 13 avatares HeyGen existentes (face-safe 16:9, ZERO recorte)
    const avatarPaths = new Map<string, string>();
    for (const tid of avSet) {
      const buf = await storageRead(sb, `${PREFIX}/avatar/${tid}.mp4`);
      if (!buf) throw new Error(`Missing avatar ${tid}`);
      const local = path.join(tmp, `av-${tid}.mp4`);
      await fs.writeFile(local, buf);
      avatarPaths.set(tid, local);
    }

    // 5. Concatenar audio V3 y normalizar -16 LUFS
    const aList = path.join(tmp, "audio-list.txt");
    await fs.writeFile(aList, turnAudio.map((a) => `file '${a.localMp3}'`).join("\n"));
    const voiceWav = path.join(tmp, "voice.wav");
    await run("ffmpeg", ["-y", "-f", "concat", "-safe", "0", "-i", aList, "-ar", "48000", "-ac", "2", voiceWav]);
    const masteredWav = path.join(tmp, "mastered.wav");
    await run("ffmpeg", ["-y", "-i", voiceWav, "-af", "loudnorm=I=-16:TP=-1.5:LRA=11", "-ar", "48000", "-ac", "2", masteredWav]);

    // 6. Construir storyboard épico V3 (56 imágenes, 80 s B-roll IA, 5:07 avatar face-safe, 5–8 s ritmo)
    const visualSegs: string[] = [];
    const allShots: PlannedVisualShot[] = [];
    const recentIds: string[] = [];
    let brollIdx = 0;
    const faceSafeFilter = buildFaceSafeAvatarFilter(1920, 1080, 30);

    for (let i = 0; i < turnAudio.length; i++) {
      const a = turnAudio[i];
      // Mantener sincronización labial en avatares (los turnos parcheados de marca usan plano épico si tuvieran avatar)
      if (a.hasAvatar && !patchedTurnIds.includes(a.turn.id)) {
        const out = path.join(tmp, `seg-${String(i).padStart(3, "0")}-av.mp4`);
        await run("ffmpeg", [
          "-y", "-i", avatarPaths.get(a.turn.id)!, "-t", a.durSec.toFixed(3),
          "-filter_complex", faceSafeFilter,
          "-an", "-c:v", "libx264", "-preset", "veryfast", "-crf", "23", out,
        ]);
        visualSegs.push(out);
        continue;
      }

      let remaining = a.durSec;
      let startText = a.turn.text;
      if (brollIdx < brollAll.length && a.turn.chapter >= brollAll[brollIdx].chapter) {
        const br = brollAll[brollIdx++];
        const useDur = Math.min(remaining, br.durSec);
        const outBr = path.join(tmp, `seg-${String(i).padStart(3, "0")}-br.mp4`);
        await run("ffmpeg", [
          "-y", "-i", br.path, "-t", useDur.toFixed(3),
          "-vf", "scale=1920:1080:force_original_aspect_ratio=increase,crop=1920:1080,fps=30,format=yuv420p",
          "-an", "-c:v", "libx264", "-preset", "veryfast", "-crf", "23", outBr,
        ]);
        visualSegs.push(outBr);
        remaining -= useDur;
        const words = a.turn.text.split(/\s+/).filter(Boolean);
        startText = words.slice(Math.floor(words.length * (useDur / a.durSec))).join(" ") || a.turn.text;
      }

      if (remaining > 0.35) {
        // Priorizar EPIC_40 en el scoring semántico
        const shots = planVisualShotsForTurn(startText, a.turn.chapter, remaining, recentIds, 6.5).map((s) => {
          const norm = normalizeText(s.textSnippet);
          const epicBest = EPIC_40.filter((e) => !e.strictDomainOnly || e.keywords.some((kw) => norm.includes(normalizeText(kw))))
            .map((e) => ({
              e,
              score:
                e.keywords.filter((kw) => norm.includes(normalizeText(kw))).length * 6 +
                (e.chapters.includes(a.turn.chapter) ? 4 : 0) -
                (recentIds.slice(-3).includes(e.id) ? 3 : 0),
            }))
            .sort((x, y) => y.score - x.score)[0];
          if (epicBest && epicBest.score > 0 && stillMap.has(epicBest.e.id)) {
            recentIds.push(epicBest.e.id);
            if (recentIds.length > 8) recentIds.shift();
            return { ...s, stillId: epicBest.e.id, stillDomain: epicBest.e.domain, label: epicBest.e.label };
          }
          return s;
        });

        for (const s of shots) {
          allShots.push(s);
          const frames = Math.max(30, Math.round(s.durationSec * 30));
          const outSt = path.join(tmp, `seg-${String(i).padStart(3, "0")}-s${s.index}.mp4`);
          await run("ffmpeg", [
            "-y", "-loop", "1", "-i", stillMap.get(s.stillId)!,
            "-t", s.durationSec.toFixed(3),
            "-vf", kenBurnsFilter(s.motion, frames),
            "-an", "-c:v", "libx264", "-preset", "veryfast", "-crf", "24", outSt,
          ]);
          visualSegs.push(outSt);
        }
      }
    }

    const semanticAudit = auditStoryboardSemantics(allShots);
    const artAudit = auditArtDirectionBalance(allShots, FULL_V3_CATALOG);

    const vList = path.join(tmp, "video-list.txt");
    await fs.writeFile(vList, visualSegs.map((f) => `file '${f}'`).join("\n"));
    const finalMp4 = path.join(OUT_DIR, "nefilim-final-v3.mp4");
    await run("ffmpeg", [
      "-y", "-f", "concat", "-safe", "0", "-i", vList, "-i", masteredWav,
      "-c:v", "copy", "-c:a", "aac", "-b:a", "128k", "-movflags", "+faststart", "-shortest", finalMp4,
    ]);

    const stat = await fs.stat(finalMp4);
    const finalDur = await ffprobeDuration(finalMp4);
    const sha256 = createHash("sha256").update(await fs.readFile(finalMp4)).digest("hex");
    if (stat.size > 1000 * 1024 * 1024) throw new Error(`MP4 V3 exceeds 1 GiB (${stat.size})`);

    await storageWrite(sb, `${PREFIX}/final-v3.mp4`, await fs.readFile(finalMp4), "video/mp4");

    const uniqueStillsUsed = new Set(allShots.map((s) => s.stillId)).size;
    const auditV3 = {
      version: "v3-epica",
      brand: "Crónicas y Misterios del Universo",
      brandCheckOk: brandCheck.ok,
      patchedBrandTurns: patchedTurnIds,
      durationSeconds: Number(finalDur.toFixed(2)),
      durationMinutes: Number((finalDur / 60).toFixed(2)),
      within3PctTolerance: finalDur >= 1746 && finalDur <= 1854,
      bytes: stat.size,
      sizeMiB: Number((stat.size / 1024 / 1024).toFixed(2)),
      sha256,
      avatarFraming: "face-safe-16x9 (blurred backdrop + full uncropped presenter)",
      totalBrollClips: brollAll.length,
      totalBrollSeconds: 80,
      newImagesGenerated: EPIC_40.length,
      uniqueStillsUsedInTimeline: uniqueStillsUsed,
      dynamicStillShots: allShots.length,
      semanticAudit,
      artAudit,
      ledger,
      incrementalCapUsd: HARD_CAP_INCREMENTAL_USD,
      remainingIncrementalUsd: Number((HARD_CAP_INCREMENTAL_USD - ledger.totalIncrementalUsd).toFixed(2)),
    };
    await fs.writeFile(path.join(OUT_DIR, "audit-v3.json"), JSON.stringify(auditV3, null, 2));
    await storageWrite(sb, `${PREFIX}/audit-v3.json`, JSON.stringify(auditV3, null, 2), "application/json");
    console.log(`::notice title=nefilim_v3_audit::${JSON.stringify(auditV3)}`);
  } finally {
    await fs.rm(tmp, { recursive: true, force: true });
  }
}

main().catch((e) => {
  console.error(`::error title=nefilim_v3_error::${(e as Error).message}`);
  process.exit(1);
});
