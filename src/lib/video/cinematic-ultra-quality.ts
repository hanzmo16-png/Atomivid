/**
 * ATOMIVID — Motor Compartido de Dirección Cinematográfica Ultra Quality
 * para YouTube Long Form (16:9) y Reels/Shorts (9:16).
 *
 * Principios de diseño:
 * - Puro, determinista y sin efectos secundarios (USD 0.00, sin red ni proveedores).
 * - Actúa como un director de fotografía (DP): decide encuadre, óptica, luz,
 *   profundidad, movimiento justificado y modalidad visual para cada escena.
 * - Distingue explícitamente material documental real de recreación artística IA.
 * - Certifica calidad comercial en 8 dimensiones independientes: un video
 *   técnicamente perfecto NO aprueba si repite objetos o carece de relevancia narrativa.
 * - Diferencia costos confirmados del repositorio frente a estimaciones variables.
 */

export type ProductFormat = "long_form_16_9" | "reel_9_16";

export type UltraVisualModality =
  | "cinematic_footage"
  | "ai_recreation"
  | "documentary_archive"
  | "infographic_diagram"
  | "explainer_animation"
  | "generative_video";

export type EmotionalTarget =
  | "wonder"
  | "tension"
  | "mystery"
  | "revelation"
  | "empathy"
  | "urgency"
  | "reflection"
  | "neutral";

export type SceneProvenanceLabel = "verified_documentary" | "illustrative_stock" | "artistic_recreation" | "editorial_graphic";

export type CameraPlan = {
  framing: string;
  lens: string;
  lighting: string;
  depthOfField: string;
  motion: string;
  colorMood: string;
  modality: UltraVisualModality;
  provenanceLabel: SceneProvenanceLabel;
  /** true cuando la escena es recreación IA / video generativo (nunca debe presentarse como evidencia real). */
  recreationDisclosureRequired: boolean;
  /** Razón editorial explícita de por qué esta imagen y modalidad sirven a la narración. */
  editorialPurpose: string;
};

export type DirectShotInput = {
  format: ProductFormat;
  sceneIndex: number;
  viewerMustUnderstand: string;
  targetEmotion: EmotionalTarget;
  preferredModality: UltraVisualModality;
  hasVerifiedArchive?: boolean;
  isOpeningHook?: boolean;
  isClimax?: boolean;
  requiresNumericClarity?: boolean;
  /** Estado de la escena previa para evitar monotonía óptica/lumínica. */
  previous?: Partial<Pick<CameraPlan, "framing" | "lens" | "lighting" | "modality">>;
};

const FRAMING_ROTATION_16_9 = [
  "wide establishing composition with layered foreground and deep horizon",
  "medium three-quarter documentary framing, rule-of-thirds balance",
  "intimate macro detail with tactile surface texture",
  "low-angle monumental perspective with leading architectural lines",
  "high aerial topographic view revealing true physical scale",
  "over-the-shoulder environmental frame creating human presence",
] as const;

const FRAMING_ROTATION_9_16 = [
  "vertical full-bleed foreground-anchored establishing frame with clean upper headroom",
  "tight vertical three-quarter hero subject positioned in central safe zone",
  "vertical macro detail pulling focus from lower third to center",
  "dramatic low-angle vertical perspective towering through center axis",
  "centered vertical symmetrical reveal with uncluttered bottom caption band",
] as const;

const LENS_ROTATION = [
  "24mm anamorphic wide cinema glass",
  "35mm natural documentary prime",
  "50mm cinema prime with organic perspective",
  "85mm compressed portrait/detail lens",
  "100mm macro cinema optics",
] as const;

const LIGHTING_BY_EMOTION: Record<EmotionalTarget, readonly string[]> = {
  wonder: ["luminous blue-hour atmospheric rim light", "soft volumetric shafts across deep scale", "crisp twilight horizon bounce"],
  tension: ["high-contrast chiaroscuro side key", "hard directional shadows with isolated warm practicals", "storm-diffused overcast low key"],
  mystery: ["fog-diffused cool nocturnal ambience", "low-key silhouette with subtle edge light", "muted amber practical glow in deep shadow"],
  revelation: ["gradual warm-to-cool key reveal", "clean crisp backlight separating focal subject", "balanced bright natural daylight break"],
  empathy: ["soft window-lit natural key", "warm golden-hour human skin rendition", "gentle diffused overcast fill"],
  urgency: ["crisp high-contrast kinetic lighting", "sharp specular rim highlights on dark backdrop", "dynamic cross-lit contrast"],
  reflection: ["calm golden dusk natural gradient", "soft diffused atmospheric haze", "quiet balanced twilight luminance"],
  neutral: ["authentic natural documentary daylight", "balanced overcast soft key", "clean neutral architectural lighting"],
};

const MOTION_BY_EMOTION: Record<EmotionalTarget, string> = {
  wonder: "slow majestic forward glide revealing scale",
  tension: "subtle restrained push-in building unease",
  mystery: "gentle lateral drift around foreground occlusion",
  revelation: "measured pull-back unveiling full context",
  empathy: "steady breathing tripod frame with delicate drift",
  urgency: "controlled energetic tracking cut on narration beat",
  reflection: "quiet static hold or imperceptible slow settle",
  neutral: "clean subtle natural drift matching narration cadence",
};

const COLOR_BY_EMOTION: Record<EmotionalTarget, string> = {
  wonder: "deep obsidian shadows, sapphire blues, subtle warm amber highlights",
  tension: "cool slate steel, crushed charcoal shadows, muted tungsten accents",
  mystery: "desaturated midnight teal, smoky indigo, sparing amber practicals",
  revelation: "crisp silver highlights, warm ivory midtones, clean deep contrast",
  empathy: "natural warm earth tones, soft skin rendition, gentle shadow rolloff",
  urgency: "high-contrast neutral blacks, punchy crisp highlights, restrained saturation",
  reflection: "muted dusk golds, soft slate blues, organic filmic rolloff",
  neutral: "true-to-life calibrated documentary color with natural grain",
};

function pickRotating<T>(items: readonly T[], index: number, avoid?: T): T {
  const first = items[Math.abs(index) % items.length];
  if (avoid !== undefined && first === avoid && items.length > 1) {
    return items[(Math.abs(index) + 1) % items.length];
  }
  return first;
}

/**
 * Convierte la intención editorial de una escena en un plan concreto de dirección
 * de fotografía, rotando encuadre/lente/luz respecto al plano anterior y separando
 * explícitamente recreaciones artísticas de evidencia documental auténtica.
 */
export function directCinematicShot(input: DirectShotInput): CameraPlan {
  let modality = input.preferredModality;
  if (input.requiresNumericClarity) {
    modality = "infographic_diagram";
  } else if (input.hasVerifiedArchive) {
    modality = "documentary_archive";
  } else if ((input.isOpeningHook || input.isClimax) && modality === "cinematic_footage") {
    modality = "generative_video";
  }

  const framings = input.format === "reel_9_16" ? FRAMING_ROTATION_9_16 : FRAMING_ROTATION_16_9;
  const framing = pickRotating(framings, input.sceneIndex, input.previous?.framing);
  const lens = pickRotating(LENS_ROTATION, input.sceneIndex + (input.isOpeningHook ? 0 : 1), input.previous?.lens);
  const lightPool = LIGHTING_BY_EMOTION[input.targetEmotion] ?? LIGHTING_BY_EMOTION.neutral;
  const lighting = pickRotating(lightPool, input.sceneIndex, input.previous?.lighting);

  const depthOfField = modality === "infographic_diagram" || modality === "explainer_animation"
    ? "crisp flat editorial clarity with clear figure-ground hierarchy"
    : lens.includes("macro") || lens.includes("85mm")
      ? "shallow cinematic depth of field isolating tactile focal subject"
      : "deep dimensional focus with clean foreground-to-background separation";

  const motion = modality === "infographic_diagram"
    ? "clean progressive data reveal synced to voice cue"
    : MOTION_BY_EMOTION[input.targetEmotion];

  const provenanceLabel: SceneProvenanceLabel =
    modality === "documentary_archive"
      ? "verified_documentary"
      : modality === "infographic_diagram" || modality === "explainer_animation"
        ? "editorial_graphic"
        : modality === "ai_recreation" || modality === "generative_video"
          ? "artistic_recreation"
          : "illustrative_stock";

  const recreationDisclosureRequired = provenanceLabel === "artistic_recreation";
  const editorialPurpose = `Show "${input.viewerMustUnderstand.trim()}" to evoke ${input.targetEmotion} via ${modality}.`;

  return {
    framing,
    lens,
    lighting,
    depthOfField,
    motion,
    colorMood: COLOR_BY_EMOTION[input.targetEmotion],
    modality,
    provenanceLabel,
    recreationDisclosureRequired,
    editorialPurpose,
  };
}

/** Especificación vertical nativa y zonas seguras para Reels / Shorts (1080 × 1920). */
export const REELS_VERTICAL_SPEC = {
  width: 1080,
  height: 1920,
  aspectRatio: "9:16" as const,
  safeZonesPx: {
    topUiInset: 220,
    bottomCaptionAndUiInset: 360,
    rightActionRailInset: 130,
    leftMargin: 60,
  },
  usableFocalBox: {
    x: 60,
    y: 220,
    width: 890,
    height: 1340,
  },
  maxRecommendedShotSeconds: 4.5,
  openingHookMaxSeconds: 2.0,
  minVisualUniquenessRatio: 0.90,
  targetVisualUniquenessRatio: 0.95,
} as const;

export type VerticalPromptInput = {
  subject: string;
  emotion?: EmotionalTarget;
  sceneIndex?: number;
  styleNote?: string | null;
  avoidObjects?: string[];
  previous?: Partial<Pick<CameraPlan, "framing" | "lens" | "lighting">>;
  isOpeningHook?: boolean;
};

/**
 * Construye un prompt fotográfico vertical 9:16 de calidad publicitaria para Reels/Shorts,
 * respetando zonas seguras (margen superior para UI y banda inferior limpia para subtítulos)
 * e inyectando memoria negativa anti-repetición.
 */
export function buildVerticalCinematicPromptWithPlan(input: VerticalPromptInput): { prompt: string; plan: CameraPlan } {
  const cleanSubject = input.subject.replace(/\s+/g, " ").trim();
  const plan = directCinematicShot({
    format: "reel_9_16",
    sceneIndex: input.sceneIndex ?? 0,
    viewerMustUnderstand: cleanSubject,
    targetEmotion: input.emotion ?? (input.isOpeningHook ? "tension" : "wonder"),
    preferredModality: "ai_recreation",
    isOpeningHook: input.isOpeningHook,
    previous: input.previous,
  });

  const avoid = [
    "text",
    "subtitles",
    "captions",
    "watermarks",
    "logos",
    "plastic CGI skin",
    "stock clichés",
    ...(input.avoidObjects ?? []).map((t) => t.trim()).filter(Boolean).slice(0, 4),
  ];

  const parts = [
    `Commercial-grade vertical 9:16 photorealistic cinematography (${plan.lens}), ${plan.framing}: ${cleanSubject}.`,
    `Composition: primary focal subject strictly centered inside the middle vertical safe band with uncluttered lower third for captions and clean top headroom.`,
    `Lighting & Color: ${plan.lighting}; ${plan.depthOfField}; palette of ${plan.colorMood}; authentic filmic grain and natural lens realism.`,
    input.styleNote?.trim() ? `Creator style note: ${input.styleNote.trim()}.` : "",
    `Strictly no ${[...new Set(avoid)].join(", ")}.`,
  ];
  return { prompt: parts.filter(Boolean).join(" "), plan };
}

export function buildVerticalCinematicPrompt(input: VerticalPromptInput): string {
  return buildVerticalCinematicPromptWithPlan(input).prompt;
}

export type ReelStoryboardScene = {
  id: string;
  durationSec: number;
  assetKey: string;
  visualConcept: string;
  narration: string;
  hasSafeZoneFraming?: boolean;
  captionText?: string;
};

export type ReelStoryboardAudit = {
  ok: boolean;
  totalDurationSec: number;
  uniqueAssetRatio: number;
  consecutiveRepeats: string[];
  pacingWarnings: string[];
  blockers: string[];
};

/** Preflight sin costo (USD 0) del storyboard vertical antes de gastar en imágenes/voz/render. */
export function auditReelStoryboard(scenes: readonly ReelStoryboardScene[]): ReelStoryboardAudit {
  const blockers: string[] = [];
  const pacingWarnings: string[] = [];
  const consecutiveRepeats: string[] = [];

  if (scenes.length === 0) {
    return {
      ok: false,
      totalDurationSec: 0,
      uniqueAssetRatio: 0,
      consecutiveRepeats: [],
      pacingWarnings: [],
      blockers: ["Storyboard vacío: no hay escenas para producir."],
    };
  }

  const totalDurationSec = Math.round(scenes.reduce((s, sc) => s + Math.max(0, sc.durationSec), 0) * 100) / 100;
  const seenAssets = new Set<string>();
  let prevAsset = "";
  let prevConcept = "";

  for (let i = 0; i < scenes.length; i++) {
    const sc = scenes[i];
    const assetKey = sc.assetKey.split("?")[0].trim().toLowerCase();
    const concept = sc.visualConcept.trim().toLowerCase();
    seenAssets.add(assetKey);

    if (prevAsset && assetKey === prevAsset) {
      consecutiveRepeats.push(sc.id);
    } else if (prevConcept && concept && concept === prevConcept) {
      consecutiveRepeats.push(`${sc.id}:concept`);
    }
    if (sc.hasSafeZoneFraming === false) {
      blockers.push(`Escena ${sc.id}: encuadre fuera de zona segura 9:16 (riesgo de recorte bajo UI/subtítulos).`);
    }
    if (sc.durationSec > REELS_VERTICAL_SPEC.maxRecommendedShotSeconds) {
      pacingWarnings.push(`Escena ${sc.id}: duración ${sc.durationSec.toFixed(1)}s excede el ritmo dinámico vertical recomendado (${REELS_VERTICAL_SPEC.maxRecommendedShotSeconds}s).`);
    }
    prevAsset = assetKey;
    prevConcept = concept;
  }

  const uniqueAssetRatio = Math.round((seenAssets.size / scenes.length) * 10000) / 10000;
  if (uniqueAssetRatio < REELS_VERTICAL_SPEC.minVisualUniquenessRatio) {
    blockers.push(`Unicidad visual insuficiente en Reel (${(uniqueAssetRatio * 100).toFixed(1)}% < 90% mínimo; objetivo 95%).`);
  }
  if (consecutiveRepeats.length > 0) {
    blockers.push(`Repeticiones consecutivas detectadas en Reel: ${consecutiveRepeats.join(", ")}.`);
  }
  if (scenes[0].narration.trim().length < 10) {
    blockers.push("Hook inicial insuficiente o vacío en la primera escena del Reel.");
  }
  if (scenes[scenes.length - 1].narration.trim().length < 8) {
    blockers.push("Cierre narrativo débil o vacío en la última escena del Reel.");
  }

  return {
    ok: blockers.length === 0,
    totalDurationSec,
    uniqueAssetRatio,
    consecutiveRepeats,
    pacingWarnings,
    blockers,
  };
}

/**
 * Certificación comercial independiente en 8 dimensiones.
 * Nunca permite que un video técnicamente correcto apruebe automáticamente como producto comercial.
 */
export type QualityDimensionName =
  | "technical"
  | "photographic"
  | "narrativeRelevance"
  | "visualDiversity"
  | "editing"
  | "audio"
  | "retentionPotential"
  | "profitability";

export type QualityDimensionInput = {
  passed: boolean;
  score: number; // 0..100
  evidence: string;
};

export type UltraQualityCertificateInput = {
  product: ProductFormat;
  evidenceBasis: "measured_audiovisual" | "preflight_estimate" | "synthetic_fixture";
  dimensions: Record<QualityDimensionName, QualityDimensionInput>;
  uniqueAssetRatio: number;
  actualOrProjectedCostUsd: number;
  budgetCeilingUsd: number;
  costConfirmedUsd: number;
  costEstimatedUsd: number;
};

export type UltraQualityCertificate = {
  verdict: "COMMERCIAL_CERTIFIED" | "PROVISIONAL_UNVERIFIED" | "REJECTED_QUALITY";
  overallScore: number;
  passedDimensions: QualityDimensionName[];
  failedDimensions: QualityDimensionName[];
  blockers: string[];
  costTransparency: {
    totalUsd: number;
    confirmedUsd: number;
    estimatedUsd: number;
    withinCeiling: boolean;
  };
};

const ALL_DIMENSIONS: readonly QualityDimensionName[] = [
  "technical",
  "photographic",
  "narrativeRelevance",
  "visualDiversity",
  "editing",
  "audio",
  "retentionPotential",
  "profitability",
];

export function evaluateUltraQualityCertificate(input: UltraQualityCertificateInput): UltraQualityCertificate {
  const passedDimensions: QualityDimensionName[] = [];
  const failedDimensions: QualityDimensionName[] = [];
  const blockers: string[] = [];
  let sum = 0;

  for (const name of ALL_DIMENSIONS) {
    const dim = input.dimensions[name];
    sum += Math.max(0, Math.min(100, dim.score));
    if (dim.passed) {
      passedDimensions.push(name);
    } else {
      failedDimensions.push(name);
      blockers.push(`[${name}] ${dim.evidence}`);
    }
  }

  if (input.uniqueAssetRatio < 0.90) {
    if (!failedDimensions.includes("visualDiversity")) failedDimensions.push("visualDiversity");
    blockers.push(`[visualDiversity] Unicidad ${(input.uniqueAssetRatio * 100).toFixed(1)}% < 90% mínimo (objetivo 95%).`);
  }

  const withinCeiling = input.actualOrProjectedCostUsd <= input.budgetCeilingUsd;
  if (!withinCeiling) {
    if (!failedDimensions.includes("profitability")) failedDimensions.push("profitability");
    blockers.push(`[profitability] Costo USD ${input.actualOrProjectedCostUsd.toFixed(2)} excede techo USD ${input.budgetCeilingUsd.toFixed(2)}.`);
  }

  const overallScore = Math.round(sum / ALL_DIMENSIONS.length);
  const verdict: UltraQualityCertificate["verdict"] =
    failedDimensions.length > 0
      ? "REJECTED_QUALITY"
      : input.evidenceBasis !== "measured_audiovisual"
        ? "PROVISIONAL_UNVERIFIED"
        : "COMMERCIAL_CERTIFIED";

  return {
    verdict,
    overallScore,
    passedDimensions,
    failedDimensions,
    blockers,
    costTransparency: {
      totalUsd: Math.round(input.actualOrProjectedCostUsd * 10000) / 10000,
      confirmedUsd: Math.round(input.costConfirmedUsd * 10000) / 10000,
      estimatedUsd: Math.round(input.costEstimatedUsd * 10000) / 10000,
      withinCeiling,
    },
  };
}

/** Catálogo honesto separando tarifas confirmadas en el repositorio frente a costos variables estimados. */
export const COST_BASIS_CATALOG = {
  confirmedRepoRates: {
    pexelsStockUsd: 0.0,
    fluxPerImageUsd: 0.025, // src/lib/providers/image/flux.ts (≤ 1 MP)
    recraftPerImageUsd: 0.04, // src/lib/providers/image/recraft.ts
    recraftStyleCreationUsd: 0.04, // creación única por video
    openaiPerImageUsd: 0.05, // src/lib/video/long-form/cost.ts
    runwayPerClipUsd: 0.50, // src/lib/video/long-form/cost.ts
    veoPerClipUsd: 0.96, // src/lib/video/long-form/cost.ts
  },
  estimatedVariableNotes: [
    "Guion LLM (Gemini/Anthropic): varía según tokens reales y reintentos editoriales.",
    "Voz ElevenLabs (Brian / El Duro Hans): depende del conteo exacto de caracteres finales.",
    "Render híbrido FFmpeg + Remotion: costo de cómputo de runner/infraestructura fuera de proveedores visuales.",
  ],
} as const;

export function buildPilotBudgetBreakdown(product: "long_form_30m" | "reel_30s") {
  const r = COST_BASIS_CATALOG.confirmedRepoRates;
  if (product === "reel_30s") {
    const fluxImages = 5;
    const recraftHero = 3;
    const confirmedVisualUsd = Math.round((fluxImages * r.fluxPerImageUsd + recraftHero * r.recraftPerImageUsd + r.recraftStyleCreationUsd) * 10000) / 10000;
    const estimatedVoiceAndScriptUsd = 0.25;
    const estimatedContingencyUsd = 0.15;
    return {
      product,
      confirmedVisualUsd,
      estimatedVariableUsd: estimatedVoiceAndScriptUsd + estimatedContingencyUsd,
      totalEstimatedUsd: Math.round((confirmedVisualUsd + estimatedVoiceAndScriptUsd + estimatedContingencyUsd) * 10000) / 10000,
      targetCeilingUsd: 1.10,
      breakdown: [
        { item: `${fluxImages} imágenes FLUX.1 (9:16)`, usd: fluxImages * r.fluxPerImageUsd, basis: "confirmed_repo_rate" as const },
        { item: `${recraftHero} imágenes Recraft V4 hero + estilo`, usd: recraftHero * r.recraftPerImageUsd + r.recraftStyleCreationUsd, basis: "confirmed_repo_rate" as const },
        { item: "Voz + guion + música", usd: estimatedVoiceAndScriptUsd, basis: "estimated_variable" as const },
        { item: "Contingencia QC (1 regeneración)", usd: estimatedContingencyUsd, basis: "estimated_variable" as const },
      ],
    };
  }

  const fluxImages = 80;
  const recraftHero = 30;
  const runwayClips = 6;
  const confirmedVisualUsd = Math.round(
    (fluxImages * r.fluxPerImageUsd + recraftHero * r.recraftPerImageUsd + r.recraftStyleCreationUsd + runwayClips * r.runwayPerClipUsd) * 10000,
  ) / 10000;
  const estimatedVoiceScriptMusicUsd = 4.50;
  const estimatedContingencyUsd = 2.00;
  return {
    product,
    confirmedVisualUsd,
    estimatedVariableUsd: estimatedVoiceScriptMusicUsd + estimatedContingencyUsd,
    totalEstimatedUsd: Math.round((confirmedVisualUsd + estimatedVoiceScriptMusicUsd + estimatedContingencyUsd) * 10000) / 10000,
    targetCeilingUsd: 15.00,
    breakdown: [
      { item: "Stock Pexels diversificado (~164 escenas)", usd: 0, basis: "confirmed_repo_rate" as const },
      { item: `${fluxImages} imágenes FLUX.1 (reemplazo anti-cliché)`, usd: fluxImages * r.fluxPerImageUsd, basis: "confirmed_repo_rate" as const },
      { item: `${recraftHero} imágenes Recraft V4 hero + estilo`, usd: recraftHero * r.recraftPerImageUsd + r.recraftStyleCreationUsd, basis: "confirmed_repo_rate" as const },
      { item: `${runwayClips} clips Runway (apertura + clímax)`, usd: runwayClips * r.runwayPerClipUsd, basis: "confirmed_repo_rate" as const },
      { item: "Voz Brian + guion Gemini + música", usd: estimatedVoiceScriptMusicUsd, basis: "estimated_variable" as const },
      { item: "Contingencia QC / reintentos", usd: estimatedContingencyUsd, basis: "estimated_variable" as const },
    ],
  };
}
