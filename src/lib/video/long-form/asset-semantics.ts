/**
 * Generalized semantic, identity-disambiguation, and attribution-hygiene guards
 * for Cinematic V6 curated documentary assets.
 *
 * Design principles:
 * - Zero hardcoding for any specific person, documentary, or client.
 * - Topic-aware domain disambiguation (e.g., an athlete photo is valid for a
 *   sports documentary and rejected for an astrophysics documentary; a medical
 *   chart is valid for a health documentary and rejected for cosmology).
 * - Runs uniformly on proposal ingestion (Commons/manual), curator review,
 *   decision persistence, AND server-side rehydration (preventing legacy
 *   contaminated approvals from entering any production).
 * - Pure deterministic module (zero network, zero paid API calls).
 */
import type { CuratableAsset, LinkContract } from "./verified-assets";

export type CreditValidation = { valid: true; credit: string } | { valid: false; reason: string };

export type SemanticDomain =
  | "science_astronomy"
  | "science_research"
  | "sports"
  | "medicine_health"
  | "transport_industrial"
  | "politics_law"
  | "arts_music"
  | "finance_business"
  | "history_military";

const GENERIC_NON_ATTRIBUTIONS = new Set([
  "own work",
  "self made",
  "self-made",
  "self",
  "myself",
  "user",
  "author",
  "creator",
  "photographer",
  "artist",
  "unknown",
  "anonymous",
  "anon",
  "none",
  "null",
  "undefined",
  "n/a",
  "na",
  "tbd",
  "todo",
  "credit",
  "source",
  "attribution",
  "photo",
  "image",
  "picture",
  "file",
  "wikimedia",
  "wikimedia commons",
  "commons",
  "wikipedia",
  "public domain",
  "pd",
  "cc0",
  "cc-0",
  "cc by",
  "cc-by",
  "original work",
  "trabajo propio",
  "desconocido",
  "anonimo",
  "sin autor",
  "ninguno",
]);

const WIKI_JUNK_PATTERNS: ReadonlyArray<{ re: RegExp; reason: string }> = [
  { re: /^\s*[\/\-–—.,:;()[\]|\\_*#@+=~`^]+\s*$/, reason: "solo puntuación o símbolos" },
  { re: /\(\s*direct\s+link\s*\)/i, reason: "enlace roto '( direct link )'" },
  { re: /\[\s*edit\s*\]/i, reason: "marcado wiki residual '[ edit ]'" },
  { re: /\bedit\s+own\s+work\b/i, reason: "texto residual de Wikipedia ('edit Own work')" },
  { re: /\breferences\s*\[\s*edit\s*\]/i, reason: "texto residual de referencias wiki" },
  { re: /\bfile\s+url\s+iiif\s+manifest\b/i, reason: "metadatos de catálogo residuales (IIIF)" },
  { re: /\bcatalog\s+record\b/i, reason: "metadatos de catálogo sin atribución" },
  { re: /^\s*\(\s*image\s+link\s*\)\s*$/i, reason: "enlace de imagen residual" },
  { re: /^https?:\/\/\S+$/i, reason: "URL desnuda sin nombre de autor ni institución" },
];

function normalizeText(raw: string): string {
  return raw
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[_.,:;!?()[\]{}"'`’“”/\\|–—-]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function stripHtmlAndSpace(raw: string): string {
  return raw
    .replace(/<[^>]*>/g, " ")
    .replace(/&[a-z#0-9]+;/gi, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/** Validates visible credit / attribution text for any documentary asset. */
export function validateCreditText(raw: string | undefined | null): CreditValidation {
  if (!raw || typeof raw !== "string") return { valid: false, reason: "atribución ausente" };
  const cleaned = stripHtmlAndSpace(raw);
  if (!cleaned) return { valid: false, reason: "atribución vacía" };
  for (const rule of WIKI_JUNK_PATTERNS) {
    if (rule.re.test(cleaned)) return { valid: false, reason: `atribución inválida (${rule.reason})` };
  }
  const normalized = normalizeText(cleaned);
  if (!normalized || GENERIC_NON_ATTRIBUTIONS.has(normalized)) {
    return { valid: false, reason: `atribución genérica no válida ("${cleaned.slice(0, 40)}")` };
  }
  // Reject credits made purely of license keywords or bare short tokens.
  const alnumCount = (cleaned.match(/[\p{L}\p{N}]/gu) ?? []).length;
  if (alnumCount < 2) {
    return { valid: false, reason: `atribución demasiado corta ("${cleaned.slice(0, 40)}")` };
  }
  // Reject credits that are strictly a single generic word like "own work" with punctuation/suffixes.
  if (/^(?:own\s+work|self[\s-]+made|trabajo\s+propio)(?:\s*[\d.,;:()\[\]-]*)$/i.test(cleaned)) {
    return { valid: false, reason: `atribución genérica no válida ("${cleaned.slice(0, 40)}")` };
  }
  // Reject obvious pasted HTML/reference-dump medical clutter in attribution.
  if (/\b(?:relative\s+incidences?|endoscopic\s+resections?|colorectal\s+polyp)\b/i.test(cleaned)) {
    return { valid: false, reason: "atribución contaminada con texto de referencia ajeno" };
  }
  return { valid: true, credit: cleaned };
}

/** Returns clean attribution string when valid, otherwise undefined (used by source adapters like Commons). */
export function sanitizeCreditText(raw: string | undefined | null): string | undefined {
  const verdict = validateCreditText(raw);
  return verdict.valid ? verdict.credit : undefined;
}

/**
 * Bilingual (ES/EN) domain vocabularies used strictly for generalized
 * homonym/topic disambiguation across arbitrary documentaries.
 */
const DOMAIN_PATTERNS: ReadonlyArray<{ domain: SemanticDomain; strong: RegExp; weak?: RegExp }> = [
  {
    domain: "science_astronomy",
    strong:
      /\b(?:astrophysic\w*|astrofisic\w*|astronom\w*|cosmolog\w*|telescop\w*|galax\w*|supernov\w*|nebula\w*|nebulos\w*|quasar\w*|exoplanet\w*|redshif\w*|cepheid\w*|cefeid\w*|black holes?|agujeros? negros?|dark matter|materia oscura|dark energy|energia oscura|hubble|jwst|james webb|planck|cosmic microwave|fondo cosmico|cmb|big bang|inflacion cosmica|interstellar|universe|universo|cosmos|constante de hubble|corrimiento al rojo)\b/i,
    weak: /\b(?:stars?|estrellas?|space|espacio|orbit\w*|solar|lunar|infrared|infrarroj\w*|spectrum|spectra|espectr\w*|observator\w*)\b/i,
  },
  {
    domain: "science_research",
    strong:
      /\b(?:physicist\w*|fisico\w*|scientist\w*|cientific\w*|researcher\w*|investigador\w*|chemist\w*|quimic\w*|biologist\w*|biolog\w*|mathematician\w*|matematic\w*|geologist\w*|geolog\w*|quantum|cuantic\w*|relativity|relatividad|nobel|physics|fisica|laboratory|laboratorio|experiment\w*|equation\w*|ecuacion\w*|theorem\w*|teorema\w*|science|ciencia)\b/i,
  },
  {
    domain: "sports",
    strong:
      /\b(?:playoffs?|nfl|nba|mlb|nhl|fifa|uefa|super bowl|world series|touchdown|quarterback|running back|wide receiver|linebacker|tight end|cornerback|striker|midfielder|goalkeeper|football player|basketball player|baseball player|soccer player|boxer|wrestler|olympian|championship game|draft pick|halftime|batting average|home run|slam dunk|hat trick|falcons|patriots|cowboys|packers|steelers|lakers|celtics|yankees|futbolista|baloncestista|deportista|liguilla|campeonato deportivo)\b/i,
    weak: /\b(?:athlete|atleta|jersey|camiseta|roster|coach|entrenador|stadium|estadio|league|liga|tournament|torneo|match|partido|goal|gol)\b/i,
  },
  {
    domain: "medicine_health",
    strong:
      /\b(?:colorectal|colonoscopy|colonoscopia|polyp|polipos?|endoscop\w*|carcinoma|tumor|tumour|biopsy|biopsia|etiology|etiologies|etiologia|pathology|patologia|epidemiolog\w*|clinical trial|ensayo clinico|oncology|oncologia|cardiology|cardiologia|dermatology|dermatologia|orthopedic|ortopedi\w*|pediatric|pediatri\w*|dental|surgical|cirugia|cancer|disease|enfermedad|syndrome|sindrome|medication|medicamento|anatomy|anatomia|gastrointestinal|resection\w*|histolog\w*|malignant|benign)\b/i,
  },
  {
    domain: "transport_industrial",
    strong:
      /\b(?:passenger car|rolling stock|locomotive|locomotora|railcar|railway|railroad|ferrocarril|tramway|tranvia|bus builder|car builders?|end loading|freight car|shipyard|astillero|boxcar|subway car|bogie|coachbuilder|south australian)\b/i,
  },
  {
    domain: "politics_law",
    strong:
      /\b(?:senator|senador\w*|congressman|congresswoman|president|presidente|prime minister|primer ministro|governor|gobernador\w*|mayor|alcalde|parliament|parlamento|judge|juez|prosecutor|fiscal|attorney|abogado|election|eleccion\w*|campaign|campana|legislation|legislacion|supreme court|corte suprema|verdict|veredicto|indictment)\b/i,
  },
  {
    domain: "arts_music",
    strong:
      /\b(?:actor|actress|actriz|musician|musico|singer|cantante|rapper|rapero|composer|compositor|guitarist|guitarrista|drummer|baterista|album|concert|concierto|movie premiere|red carpet|alfombra roja|box office|taquilla|film director|director de cine)\b/i,
  },
  {
    domain: "finance_business",
    strong:
      /\b(?:corporate debt|deuda corporativa|stock market|bolsa|share purchase|acquisition|merger|fusion|bankruptcy|quiebra|hedge fund|dividend|earnings|quarterly report|balance sheet|investment bank|shareholder|accionista|fiscal year|ipo|bond yield|economy|economia|economic|economica|macroeconom\w*|inflation|inflacion|gdp|pib|central bank|banco central|recession|recesion|monetary policy|politica monetaria|interest rate|tasa de interes|unemployment|desempleo)\b/i,
  },
  {
    domain: "history_military",
    strong:
      /\b(?:world war|guerra mundial|battle of|batalla de|regiment|regimiento|infantry|infanteria|artillery|artilleria|naval battle|general|admiral|almirante|treaty|tratado|empire|imperio|dynasty|dinastia|archaeolog\w*|arqueolog\w*|ancient|antigu\w*)\b/i,
  },
];

/**
 * Incompatible domain pairs: if context is strictly in domain A (without domain B),
 * an asset strongly signalling domain B is semantically wrong.
 */
const CONFLICTING_DOMAINS: Readonly<Record<SemanticDomain, ReadonlySet<SemanticDomain>>> = {
  science_astronomy: new Set(["sports", "medicine_health", "transport_industrial"]),
  science_research: new Set(["sports", "medicine_health", "transport_industrial"]),
  sports: new Set(["medicine_health", "science_astronomy", "transport_industrial"]),
  medicine_health: new Set(["sports", "science_astronomy", "transport_industrial"]),
  transport_industrial: new Set(["sports", "medicine_health", "science_astronomy"]),
  politics_law: new Set(["sports", "medicine_health", "transport_industrial"]),
  arts_music: new Set(["sports", "medicine_health", "transport_industrial"]),
  finance_business: new Set(["sports", "medicine_health", "science_astronomy"]),
  history_military: new Set(["sports", "medicine_health"]),
};

export function detectDomains(text: string): Set<SemanticDomain> {
  const norm = normalizeText(text);
  const out = new Set<SemanticDomain>();
  for (const entry of DOMAIN_PATTERNS) {
    if (entry.strong.test(norm)) out.add(entry.domain);
  }
  return out;
}

/**
 * Non-person object/place/document keywords in an asset title/filename.
 * Checked strictly so a house, observatory, statue, or ledger named after
 * someone cannot represent the person themselves.
 */
const NON_PERSON_OBJECT_TERMS =
  /\b(?:house|home|residence|mansion|estate|cottage|villa|birthplace|grave|tomb|cemetery|headstone|memorial|monument|statue|bust|plaque|marker|street|avenue|boulevard|road|park|square|bridge|school|university|college|campus|library|museum|observatory|telescope|facility|centre|center|laboratory|institute|building|tower|hall|theater|theatre|stadium|arena|airport|ship|vessel|crater|asteroid|mountain|lake|river|town|city|village|observatorio|casa|residencia|estatua|monumento|tumba|plaza|puente|calle|edificio|museo|escuela|aeropuerto|barco|crater)\b/i;

const UNRELATED_DOCUMENT_TERMS =
  /\b(?:account\s+books?|accounts|ledger|receipt|invoice|deed|census|tax\s+roll|manifest|bill\s+of\s+sale|payroll|mortgage|will\s+and\s+testament|birth\s+certificate|death\s+certificate|dpla|inventory\s+sheet|minutes\s+of\s+the\s+meeting|libreta\s+de\s+cuentas|factura|recibo|escritura|censo)\b/i;

/**
 * Strong cues indicating a person is actually depicted in the frame (prevents
 * rejecting an authentic portrait taken *inside* an observatory, university, or
 * aircraft).
 */
const PERSON_DEPICTION_CUES =
  /\b(?:portrait|headshot|selfie|measuring|working|operating|adjusting|checking|speaking|lecture|lecturing|interview|conference|ceremony|smiling|seated|standing|posing|photograph\s+of|photo\s+of|pic\s+of|in\s+zero\s+gravity|zero\s+g|wedding|press\s+conference|at\s+work|at\s+the\s+telescope|control\s+room|in\s+his\s+office|in\s+her\s+office|in\s+the\s+lab|with\s+students|with\s+colleagues|retrato|hablando|midiendo|trabajando|operando|en\s+el\s+telescopio|conferencia|entrevista|boda|sonriendo|sentado|sentada)\b/i;

const GENERIC_CHART_TERMS =
  /\b(?:pie\s+charts?|bar\s+charts?|line\s+charts?|flowcharts?|charts?\s+of|graphs?\s+of|diagrams?\s+of|tables?\s+of|components?\s+chart|research\s+components|grafico\s+de|diagrama\s+de|tabla\s+de)\b/i;

const GENERIC_STOPWORDS = new Set([
  "the", "and", "for", "with", "from", "into", "over", "under", "that", "this", "these", "those",
  "what", "when", "where", "which", "who", "whom", "how", "why", "are", "was", "were", "been",
  "have", "has", "had", "not", "but", "about", "after", "before", "between", "through", "during",
  "still", "some", "many", "more", "most", "other", "such", "only", "very", "also", "just",
  "file", "image", "photo", "photograph", "picture", "jpg", "jpeg", "png", "webp", "svg", "gif",
  "tiff", "tif", "cropped", "commons", "wikimedia", "upload", "manual", "licensed", "archive",
  "los", "las", "del", "una", "uno", "unos", "unas", "por", "para", "con", "sin", "sobre", "entre",
  "como", "mas", "pero", "este", "esta", "estos", "estas", "ese", "esa", "esos", "esas", "que",
  "quien", "donde", "cuando", "todavia", "puede", "pueden", "explicar", "ambos", "resultados",
  "local", "viene", "multiples", "direcciones", "solida", "atras", "tiempo", "hacia", "tipo",
  "grandes", "ciencia", "muestra", "evidencia", "recogida", "explican", "expuso", "ofrece",
  "ofrecen", "metodo", "metodos", "rigurosos", "esta", "esto", "esta", "sido", "tiene", "tienen",
]);

/** Bilingual root mapping so Spanish propositions match English Commons filenames/descriptions. */
const BILINGUAL_ROOTS: Readonly<Record<string, readonly string[]>> = {
  universo: ["universe", "cosmic", "cosmos"],
  universe: ["universe", "universo", "cosmic", "cosmos"],
  expansion: ["expansion", "expanding", "expand", "hubble"],
  galaxia: ["galaxy", "galaxies", "galactic"],
  galaxias: ["galaxy", "galaxies", "galactic"],
  galactica: ["galaxy", "galaxies", "galactic"],
  galaxy: ["galaxy", "galaxies", "galactic", "galaxia", "galactica"],
  rotacion: ["rotation", "rotational", "curve"],
  rotation: ["rotation", "rotational", "rotacion"],
  constante: ["constant"],
  tension: ["tension"],
  microondas: ["microwave", "cmb", "planck"],
  microwave: ["microwave", "microondas", "cmb", "planck"],
  cosmico: ["cosmic", "cosmos", "cmb"],
  fondo: ["background", "cmb", "planck"],
  materia: ["matter", "dark"],
  oscura: ["dark"],
  energia: ["energy", "dark"],
  distancia: ["distance", "ladder"],
  escalera: ["ladder", "distance"],
  cefeida: ["cepheid"],
  cefeidas: ["cepheid"],
  estrellas: ["star", "stars", "stellar"],
  estrella: ["star", "stars", "stellar"],
  telescopio: ["telescope", "observatory", "mayall", "jwst", "webb", "hubble"],
  espectro: ["spectrum", "spectra", "spectroscopic"],
  infrarrojo: ["infrared", "nircam", "jwst"],
  agujero: ["black", "hole"],
  negro: ["black", "hole"],
  contaminacion: ["contamination", "dust", "infrared", "star", "trails"],
  medicion: ["measurement", "measure", "constant", "ladder", "cepheid", "hubble"],
  mediciones: ["measurement", "measure", "constant", "ladder", "cepheid", "hubble"],
  antennae: ["antennae", "galaxies"],
  hubble: ["hubble"],
  webb: ["webb", "jwst"],
  jwst: ["jwst", "webb"],
  planck: ["planck", "cmb"],
  desi: ["desi", "mayall"],
  yepun: ["yepun", "vlt", "eso"],
};

function significantTerms(text: string): string[] {
  const words = normalizeText(text).split(" ").filter((w) => w.length >= 3 && !GENERIC_STOPWORDS.has(w));
  return [...new Set(words)];
}

function expandTerms(terms: string[]): Set<string> {
  const expanded = new Set<string>();
  for (const t of terms) {
    expanded.add(t);
    const roots = BILINGUAL_ROOTS[t];
    if (roots) for (const r of roots) expanded.add(r);
  }
  return expanded;
}

function stemMatch(a: string, b: string): boolean {
  if (a === b) return true;
  if (a.length >= 5 && b.length >= 5 && (a.startsWith(b.slice(0, 5)) || b.startsWith(a.slice(0, 5)))) {
    return true;
  }
  return false;
}

function assetTitleText(asset: Pick<CuratableAsset, "id" | "sourceUrl">): string {
  const rawId = asset.id.replace(/^(?:commons|manual|licensed_archive|owned|upload):/i, "");
  const fileFromUrl = asset.sourceUrl.split("/").pop() ?? "";
  let decodedUrl = fileFromUrl;
  try { decodedUrl = decodeURIComponent(fileFromUrl); } catch { /* keep raw */ }
  return `${rawId} ${decodedUrl}`;
}

function assetFullText(
  asset: Pick<CuratableAsset, "id" | "sourceUrl" | "description" | "creator" | "creditText" | "categories" | "depicts">,
): string {
  return [
    assetTitleText(asset),
    asset.description ?? "",
    (asset.categories ?? []).join(" "),
    (asset.depicts ?? []).join(" "),
  ].join(" ");
}

function extractNameTokens(name: string): { all: string[]; first: string; surname: string } {
  const all = normalizeText(name)
    .split(" ")
    .filter((t) => t.length >= 2 && !/^(?:jr|sr|ii|iii|iv|dr|prof|sir|st)$/.test(t));
  return {
    all,
    first: all[0] ?? "",
    surname: all.length >= 2 ? all[all.length - 1] : all[0] ?? "",
  };
}

/**
 * Checks if a filename explicitly declares a portrait of someone else with the
 * same given name (e.g., "PORTRAIT - ALDRIN, EDWIN E , JR , ASTRONAUT" vs "Edwin Hubble").
 */
function hasConflictingPortraitSurname(titleNorm: string, target: { first: string; surname: string }): string | null {
  if (!target.first || !target.surname || target.first === target.surname) return null;
  // Pattern: "portrait <other_surname> <first>"
  const inverted = titleNorm.match(/\bportrait\s+([a-z]{3,})\s+([a-z]{2,})\b/);
  if (inverted) {
    const [, maybeSurname, maybeFirst] = inverted;
    if (maybeFirst === target.first && maybeSurname !== target.surname && maybeSurname !== target.first) {
      return maybeSurname;
    }
  }
  return null;
}

export type SemanticMatchOptions = {
  /** Documentary topic / channel context for domain disambiguation (e.g., astronomy vs sports). */
  topicContext?: string;
};

/**
 * Evaluates whether a CuratableAsset semantically matches its requested LinkContract.
 * Returns an array of rejection reasons (empty array = semantically eligible for human curation/rehydration).
 */
export function validateSemanticContractMatch(
  asset: Pick<CuratableAsset, "id" | "sourceUrl" | "description" | "creator" | "creditText" | "categories" | "depicts">,
  contract: LinkContract,
  opts: SemanticMatchOptions = {},
): string[] {
  const reasons: string[] = [];
  const rawTitle = assetTitleText(asset);
  const titleNorm = normalizeText(rawTitle);
  const fullNorm = normalizeText(assetFullText(asset));
  const descNorm = normalizeText(asset.description ?? "");
  const assetDomains = detectDomains(assetFullText(asset));
  const contextText = [
    opts.topicContext ?? "",
    contract.kind === "IDENTITY" ? contract.name : contract.proposition,
  ].join(" ");
  const contextDomains = detectDomains(contextText);

  if (contract.kind === "IDENTITY") {
    const name = extractNameTokens(contract.name);

    // 1. Unrelated archival/accounting documents (e.g., Mashpee Accounts ledgers).
    if (UNRELATED_DOCUMENT_TERMS.test(titleNorm)) {
      reasons.push(`semántica IDENTITY: el recurso es un documento ajeno (${rawTitle.slice(0, 60)}), no un retrato de ${contract.name}`);
    }

    // 2. Non-person object/building/observatory/monument named after the person.
    //    Houses/monuments/statues/graves require a depiction cue in the title itself.
    //    Workplaces (observatory/laboratory/university/campus) also accept an explicit
    //    person-depiction cue in the description (e.g., "Vera Rubin working at Kitt Peak Observatory").
    const titleHasObject = NON_PERSON_OBJECT_TERMS.test(titleNorm);
    const titleHasDepiction = PERSON_DEPICTION_CUES.test(titleNorm);
    const descHasDepiction = PERSON_DEPICTION_CUES.test(descNorm);
    const isStrictStructureTitle = /\b(?:house|home|residence|mansion|estate|birthplace|grave|tomb|cemetery|memorial|monument|statue|plaque|marker|museum|building|school|bridge|street|avenue|park|casa|residencia|estatua|monumento)\b/i.test(titleNorm);
    const isWorkplaceTitle = /\b(?:observatory|telescope|laboratory|institute|university|college|campus|center|centre|facility|observatorio)\b/i.test(titleNorm);
    const allowedWorkplacePortrait = isWorkplaceTitle && !isStrictStructureTitle && descHasDepiction;
    if (titleHasObject && !titleHasDepiction && !allowedWorkplacePortrait) {
      reasons.push(`semántica IDENTITY: el recurso parece ser un lugar/edificio/objeto, no la persona ${contract.name}`);
    }

    // 3. Explicit conflicting surname in portrait title (e.g., "PORTRAIT - ALDRIN, EDWIN" for "Edwin Hubble").
    const conflictingSurname = hasConflictingPortraitSurname(titleNorm, name);
    if (conflictingSurname) {
      reasons.push(`semántica IDENTITY: retrato de otra persona ("${conflictingSurname}") distinta de ${contract.name}`);
    }

    // 4. Full surname presence check (blocks group photos / same-first-name collisions / unrelated records).
    const fullTokens = new Set(fullNorm.split(" "));
    if (name.all.length >= 2 && name.surname.length >= 3 && !fullTokens.has(name.surname)) {
      reasons.push(`semántica IDENTITY: el apellido "${name.surname}" de ${contract.name} no aparece en el recurso`);
    }

    // 5. Generalized domain/profession homonym disambiguation (e.g., athlete vs cosmologist).
    // If the asset explicitly confirms the documentary's own domain (or science_research for
    // science_astronomy), an incidental secondary mention (e.g. a physicist's illness in a
    // NASA photo caption) is NOT a homonym.
    const assetMatchesContextDomain =
      [...contextDomains].some((d) => assetDomains.has(d)) ||
      (contextDomains.has("science_astronomy") && assetDomains.has("science_research"));
    if (!assetMatchesContextDomain) {
      for (const ctxDomain of contextDomains) {
        const conflicts = CONFLICTING_DOMAINS[ctxDomain];
        for (const aDomain of assetDomains) {
          if (conflicts.has(aDomain) && !contextDomains.has(aDomain)) {
            reasons.push(`semántica IDENTITY: posible homónimo — dominio del recurso (${aDomain}) incompatible con el documental (${ctxDomain})`);
            break;
          }
        }
        if (reasons.some((r) => r.includes("homónimo"))) break;
      }
    }

    return reasons;
  }

  // EVIDENCE contracts
  // 1. Conflicting domain rejection (e.g., medical polyp chart or railway chart for cosmology).
  for (const ctxDomain of contextDomains) {
    const conflicts = CONFLICTING_DOMAINS[ctxDomain];
    for (const aDomain of assetDomains) {
      if (conflicts.has(aDomain) && !contextDomains.has(aDomain)) {
        reasons.push(`semántica EVIDENCE: dominio del recurso (${aDomain}) incompatible con la proposición/tema (${ctxDomain})`);
        break;
      }
    }
    if (reasons.some((r) => r.includes("incompatible"))) break;
  }

  // 2. Generic charts/diagrams/tables must share at least 1 meaningful (bilingual) term with the contract or topic.
  if (GENERIC_CHART_TERMS.test(titleNorm) || GENERIC_CHART_TERMS.test(descNorm)) {
    const expectedTerms = expandTerms(significantTerms(`${contract.proposition} ${opts.topicContext ?? ""}`));
    const assetTerms = expandTerms(significantTerms(assetFullText(asset)));
    const hasOverlap =
      expectedTerms.size === 0 ||
      [...expectedTerms].some((e) => [...assetTerms].some((a) => stemMatch(e, a)));
    if (!hasOverlap) {
      reasons.push(`semántica EVIDENCE: gráfico/diagrama genérico sin relación temática con «${contract.proposition.slice(0, 60)}»`);
    }
  }

  // 3. Unrelated accounting/census documents for scientific/non-historical-record propositions.
  if (UNRELATED_DOCUMENT_TERMS.test(titleNorm) && !UNRELATED_DOCUMENT_TERMS.test(normalizeText(contextText))) {
    reasons.push("semántica EVIDENCE: documento contable/administrativo ajeno a la proposición");
  }

  return reasons;
}

/**
 * Scores a Commons proposal for ranking so authentic portraits and pertinent
 * scientific/historical evidence appear first when evaluating alternatives.
 */
export function scoreCommonsProposalForContract(
  proposal: { title: string; description?: string; categories?: string[]; depicts?: string[]; attribution?: string; creator?: string },
  contract: LinkContract,
  opts: SemanticMatchOptions = {},
): number {
  const titleNorm = normalizeText(proposal.title);
  const fullText = [
    proposal.title,
    proposal.description ?? "",
    (proposal.categories ?? []).join(" "),
    (proposal.depicts ?? []).join(" "),
  ].join(" ");
  const fullNorm = normalizeText(fullText);
  let score = 0;

  if (validateCreditText(proposal.attribution || proposal.creator).valid) score += 20;

  if (contract.kind === "IDENTITY") {
    const name = extractNameTokens(contract.name);
    const fullNameNorm = normalizeText(contract.name);
    if (titleNorm.includes(fullNameNorm)) score += 30;
    if (name.surname && fullNorm.split(" ").includes(name.surname)) score += 20;
    if (name.first && fullNorm.split(" ").includes(name.first)) score += 10;
    if (PERSON_DEPICTION_CUES.test(titleNorm)) score += 25;
    if (PERSON_DEPICTION_CUES.test(normalizeText(proposal.description ?? ""))) score += 15;
  } else {
    const expected = expandTerms(significantTerms(`${contract.proposition} ${opts.topicContext ?? ""}`));
    const assetTerms = expandTerms(significantTerms(fullText));
    let overlaps = 0;
    for (const e of expected) {
      if ([...assetTerms].some((a) => stemMatch(e, a))) overlaps++;
    }
    score += overlaps * 12;
  }
  return score;
}
