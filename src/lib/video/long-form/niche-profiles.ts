/**
 * Cinematic Engine V6 — Inteligencia Narrativa y Dirección de Fotografía por Nicho.
 *
 * Un único motor documental central parametrizado por 7 nichos editoriales
 * (+ `general` como respaldo retrocompatible). Puro y determinista: sin red,
 * sin dependencias externas y sin alterar precios, cuotas ni controles de
 * facturación.
 *
 * Cada nicho define:
 * - Criterios narrativos (gancho, estructura en 3 actos, retención, puentes y cierre).
 * - Identidad visual del documental (Biblia Visual: paleta, iluminación, óptica,
 *   composición, cadencia de cámara y look de armonía dentro de `validateDirection`).
 * - Restricciones negativas para evitar imágenes genéricas o ajenas a la narración.
 * - Perfil musical compatible con el catálogo curado existente (USD 0).
 */
import type { SceneLook, ShotScaleName } from "../../../../remotion/long-form-direction";
import type { SequenceRole } from "./sequence-intent";

export const DOCUMENTARY_NICHES = [
  "history",
  "science_universe",
  "mystery",
  "nature",
  "education",
  "technology",
  "biography",
  "general",
] as const;

export type DocumentaryNiche = (typeof DOCUMENTARY_NICHES)[number];

export type CameraCadence = "contemplative" | "measured" | "investigative" | "dynamic";

export type NicheProfile = {
  id: DocumentaryNiche;
  labelEs: string;
  labelEn: string;
  shortDescriptionEs: string;
  /** Prioridad de fuentes para research.ts (sin ampliar el gasto fuera de política). */
  researchPriority: string;
  /** Criterios narrativos y de retención para documentary-script.ts. */
  narrative: {
    hookDirective: string;
    actStructureDirective: string;
    transitionDirective: string;
    conclusionDirective: string;
    epistemicRule: string;
  };
  /** Dirección de fotografía y Biblia Visual compartida entre todos los planos del documental. */
  cinematography: {
    lighting: string;
    palette: string;
    lensAndDepth: string;
    composition: string;
    cadence: CameraCadence;
    /** Armonía cromática sutil (sin `preset` de época, válida en `validateDirection` para todo material). */
    harmonyLook: Pick<SceneLook, "contrast" | "saturation" | "vignette">;
    preferredMotifs: string[];
    negativeConstraints: string[];
  };
  /** Estilo musical para el catálogo curado existente (`src/lib/providers/music/tone.ts`). */
  music: {
    styleHint: string;
    baseGain: number;
    climaxGain: number;
    reflectionGain: number;
    crossfadeSeconds: number;
  };
};

export type DocumentaryVisualBible = {
  niche: DocumentaryNiche;
  nicheLabel: string;
  topic: string;
  palette: string;
  lighting: string;
  lensAndDepth: string;
  composition: string;
  cadence: CameraCadence;
  harmonyLook: Pick<SceneLook, "contrast" | "saturation" | "vignette">;
  preferredMotifs: string[];
  negativeConstraints: string[];
  musicStyleHint: string;
};

export const NICHE_PROFILES: Record<DocumentaryNiche, NicheProfile> = {
  history: {
    id: "history",
    labelEs: "Documental histórico",
    labelEn: "Historical Documentary",
    shortDescriptionEs: "Civilizaciones, conflictos, archivos y reconstrucciones con rigor de época.",
    researchPriority:
      "Prioritize primary chronicles, archaeological excavations, museums, UNESCO records, and peer-reviewed historiography. Distinguish attested dates from later legend.",
    narrative: {
      hookDirective:
        "Open in a specific historical moment, physical place, or consequential decision before stepping back to explain why it changed history.",
      actStructureDirective:
        "Act I: concrete turning-point hook and historical stakes; Act II: escalating causes, constraints, and human/material friction across chapters; Act III: decisive climax and documented aftermath.",
      transitionDirective:
        "Bridge chapters through cause-and-effect consequences, dates, or shifting locations rather than generic 'next we will see' announcements.",
      conclusionDirective:
        "Close by connecting the verified historical outcome to its enduring legacy or surviving physical evidence.",
      epistemicRule:
        "Never invent dialogue, anachronistic technology, or unattested battles; separate contemporary accounts from modern interpretation.",
    },
    cinematography: {
      lighting: "directional chiaroscuro, warm tungsten or overcast natural daylight, atmospheric dust and architectural shadows",
      palette: "earthy ochre, weathered stone, aged parchment, muted bronze, deep slate shadows",
      lensAndDepth: "35mm anamorphic documentary glass, medium-shallow depth of field, grounded eye-level perspective",
      composition: "architectural leading lines, rule-of-thirds negative space, tactile textures of stone, wood, maps, and artifacts",
      cadence: "measured",
      harmonyLook: { contrast: 1.05, saturation: 0.92, vignette: 0.2 },
      preferredMotifs: ["aerial topography of historical terrain", "weathered stone architecture", "period artifacts and manuscripts", "atmospheric landscapes at dusk"],
      negativeConstraints: [
        "modern clothing",
        "smartphones",
        "neon signs",
        "modern cars",
        "cartoon or plastic CGI look",
        "generic office stock footage",
      ],
    },
    music: {
      styleHint: "documental épico histórico orquestal sobrio",
      baseGain: 0.95,
      climaxGain: 1.25,
      reflectionGain: 0.8,
      crossfadeSeconds: 2.0,
    },
  },

  science_universe: {
    id: "science_universe",
    labelEs: "Ciencia y universo",
    labelEn: "Science & Universe",
    shortDescriptionEs: "Cosmología, física, espacio y grandes preguntas científicas con rigor visual.",
    researchPriority:
      "Prioritize space agencies (NASA, ESA, JWST, CERN), peer-reviewed astrophysics/physics journals, observatories, and university press releases. Separate observed measurements from open hypotheses.",
    narrative: {
      hookDirective:
        "Open with a mind-bending verified observation, cosmic paradox, or measurement that breaks everyday intuition and poses the core scientific question.",
      actStructureDirective:
        "Act I: observable anomaly and why current physics struggles; Act II: progressive chapters moving from tangible scale analogies to competing scientific models and real instruments/experiments; Act III: frontier limits and what upcoming observations can actually test.",
      transitionDirective:
        "Connect chapters by escalating scale (quantum to cosmic) or by showing how solving one measurement exposed a deeper anomaly.",
      conclusionDirective:
        "Synthesize what is measured with certainty versus what remains genuinely unsolved—leaving wonder anchored in scientific honesty.",
      epistemicRule:
        "Distinguish empirical observation from theoretical speculation (e.g., dark matter, multiverse, quantum gravity); cite real missions and numbers without exaggerating.",
    },
    cinematography: {
      lighting: "high-contrast deep-space rim light, volumetric cosmic glow, crisp blue-hour atmospheric light and clean laboratory key lighting",
      palette: "deep obsidian void, sapphire cobalt, nebula amber, silver starlight, subtle teal accents",
      lensAndDepth: "wide-angle cinema optics for cosmic scale, macro optics for physical phenomena, deep focus with crisp highlights",
      composition: "monumental scale contrast, astronomical symmetry, clean framing with deep dark skies and luminous focal points",
      cadence: "contemplative",
      harmonyLook: { contrast: 1.07, saturation: 1.03, vignette: 0.22 },
      preferredMotifs: [
        "extreme Earth analogs (hydrothermal vents, salt flats, polar ice, desert craters)",
        "precision physics laboratories, optical benches and cleanroom instruments",
        "microscopic biology, cellular structures and extremophile ecosystems",
        "archival scientific charts, planetary topography and light-refraction macro studies",
        "deep-space cosmic structures with varied scale and composition",
      ],
      negativeConstraints: [
        "sci-fi spaceships or aliens",
        "cheesy glowing holographic UI text",
        "stock people pointing at fake floating equations",
        "cartoon planets",
        "repetitive radio telescope dishes when not explicitly narrated",
      ],
    },
    music: {
      styleHint: "documental ciencia espacio universo ambiental cinematográfico",
      baseGain: 1.0,
      climaxGain: 1.3,
      reflectionGain: 0.85,
      crossfadeSeconds: 2.4,
    },
  },

  mystery: {
    id: "mystery",
    labelEs: "Misterios e investigación",
    labelEn: "Mysteries & Investigation",
    shortDescriptionEs: "Enigmas documentados, pistas reales, hipótesis contrastadas y tensión sostenida.",
    researchPriority:
      "Prioritize official reports, declassified archives, investigative journalism, forensic records, and documented testimonies. Clearly document the provenance of every claim and what remains unverified.",
    narrative: {
      hookDirective:
        "Open with the exact documented anomaly, disappearance, or unexplained record—concrete time, place, and contradiction—with zero clickbait hype.",
      actStructureDirective:
        "Act I: documented incident and primary contradiction; Act II: methodical examination of physical clues, competing hypotheses, and debunked leads; Act III: strongest surviving explanation vs genuinely unresolved evidence.",
      transitionDirective:
        "Transition by closing one lead with concrete evidence and immediately surfacing the next unanswered anomaly.",
      conclusionDirective:
        "Deliver an honest verdict separating proven facts, probable explanations, and open questions without fabricating a fake twist.",
      epistemicRule:
        "Never present rumors, legends, or uncorroborated testimonies as established fact; keep uncertainty explicit.",
    },
    cinematography: {
      lighting: "low-key moody lighting, mist-diffused streetlights, cool shadows with isolated warm practical highlights",
      palette: "deep charcoal, cold fog blue, muted amber highlights, desaturated nocturnal tones",
      lensAndDepth: "50mm prime shallow depth of field, tense off-center framing, slow deliberate reveals",
      composition: "environmental emptiness, framed corridors, foggy coastlines, tactile clue details, stark silhouettes",
      cadence: "investigative",
      harmonyLook: { contrast: 1.08, saturation: 0.88, vignette: 0.26 },
      preferredMotifs: ["foggy nocturnal environments", "empty archival corridors", "tactile physical locations and weather", "dramatic architectural shadows"],
      negativeConstraints: [
        "horror monsters or gore",
        "hooded hackers or cheesy skull graphics",
        "bright smiling stock models",
        "crime reenactment violence",
      ],
    },
    music: {
      styleHint: "misterio suspenso documental investigación tensión",
      baseGain: 0.95,
      climaxGain: 1.28,
      reflectionGain: 0.78,
      crossfadeSeconds: 1.8,
    },
  },

  nature: {
    id: "nature",
    labelEs: "Naturaleza y vida salvaje",
    labelEn: "Nature & Wildlife",
    shortDescriptionEs: "Ecosistemas, fauna, océanos y fenómenos naturales con fotografía inmersiva.",
    researchPriority:
      "Prioritize ecological field studies, conservation organizations, marine biology institutes, and natural history museums. Verify exact habitats, biomes, and species behavior.",
    narrative: {
      hookDirective:
        "Open inside a vivid sensory habitat moment—an extraordinary survival strategy, migration, or natural force—before revealing the ecological stakes.",
      actStructureDirective:
        "Act I: sensory immersion and biological puzzle; Act II: environmental pressures, biome interdependence, and seasonal/behavioral turning points; Act III: ecological equilibrium and wider planetary meaning.",
      transitionDirective:
        "Move fluidly from micro behavior to macro landscape, following ecological chains (predator, prey, climate, terrain).",
      conclusionDirective:
        "Return to the opening ecosystem with transformed perspective on its fragility and precision.",
      epistemicRule:
        "Keep species, continents, climates, and biomes strictly accurate—never mix captive animals or mismatched habitats.",
    },
    cinematography: {
      lighting: "golden hour natural sunbeams, crisp underwater caustics, overcast forest diffusion, authentic atmospheric weather",
      palette: "rich emerald greens, deep ocean teal, warm savanna gold, volcanic basalt, crisp sky tones",
      lensAndDepth: "telephoto wildlife compression (200mm look) alternating with sweeping wide aerial landscape frames",
      composition: "clean horizon lines, foreground foliage framing, patient observation of natural motion",
      cadence: "contemplative",
      harmonyLook: { contrast: 1.04, saturation: 1.05, vignette: 0.14 },
      preferredMotifs: ["wide untamed landscapes", "authentic wildlife in matching habitat", "macro botanical and weather textures", "oceanic and atmospheric phenomena"],
      negativeConstraints: [
        "zoo cages or fences",
        "urban buildings in wild scenes",
        "wrong continent fauna",
        "oversaturated fake neon nature",
      ],
    },
    music: {
      styleHint: "naturaleza documental emotivo acústico cinematográfico",
      baseGain: 0.95,
      climaxGain: 1.2,
      reflectionGain: 0.85,
      crossfadeSeconds: 2.2,
    },
  },

  education: {
    id: "education",
    labelEs: "Educación y divulgación",
    labelEn: "Education & Explainer",
    shortDescriptionEs: "Conceptos complejos explicados con claridad visual, analogías y rigor.",
    researchPriority:
      "Prioritize textbooks, university lectures, empirical meta-analyses, and established reference institutions. Verify formulas, statistics, and historical attribution.",
    narrative: {
      hookDirective:
        "Start with a relatable paradox or everyday phenomenon the viewer thinks they understand—then expose the surprising mechanism underneath.",
      actStructureDirective:
        "Act I: intuitive puzzle and concrete stakes; Act II: step-by-step mental model building from concrete examples to general principles, checking misconceptions along the way; Act III: synthesis showing how the principle unlocks real-world understanding.",
      transitionDirective:
        "Use explicit conceptual handoffs: once one building block clicks, test it against an edge case that motivates the next chapter.",
      conclusionDirective:
        "Recap the core mental model cleanly in one memorable concrete insight without filler repetition.",
      epistemicRule:
        "Explain simplifications honestly; never present heuristics or metaphors as literal proof.",
    },
    cinematography: {
      lighting: "clean studio daylight, crisp high-legibility lighting, warm editorial natural light",
      palette: "balanced neutral slate, warm ivory, crisp sapphire accents, natural daylight tones",
      lensAndDepth: "35mm–50mm clean editorial optics, sharp subject separation, uncluttered backgrounds",
      composition: "clean geometric framing, clear visual hierarchy, tangible real-world analogies and objects",
      cadence: "measured",
      harmonyLook: { contrast: 1.03, saturation: 0.98, vignette: 0.12 },
      preferredMotifs: ["tangible physical demonstrations", "clean architectural and laboratory settings", "real-world mechanisms and objects", "clear scale comparisons"],
      negativeConstraints: [
        "cluttered illegible text overlays",
        "cheesy clip-art icons",
        "generic corporate handshake stock",
        "chaotic dark lighting",
      ],
    },
    music: {
      styleHint: "educativo documental moderno curioso limpio",
      baseGain: 0.85,
      climaxGain: 1.08,
      reflectionGain: 0.75,
      crossfadeSeconds: 1.6,
    },
  },

  technology: {
    id: "technology",
    labelEs: "Tecnología e ingeniería",
    labelEn: "Technology & Engineering",
    shortDescriptionEs: "Sistemas, innovación, IA, infraestructura y hazañas de ingeniería.",
    researchPriority:
      "Prioritize engineering papers, RFCs, official technical documentation, hardware teardowns, and industry benchmarks. Verify specs, dates, and real-world constraints.",
    narrative: {
      hookDirective:
        "Open with the engineering bottleneck, real-world failure, or seemingly impossible performance constraint that forced a breakthrough.",
      actStructureDirective:
        "Act I: hard engineering constraint and stakes; Act II: how the architecture works under the hood, trade-offs, bottlenecks, and real-world deployment friction; Act III: systemic impact and next technical limits.",
      transitionDirective:
        "Move from problem → mechanism → unintended bottleneck → next layer of engineering.",
      conclusionDirective:
        "Ground the conclusion in realistic engineering trade-offs rather than hype or utopia.",
      epistemicRule:
        "Verify numbers, benchmarks, and timelines; distinguish shipped systems from research prototypes.",
    },
    cinematography: {
      lighting: "precision architectural lighting, crisp cool-neutral highlights with warm industrial accents, macro hardware sheen",
      palette: "graphite, titanium silver, deep steel blue, controlled cyan/amber indicator accents",
      lensAndDepth: "macro detail optics for silicon/mechanics alternating with crisp wide industrial/data-center architecture",
      composition: "precision symmetry, clean technical depth, authentic engineering environments",
      cadence: "dynamic",
      harmonyLook: { contrast: 1.06, saturation: 0.96, vignette: 0.16 },
      preferredMotifs: ["precision hardware and silicon macro details", "modern server/industrial infrastructure", "engineering workspaces and test facilities", "clean urban/energy networks"],
      negativeConstraints: [
        "green falling matrix code",
        "glowing blue brain clichés",
        "hooded cartoon hackers",
        "fake futuristic holograms with gibberish text",
      ],
    },
    music: {
      styleHint: "tecnología documental electrónico minimalista moderno",
      baseGain: 0.9,
      climaxGain: 1.18,
      reflectionGain: 0.78,
      crossfadeSeconds: 1.6,
    },
  },

  biography: {
    id: "biography",
    labelEs: "Biografías y perfiles",
    labelEn: "Biography & Profiles",
    shortDescriptionEs: "Trayectorias humanas, decisiones críticas y contexto histórico-personal.",
    researchPriority:
      "Prioritize primary letters, interviews, accredited biographies, institutional archives, and contemporary press. Verify chronology, quotes, and documented actions.",
    narrative: {
      hookDirective:
        "Begin at a defining personal crisis or pivotal decision—revealing character under pressure before tracing how they arrived there.",
      actStructureDirective:
        "Act I: defining crossroads and character tension; Act II: formative constraints, breakthroughs, rivalries, and personal cost; Act III: culmination and honest reckoning with legacy.",
      transitionDirective:
        "Bridge chapters through pivotal decisions, shifting environments, and turning points in the subject's trajectory.",
      conclusionDirective:
        "Synthesize the human tension that defined their life and what endures beyond mythmaking.",
      epistemicRule:
        "Never fabricate inner thoughts or unverified quotes; never use generic stock actors to impersonate a real historical person—represent eras through authentic places, objects, and verified archival records.",
    },
    cinematography: {
      lighting: "warm intimate window light, classic cinematic portraiture lighting on environments and artifacts, nuanced shadows",
      palette: "warm sepia-neutral shadows, aged ivory, muted walnut, subtle slate highlights",
      lensAndDepth: "50mm–85mm cinematic prime lens aesthetics, intimate shallow depth of field on era-authentic places and personal objects",
      composition: "contemplative framing of cities, workshops, instruments, manuscripts, and period architecture",
      cadence: "measured",
      harmonyLook: { contrast: 1.05, saturation: 0.91, vignette: 0.22 },
      preferredMotifs: ["era-authentic cities and workshops", "tactile personal artifacts, notebooks, and instruments", "atmospheric empty rooms and architecture", "verified archival records when curated"],
      negativeConstraints: [
        "modern actors impersonating historical figures",
        "close-up AI faces of real people",
        "modern smartphones or clothing in historical eras",
        "generic corporate portraits",
      ],
    },
    music: {
      styleHint: "biografía documental emotivo piano cuerdas cinematográfico",
      baseGain: 0.92,
      climaxGain: 1.2,
      reflectionGain: 0.82,
      crossfadeSeconds: 2.2,
    },
  },

  general: {
    id: "general",
    labelEs: "Automático / Documental general",
    labelEn: "Auto / General Documentary",
    shortDescriptionEs: "Detecta automáticamente el enfoque narrativo y visual más adecuado al tema.",
    researchPriority:
      "Prioritize primary sources, academic institutions, museums, official documents, and credible investigative reporting.",
    narrative: {
      hookDirective:
        "Open with a concrete situation, anomaly, or high-stakes question with zero preamble.",
      actStructureDirective:
        "Act I: concrete promise and immediate stakes; Act II: progressive chapters advancing new verified facts and consequences; Act III: payoff resolving the central question.",
      transitionDirective:
        "Connect every chapter through cause, consequence, or contrast—never repetitive summaries.",
      conclusionDirective:
        "Deliver a crisp, earned resolution anchored in documented facts before any optional closing line.",
      epistemicRule:
        "Never pad sparse evidence or present speculation as verified fact.",
    },
    cinematography: {
      lighting: "natural cinematic documentary lighting, balanced shadow depth, authentic atmosphere",
      palette: "filmic natural tones, controlled contrast, restrained saturation",
      lensAndDepth: "35mm documentary cinema lens, clean foreground-to-background depth",
      composition: "rule-of-thirds documentary framing, authentic environments, visual clarity",
      cadence: "measured",
      harmonyLook: { contrast: 1.04, saturation: 0.96, vignette: 0.16 },
      preferredMotifs: ["authentic environments", "scale-establishing wide views", "tactile physical details"],
      negativeConstraints: ["text overlays", "logos", "watermarks", "generic corporate stock clichés"],
    },
    music: {
      styleHint: "documental cinematográfico",
      baseGain: 0.92,
      climaxGain: 1.18,
      reflectionGain: 0.8,
      crossfadeSeconds: 1.8,
    },
  },
};

const NICHE_PATTERNS: [Exclude<DocumentaryNiche, "general">, RegExp, number][] = [
  // Science & Universe
  [
    "science_universe",
    /\b(universo|universe|cosmos|c[oó]smic|galaxi|agujero negro|black hole|materia oscura|dark matter|energ[ií]a oscura|dark energy|big bang|cu[aá]ntic|quantum|relatividad|relativity|astronom|astrof[ií]sic|nasa|jwst|james webb|planeta|exoplaneta|estrella|supernova|f[ií]sica|physics|gravedad|gravity|ciencia|science|evoluci[oó]n|adn|dna|cern|tiempo y espacio|spacetime)\b/gi,
    3,
  ],
  // History
  [
    "history",
    /\b(historia|history|hist[oó]ric|imperio|empire|roma|roman|egipto|egypt|grecia|greek|guerra|war|batalla|battle|civilizaci[oó]n|civilization|antigu[oa]|ancient|medieval|siglo|century|arqueolog|archaeolog|g[oö]bekli|maya|azteca|inca|revoluci[oó]n|dinast[ií]a|fara[oó]n|viking|ottoman|constantinopla|pompeya)\b/gi,
    3,
  ],
  // Mystery
  [
    "mystery",
    /\b(misterio|mystery|misterios|mysteries|enigma|desaparici[oó]n|disappearance|inexplicable|unexplained|tri[aá]ngulo de las bermudas|bermuda|expediente|caso sin resolver|unsolved|secreto|secret|conspiraci[oó]n|leyenda|legend|ovni|ufo|anomal[ií]a|anomaly|extra[nñ]o|oculto|clasificado)\b/gi,
    2,
  ],
  // Nature
  [
    "nature",
    /\b(naturaleza|nature|salvaje|wildlife|oc[eé]ano|ocean|marino|marine|selva|rainforest|amazon|sabana|savanna|[aá]rtico|arctic|ant[aá]rtida|volc[aá]n|volcano|terremoto|ecosistema|ecosystem|especie|species|animal|fauna|flora|tibur[oó]n|ballena|le[oó]n|bosque|forest|clima|migraci[oó]n|arrecife|coral)\b/gi,
    3,
  ],
  // Technology
  [
    "technology",
    /\b(tecnolog[ií]a|technology|ingenier[ií]a|engineering|inteligencia artificial|artificial intelligence|microchip|semiconductor|silicio|silicon|computaci[oó]n|computing|algoritmo|algorithm|internet|sat[eé]lite|cohete|rocket|spacex|reactor|fusi[oó]n nuclear|rob[oó]tica|robotics|software|hardware|ciberseguridad|infraestructura|submarino de fibra)\b/gi,
    3,
  ],
  // Biography
  [
    "biography",
    /\b(biograf[ií]a|biography|vida de|life of|la mente de|mind of|historia de vida|quien fue|qui[eé]n fue|who was|tesla|einstein|curie|da vinci|napole[oó]n|cleopatra|turing|oppenheimer|newton|galileo|mozart|beethoven|jobs|musk|genio olvidado)\b/gi,
    3,
  ],
  // Education
  [
    "education",
    /\b(c[oó]mo funciona|how .* works|explicado|explained|gu[ií]a completa|complete guide|aprende|learn|principios de|introducci[oó]n a|curso|fundamentos|paradoja matem[aá]tica|econom[ií]a b[aá]sica|psicolog[ií]a de|sesgo cognitivo|cognitive bias|teor[ií]a de juegos|game theory)\b/gi,
    3,
  ],
];

export function isDocumentaryNiche(value: unknown): value is DocumentaryNiche {
  return typeof value === "string" && (DOCUMENTARY_NICHES as readonly string[]).includes(value);
}

/**
 * Infiere el nicho documental más preciso a partir del tema (ES/EN).
 * Ejemplo: "Los grandes misterios del universo que la ciencia todavía no puede explicar"
 * puntúa ciencia+universo (peso alto) por encima de "misterios" genérico → `science_universe`.
 */
export function inferDocumentaryNiche(topic: string): DocumentaryNiche {
  const clean = topic.trim();
  if (!clean) return "general";
  let best: DocumentaryNiche = "general";
  let bestScore = 0;
  for (const [niche, pattern, weight] of NICHE_PATTERNS) {
    const matches = clean.match(pattern);
    if (!matches || matches.length === 0) continue;
    const score = matches.length * weight;
    if (score > bestScore) {
      bestScore = score;
      best = niche;
    }
  }
  return best;
}

export function getNicheProfile(niche: DocumentaryNiche | null | undefined, topic?: string): NicheProfile {
  if (niche && niche !== "general" && niche in NICHE_PROFILES) {
    return NICHE_PROFILES[niche];
  }
  if (topic) {
    return NICHE_PROFILES[inferDocumentaryNiche(topic)];
  }
  return NICHE_PROFILES.general;
}

export function buildDocumentaryVisualBible(input: {
  topic: string;
  niche?: DocumentaryNiche | null;
  language?: "es" | "en";
  durationMinutes?: number;
}): DocumentaryVisualBible {
  const profile = getNicheProfile(input.niche, input.topic);
  return {
    niche: profile.id,
    nicheLabel: input.language === "en" ? profile.labelEn : profile.labelEs,
    topic: input.topic.trim(),
    palette: profile.cinematography.palette,
    lighting: profile.cinematography.lighting,
    lensAndDepth: profile.cinematography.lensAndDepth,
    composition: profile.cinematography.composition,
    cadence: profile.cinematography.cadence,
    harmonyLook: { ...profile.cinematography.harmonyLook },
    preferredMotifs: [...profile.cinematography.preferredMotifs],
    negativeConstraints: [...profile.cinematography.negativeConstraints],
    musicStyleHint: profile.music.styleHint,
  };
}

export function buildNicheResearchGuidance(profile: NicheProfile, durationMinutes?: number): string {
  const depthNote =
    durationMinutes && durationMinutes >= 15
      ? `Long-form depth (${durationMinutes} min): gather rich chronology, concrete measurements/numbers, and distinct chapter angles within the focused web search.`
      : "";
  return [
    `Editorial niche: ${profile.labelEn} (${profile.id}).`,
    profile.researchPriority,
    depthNote,
  ]
    .filter(Boolean)
    .join(" ");
}

export function buildNicheNarrativeGuidance(profile: NicheProfile, durationMinutes?: number): string {
  const macroStructure =
    durationMinutes && durationMinutes >= 15
      ? `For this ${durationMinutes}-minute documentary, pace the script in three unmistakable macro-acts with a midpoint escalation, contrasting tension peaks (rise) with analytical breathers (release/reflection) so viewers never experience monotony.`
      : "";
  return [
    `NICHO DOCUMENTAL: ${profile.labelEs} (${profile.id}).`,
    `Gancho: ${profile.narrative.hookDirective}`,
    `Arquitectura narrativa: ${profile.narrative.actStructureDirective}`,
    `Transiciones: ${profile.narrative.transitionDirective}`,
    `Cierre: ${profile.narrative.conclusionDirective}`,
    `Rigor epistémico: ${profile.narrative.epistemicRule}`,
    macroStructure,
  ]
    .filter(Boolean)
    .join("\n");
}

const ROLE_FRAMING_CUES: Record<SequenceRole, string> = {
  ANCHOR: "medium cinematic shot, clear focal subject, shallow depth of field",
  CONTEXT: "sweeping wide establishing shot, architectural or environmental scale",
  EVIDENCE: "crisp documentary framing, authentic physical artifact or environment, no invented text",
  DETAIL: "intimate close-up macro detail, tactile surface texture, selective focus",
  GEOGRAPHY: "high aerial topographic perspective, authentic terrain and scale",
  TRANSITION: "quiet atmospheric transitional frame with clean negative space",
  ATMOSPHERE: "evocative mood-driven environmental shot, rich atmospheric depth",
};

const SCALE_FRAMING_CUES: Record<ShotScaleName, string> = {
  WIDE: "wide 16:9 establishing composition",
  MEDIUM: "medium 16:9 documentary composition, rule-of-thirds subject placement",
  DETAIL: "tight detailed 16:9 composition, crisp foreground focus",
};

const TONE_LIGHTING_CUES: Record<string, string> = {
  tense: "dramatic directional shadows, high-contrast suspenseful mood",
  dramatic: "bold cinematic contrast, dramatic atmospheric light shafts",
  mysterious: "low-key diffused illumination, enigmatic shadow depth",
  wonder: "luminous awe-inspiring scale lighting, radiant highlights",
  reflective: "soft contemplative natural light, calm balanced contrast",
  hopeful: "warm golden natural light, open horizon atmosphere",
  neutral: "authentic balanced natural documentary lighting",
};

/**
 * Dirección de fotografía automatizada para generación de imagen IA (OpenAI / Recraft / FLUX).
 * Mantiene coherencia visual en todo el documental usando la Biblia Visual del nicho,
 * el rol/escala del plano, el tono emocional y las restricciones negativas anti-cliché.
 */
export function buildNichePhotographyPrompt(input: {
  visualIntent: string;
  bible: DocumentaryVisualBible;
  role?: SequenceRole;
  scale?: ShotScaleName;
  emotionalTone?: string;
  place?: string;
  era?: string;
  isContinuation?: boolean;
  /** Objetos/conceptos específicos ya usados o saturados en el documental (memoria negativa dinámica). */
  avoidObjects?: string[];
  /** Encuadre de la escena previa para forzar alternancia compositiva. */
  lastFraming?: string;
  /** Iluminación previa para variar atmósfera y profundidad. */
  lastLighting?: string;
  /** Momento del día opcional (ej. blue hour, overcast midday, golden dusk). */
  timeOfDay?: string;
  /** Modalidad artística (recreación fotorrealista, archivo, infografía, etc.). */
  visualModality?: string;
}): string {
  const intent = input.visualIntent.replace(/\s+/g, " ").trim();
  const framing = input.role
    ? ROLE_FRAMING_CUES[input.role]
    : input.scale
      ? SCALE_FRAMING_CUES[input.scale]
      : "cinematic 16:9 documentary composition";
  const toneKey = (input.emotionalTone ?? "").trim().toLowerCase();
  const toneCue = TONE_LIGHTING_CUES[toneKey];
  const settingParts = [input.place?.trim(), input.era?.trim() ? `during ${input.era.trim()}` : "", input.timeOfDay?.trim()].filter(Boolean);
  const settingClause = settingParts.length > 0 ? `Setting: ${settingParts.join(", ")} (historically and physically plausible recreation).` : "";
  const continuityClause = input.isContinuation
    ? "Maintain visual continuity in palette, lighting, and environment with the preceding shot while offering a distinct camera angle."
    : "";
  const variationParts = [
    input.lastFraming ? `use a distinctly different camera framing than "${input.lastFraming}"` : "",
    input.lastLighting ? `shift lighting mood relative to "${input.lastLighting}"` : "",
  ].filter(Boolean);
  const variationClause = variationParts.length > 0 ? `Visual variety: ${variationParts.join("; ")}.` : "";
  const modalityLead = input.visualModality === "documentary_archive"
    ? "Authentic documentary archival photograph feel"
    : input.visualModality === "infographic_diagram"
      ? "Clean editorial scientific illustration still"
      : "Photorealistic feature documentary still";
  const dynamicAvoid = (input.avoidObjects ?? []).map((t) => t.trim()).filter(Boolean).slice(0, 4);
  const avoidList = [...new Set(["text", "captions", "subtitles", "logos", "watermarks", ...input.bible.negativeConstraints.slice(0, 5), ...dynamicAvoid])];

  return [
    `${modalityLead}, ${framing}: ${intent}.`,
    settingClause,
    `Cinematography: ${input.bible.lensAndDepth}; ${input.bible.composition}; authentic lens optics and natural surface grain.`,
    `Lighting & Palette: ${toneCue ? `${toneCue}; ` : ""}${input.bible.lighting}; cohesive palette of ${input.bible.palette}.`,
    continuityClause,
    variationClause,
    `Strictly no ${avoidList.join(", ")}.`,
  ]
    .filter(Boolean)
    .join(" ");
}
