/**
 * ATOMIVID — Dirección visual permanente para Video Podcast CINEMA ULTRA (#320).
 *
 * Resuelve estructuralmente los 3 defectos detectados en NEFILIM V1:
 *  - P0: Encuadre consciente de rostros (cero recorte de cabeza/ojos/barbilla en 16:9).
 *  - P1: Ritmo visual dinámico (objetivo 4–8 s por plano, máximo absoluto 12 s por imagen fija).
 *  - P2: Sincronización semántica estricta (cero asignación cíclica/aleatoria y prohibición de
 *        mezclar geografías/épocas, p. ej. pirámide mesoamericana fuera de contexto mesoamericano).
 */

export const PREFERRED_SHOT_MIN_SEC = 4;
export const PREFERRED_SHOT_MAX_SEC = 8;
export const ABSOLUTE_MAX_STILL_HOLD_SEC = 12;

/**
 * Regla permanente de identidad editorial de AtomicVid:
 * - Podcast de audio: "Decodificando el Misterio"
 * - Podcast de video: "Crónicas y Misterios del Universo"
 */
export const SHOW_BRAND_BY_FORMAT = {
  "audio-podcast": "Decodificando el Misterio",
  "video-podcast": "Crónicas y Misterios del Universo",
} as const;

export type PodcastBrandFormat = keyof typeof SHOW_BRAND_BY_FORMAT;

export function getShowBrandForFormat(format: PodcastBrandFormat): string {
  return SHOW_BRAND_BY_FORMAT[format];
}

export function assertShowBrandMatchesFormat(
  format: PodcastBrandFormat,
  text: string,
): { ok: boolean; expectedBrand: string; forbiddenBrand: string; violations: string[] } {
  const expectedBrand = SHOW_BRAND_BY_FORMAT[format];
  const forbiddenBrand = format === "video-podcast"
    ? SHOW_BRAND_BY_FORMAT["audio-podcast"]
    : SHOW_BRAND_BY_FORMAT["video-podcast"];
  const norm = normalizeText(text);
  const violations: string[] = [];
  if (norm.includes(normalizeText(forbiddenBrand))) {
    violations.push(`Marca incorrecta detectada ("${forbiddenBrand}") en formato ${format}; debe usarse "${expectedBrand}".`);
  }
  return { ok: violations.length === 0, expectedBrand, forbiddenBrand, violations };
}

export type StillAsset = {
  id: string;
  label: string;
  /** Categoría cultural/temática para impedir cruces fuera de contexto. */
  domain:
    | "enochic"
    | "hebrew_text"
    | "qumran"
    | "levant_arch"
    | "megalith_bashan"
    | "bronze_warrior"
    | "mesopotamia"
    | "greece"
    | "nordic"
    | "mesoamerica"
    | "paleontology"
    | "archive_fraud"
    | "genetics_science"
    | "cosmic_closing";
  /** Palabras clave normalizadas (sin acentos, minúsculas) que habilitan esta imagen. */
  keywords: readonly string[];
  /** Si true, solo puede seleccionarse cuando el fragmento menciona su dominio explícitamente. */
  strictDomainOnly?: boolean;
  /** Capítulos de afinidad por defecto cuando no hay coincidencia léxica fuerte. */
  chapters: readonly number[];
};

export const NEFILIM_STILL_CATALOG: readonly StillAsset[] = [
  { id: "img-01", label: "Templo antiguo sobre montañas al crepúsculo", domain: "enochic",
    keywords: ["nefilim", "vigilante", "vigilantes", "angel", "angeles", "cielo", "descend", "celestial", "caido", "caidos", "raza", "gigante", "gigantes"],
    chapters: [0, 2, 4, 12] },
  { id: "img-02", label: "Manuscrito hebreo iluminado", domain: "hebrew_text",
    keywords: ["genesis", "numeros", "biblia", "hebreo", "hebrea", "raiz", "nfl", "septuaginta", "espias", "moises", "bnei", "elohim", "masoretico", "texto", "versiculo", "deuteronomio"],
    chapters: [1, 4, 5] },
  { id: "img-03", label: "Cuevas calizas del desierto de Judea (Qumrán)", domain: "qumran",
    keywords: ["qumran", "mar muerto", "cueva", "cuevas", "ohya", "hahya", "mahway", "4q203", "4q530", "4q531", "libro de los gigantes", "arameo", "sueno", "tablilla"],
    chapters: [7] },
  { id: "img-04", label: "Manuscrito etíope Ge'ez en monasterio", domain: "enochic",
    keywords: ["enoc", "1 enoc", "etiopia", "etiope", "geez", "canon", "judas", "apocrifo", "grigori", "libro de enoc", "semjaza", "azazel"],
    chapters: [2, 3, 6] },
  { id: "img-05", label: "Cumbre nevada del monte Hermón", domain: "enochic",
    keywords: ["hermon", "monte hermon", "cumbre", "juramento", "pacto", "herem", "libano", "siria", "montana"],
    chapters: [2, 3] },
  { id: "img-06", label: "Excavación arqueológica en el Levante", domain: "levant_arch",
    keywords: ["arqueologia", "arqueologo", "excavacion", "canaan", "levante", "ceramica", "ruina", "estrato", "siglo", "campo"],
    chapters: [1, 5, 9] },
  { id: "img-07", label: "Dolmen megalítico de basalto negro (Golán/Basán)", domain: "megalith_bashan",
    keywords: ["og", "basan", "cama", "lecho", "sarcofago", "basalto", "dolmen", "megalito", "megalitico", "golan", "refaitas", "refaita"],
    chapters: [5] },
  { id: "img-08", label: "Armadura y lanza de bronce antigua", domain: "bronze_warrior",
    keywords: ["goliat", "david", "armadura", "bronce", "lanza", "espada", "escudo", "forja", "metalurgia", "anaquitas", "anac", "guerrero", "4qsam", "codos", "gat"],
    chapters: [3, 5] },
  { id: "img-09", label: "Zigurat mesopotámico al atardecer", domain: "mesopotamia",
    keywords: ["gilgamesh", "glgms", "uruk", "mesopotamia", "babilonia", "sumeria", "atrahasi", "atrahasis", "utnapishtim", "diluvio", "zigurat", "inundacion"],
    chapters: [4, 6, 7] },
  { id: "img-10", label: "Templo griego clásico sobre mar Egeo", domain: "greece",
    keywords: ["grecia", "griego", "griega", "titan", "titanes", "olimpo", "prometeo", "ciclope", "gigantomaquia", "egeo", "mediterraneo"],
    strictDomainOnly: true,
    chapters: [8] },
  { id: "img-11", label: "Fiordo nórdico entre niebla", domain: "nordic",
    keywords: ["nordico", "nordica", "escandinavia", "jotnar", "ymir", "odin", "thor", "fiordo", "hielo"],
    strictDomainOnly: true,
    chapters: [8] },
  { id: "img-12", label: "Pirámide mesoamericana entre niebla", domain: "mesoamerica",
    keywords: ["mesoamerica", "mesoamericana", "quinametzin", "teotihuacan", "mexica", "azteca", "maya", "zapoteca", "mexico", "piramide", "segundo sol", "duran", "sahagun"],
    strictDomainOnly: true,
    chapters: [8] },
  { id: "img-13", label: "Fósil de fémur de megafauna en laboratorio", domain: "paleontology",
    keywords: ["fosil", "fosiles", "mamut", "mastodonte", "megafauna", "elefante", "hueso", "esqueleto", "paleontologia", "cuadratico", "cubica", "wadlow", "sanajt", "acromegalia", "hipofisis", "gigantismo", "2,72", "2,02", "1,98", "biomecanica"],
    chapters: [8, 9] },
  { id: "img-14", label: "Mesa de archivo fotográfico antiguo", domain: "archive_fraud",
    keywords: ["foto", "fotografia", "fotografias", "fraude", "fraudulenta", "photoshop", "worth1000", "smithsoniano", "montaje", "concurso", "viral", "2002", "edicion", "manipulada"],
    chapters: [10] },
  { id: "img-15", label: "Laboratorio de genética y doble hélice ADN", domain: "genetics_science",
    keywords: ["adn", "gen", "genetica", "genoma", "genomas", "neandertal", "denisovano", "hibridacion", "extraterrestre", "astronauta", "astronautas", "secuenciado", "laboratorio", "ciencia"],
    chapters: [11] },
  { id: "img-16", label: "Cielo estrellado sobre montañas antiguas", domain: "cosmic_closing",
    keywords: ["memoria", "humanidad", "mito", "leyenda", "estrella", "universo", "historia", "reflexion", "comentarios", "episodio", "decodificando"],
    chapters: [12] },
];

export const normalizeText = (s: string): string =>
  s
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "");

/**
 * P0 — Filtro FFmpeg 16:9 consciente de rostros (NUNCA recorta cabeza, frente, ojos ni barbilla).
 * Fondo: copia atmosférica desenfocada a pantalla completa.
 * Frente: presentador completo sin recortar (`force_original_aspect_ratio=decrease`) centrado.
 */
export function buildFaceSafeAvatarFilter(width = 1920, height = 1080, fps = 30): string {
  return [
    `split=2[bg][fg]`,
    `[bg]scale=${width}:${height}:force_original_aspect_ratio=increase,crop=${width}:${height},gblur=sigma=28,eq=brightness=-0.22:saturation=0.80,fps=${fps}[bg2]`,
    `[fg]scale=${width}:${height}:force_original_aspect_ratio=decrease,fps=${fps}[fg2]`,
    `[bg2][fg2]overlay=(W-w)/2:(H-h)/2,format=yuv420p`,
  ].join(";");
}

/**
 * P2 — Selección semántica estricta de imagen fija para un fragmento de narración.
 * Prohibido el ciclo ciego por índice y prohibidas imágenes strictDomainOnly fuera de contexto.
 */
export function selectSemanticStillForSegment(
  segmentText: string,
  chapter: number,
  recentIds: readonly string[] = [],
  catalog: readonly StillAsset[] = NEFILIM_STILL_CATALOG,
): StillAsset {
  const norm = normalizeText(segmentText);
  const scored = catalog.map((asset) => {
    let keywordHits = 0;
    for (const kw of asset.keywords) {
      if (norm.includes(normalizeText(kw))) keywordHits += 1;
    }
    // Guardia cultural/geográfica: Grecia, Nórdico y Mesoamérica SOLO entran si el texto los menciona.
    if (asset.strictDomainOnly && keywordHits === 0) {
      return { asset, score: -1000, keywordHits: 0 };
    }
    const chapterBonus = asset.chapters.includes(chapter) ? 2 : 0;
    const recentPenalty = recentIds.slice(-2).includes(asset.id) ? 1.5 : 0;
    const score = keywordHits * 5 + chapterBonus - recentPenalty;
    return { asset, score, keywordHits };
  });

  scored.sort((a, b) => b.score - a.score || b.keywordHits - a.keywordHits);
  const best = scored.find((s) => s.score > -500);
  return best ? best.asset : catalog[0];
}

export type PlannedVisualShot = {
  index: number;
  startOffsetSec: number;
  durationSec: number;
  stillId: string;
  stillDomain: StillAsset["domain"];
  label: string;
  textSnippet: string;
  /** Dirección de movimiento Ken Burns suave (NO se contabiliza como video IA). */
  motion: "zoom_in" | "zoom_out" | "pan_left" | "pan_right";
};

/**
 * P1 + P2 — Divide un turno de narración en planos dinámicos de 5–8 s (nunca > 12 s)
 * asignando una imagen semánticamente vinculada a la sub-frase exacta de cada plano.
 */
export function planVisualShotsForTurn(
  text: string,
  chapter: number,
  durationSec: number,
  recentIds: string[] = [],
  targetShotSec = 6.5,
): PlannedVisualShot[] {
  const safeDur = Math.max(1, durationSec);
  const shotCount = Math.max(1, Math.ceil(safeDur / Math.min(PREFERRED_SHOT_MAX_SEC, Math.max(PREFERRED_SHOT_MIN_SEC, targetShotSec))));
  const perShot = safeDur / shotCount;
  const words = text.split(/\s+/).filter(Boolean);
  const motions: PlannedVisualShot["motion"][] = ["zoom_in", "pan_right", "zoom_out", "pan_left"];
  const shots: PlannedVisualShot[] = [];

  for (let i = 0; i < shotCount; i++) {
    const wStart = Math.floor((i * words.length) / shotCount);
    const wEnd = Math.max(wStart + 1, Math.floor(((i + 1) * words.length) / shotCount));
    const snippet = words.slice(wStart, wEnd).join(" ");
    const chosen = selectSemanticStillForSegment(snippet, chapter, recentIds);
    recentIds.push(chosen.id);
    if (recentIds.length > 6) recentIds.shift();
    shots.push({
      index: i,
      startOffsetSec: Number((i * perShot).toFixed(3)),
      durationSec: Number(perShot.toFixed(3)),
      stillId: chosen.id,
      stillDomain: chosen.domain,
      label: chosen.label,
      textSnippet: snippet,
      motion: motions[i % motions.length],
    });
  }
  return shots;
}

/**
 * P3 — Auditoría semántica y de ritmo previa al render definitivo.
 */
export function auditStoryboardSemantics(shots: readonly PlannedVisualShot[]): {
  ok: boolean;
  totalShots: number;
  maxStillHoldSec: number;
  overlongShots: number;
  strictDomainMismatches: Array<{ stillId: string; domain: string; textSnippet: string }>;
} {
  let maxStillHoldSec = 0;
  let overlongShots = 0;
  const strictDomainMismatches: Array<{ stillId: string; domain: string; textSnippet: string }> = [];

  for (const s of shots) {
    if (s.durationSec > maxStillHoldSec) maxStillHoldSec = s.durationSec;
    if (s.durationSec > ABSOLUTE_MAX_STILL_HOLD_SEC) overlongShots += 1;
    const asset = NEFILIM_STILL_CATALOG.find((a) => a.id === s.stillId);
    if (asset?.strictDomainOnly) {
      const norm = normalizeText(s.textSnippet);
      const hasHit = asset.keywords.some((kw) => norm.includes(normalizeText(kw)));
      if (!hasHit) {
        strictDomainMismatches.push({ stillId: s.stillId, domain: asset.domain, textSnippet: s.textSnippet.slice(0, 120) });
      }
    }
  }

  return {
    ok: overlongShots === 0 && strictDomainMismatches.length === 0,
    totalShots: shots.length,
    maxStillHoldSec: Number(maxStillHoldSec.toFixed(2)),
    overlongShots,
    strictDomainMismatches,
  };
}

/**
 * Directrices artísticas permanentes de Video Podcast Cinema Ultra (Hans, 31-dic-2026):
 * - Alinear la ambición cinematográfica de Video Podcast con Reels y YouTube Long Form.
 * - No abusar de manuscritos, pergaminos, ruinas ni imágenes estáticas.
 * - Priorizar representaciones épicas: personajes, gigantes, seres mitológicos,
 *   comparaciones de escala con humanos y recreaciones de acontecimientos clave.
 */
export const ART_DIRECTION_POLICY = {
  maxManuscriptOrRuinsSharePct: 15,
  minEpicRecreationSharePct: 45,
  preferredShotWindowSec: [PREFERRED_SHOT_MIN_SEC, PREFERRED_SHOT_MAX_SEC] as const,
  maxStillHoldSec: ABSOLUTE_MAX_STILL_HOLD_SEC,
  requireFaceSafeAvatarFraming: true,
  requireBrandConsistency: true,
  requireBurnedInSubtitles: true,
  requireDownloadableSrt: true,
  requireSubtitleVerificationBeforeDelivery: true,
  discloseAiRecreations: true,
} as const;

export type VisualCategory = "epic_recreation" | "manuscript_or_ruins" | "science_or_archive" | "environment_other";

export function classifyStillVisualCategory(asset: StillAsset): VisualCategory {
  if (["img-02", "img-04", "img-06", "img-07", "img-10"].includes(asset.id)) {
    return "manuscript_or_ruins";
  }
  if (["img-13", "img-14", "img-15"].includes(asset.id)) {
    return "science_or_archive";
  }
  if (["img-01", "img-05", "img-08", "img-09", "img-11", "img-12", "img-16"].includes(asset.id)) {
    return "epic_recreation";
  }
  // Assets modernos (p. ej. epic-01..epic-40 de NEFILIM V3): clasificar por dominio/etiqueta.
  if (asset.domain === "paleontology" || asset.domain === "archive_fraud" || asset.domain === "genetics_science") {
    return "science_or_archive";
  }
  if (asset.domain === "hebrew_text" || asset.domain === "levant_arch") {
    return "manuscript_or_ruins";
  }
  if (
    asset.id.startsWith("epic-") ||
    asset.domain === "enochic" ||
    asset.domain === "bronze_warrior" ||
    asset.domain === "megalith_bashan" ||
    asset.domain === "mesopotamia" ||
    asset.domain === "greece" ||
    asset.domain === "nordic" ||
    asset.domain === "mesoamerica" ||
    asset.domain === "qumran" ||
    asset.domain === "cosmic_closing"
  ) {
    return "epic_recreation";
  }
  return "environment_other";
}

export function auditArtDirectionBalance(
  shots: readonly PlannedVisualShot[],
  catalog: readonly StillAsset[] = NEFILIM_STILL_CATALOG,
): {
  totalShots: number;
  epicRecreationPct: number;
  manuscriptOrRuinsPct: number;
  scienceOrArchivePct: number;
  meetsArtDirection: boolean;
  recommendations: string[];
} {
  const total = Math.max(1, shots.length);
  let epic = 0;
  let docs = 0;
  let sci = 0;
  for (const s of shots) {
    const asset = catalog.find((a) => a.id === s.stillId);
    const cat = asset ? classifyStillVisualCategory(asset) : "environment_other";
    if (cat === "epic_recreation") epic += 1;
    else if (cat === "manuscript_or_ruins") docs += 1;
    else if (cat === "science_or_archive") sci += 1;
  }
  const epicRecreationPct = Number(((epic / total) * 100).toFixed(1));
  const manuscriptOrRuinsPct = Number(((docs / total) * 100).toFixed(1));
  const scienceOrArchivePct = Number(((sci / total) * 100).toFixed(1));
  const recommendations: string[] = [];
  if (manuscriptOrRuinsPct > ART_DIRECTION_POLICY.maxManuscriptOrRuinsSharePct) {
    recommendations.push(
      `Reducir manuscritos/ruinas (${manuscriptOrRuinsPct}% > ${ART_DIRECTION_POLICY.maxManuscriptOrRuinsSharePct}%) sustituyendo por recreaciones épicas y comparaciones de escala.`,
    );
  }
  if (epicRecreationPct < ART_DIRECTION_POLICY.minEpicRecreationSharePct) {
    recommendations.push(
      `Elevar recreaciones épicas y personajes (${epicRecreationPct}% < ${ART_DIRECTION_POLICY.minEpicRecreationSharePct}%) añadiendo escenas cinematográficas de gigantes, Vigilantes y acción.`,
    );
  }
  return {
    totalShots: shots.length,
    epicRecreationPct,
    manuscriptOrRuinsPct,
    scienceOrArchivePct,
    meetsArtDirection: recommendations.length === 0,
    recommendations,
  };
}
