/**
 * ProductionPlan de Long Form — cálculo PURO (sin red, sin gastar) que se
 * muestra antes de la confirmación y cuyo snapshot el worker ejecuta.
 *
 * Plan = ejecución: la vista previa y el worker usan la MISMA función de
 * asignación (`allocateShotTypes`) — elegibilidad de video IA por
 * contenido, cost guard, topes de imagen/USD — sobre los mismos shots
 * (mismo `shotsForSpan` con las mismas intenciones visuales). La única
 * diferencia es la duración: aquí se estima por palabras (sin llamar a
 * ElevenLabs), en el worker es la real. Por eso el worker además limita
 * todo a la `allocation` confirmada: los conteos nunca la exceden.
 *
 * Tarifas: siempre las fuentes reales ya existentes — voz
 * (billing/pricing.ts), imagen (providers/image/openai.ts), Veo
 * (providers/video-gen/veo.ts, que factura clips de duración fija).
 */
import { createHash } from "node:crypto";
import { VIDEO_TAIL_SECONDS } from "../script-pacing";
import { LONG_FORM_NARRATION_WORDS_PER_SECOND } from "./duration-budget";
import { getFeatureFlags, type FeatureFlags } from "../feature-flags";
import { shotsForSpan, type VisualStrategy } from "./shots";
import {
  assertAiVideoBudget,
  emptyAiVideoLedgerState,
  getAiVideoCostConfig,
  recordAiVideoSpend,
  type AiVideoCostConfig,
  type AiVideoCostPreset,
} from "./ai-video-cost-guard";
import { scoreAiVideoEligibility } from "./ai-video-eligibility";
import { getLongFormBudget, type LongFormBudget } from "./cost";
import { personActionIndex, visualsForBeat } from "./visual-intents";
import { generativeVerdict, HERO_END_SEC, HERO_RECONSTRUCTION_CAP, requiresSchematic, tierSeconds } from "./cinematic-director";
import { getPricingConfig } from "@/lib/billing/pricing";
import { ESTIMATED_COST_USD as OPENAI_IMAGE_ESTIMATED_COST_USD } from "@/lib/providers/image/openai";
import { VEO_DURATION_SECONDS_1080P, getVeoCostUsdPerSecond } from "@/lib/providers/video-gen/veo";
import { RUNWAY_COST_USD_PER_SECOND } from "@/lib/providers/video-gen/runway";
import { RECRAFT_USD_PER_IMAGE, RECRAFT_USD_STYLE_CREATION } from "@/lib/providers/image/recraft";
import { fluxEstimatedCostUsd } from "@/lib/providers/image/flux";
import { allocateWithImagePriority, recraftImageBudget, RECRAFT_PRIORITY_VERSION, type ImagePriorityPlan } from "./image-priority";
import type { BeatType, Shot, ShotType } from "./types";
import { PLAN_ESTIMATE_AVAILABILITY, declaresImpact, resolveSequences, validateImpactIntents, validateSequenceIntents, type SequenceIntent } from "./sequence-intent";
import { planSequenceShots } from "./sequence-direction";
import {
  PRODUCTION_PLAN_VERSION,
  SEQUENCE_PLAN_VERSION,
  IMPACT_PLAN_VERSION,
  isExecutablePlanVersion as isExecutablePlanVersionValue,
  usesVisualIdentity,
  isProductionPlan as isProductionPlanValue,
  type ProductionPlan,
  type ProductionPlanAllocation,
} from "./production-plan-types";

export * from "./production-plan-types";

/**
 * Nombres reales de los proveedores de una corrida "real" (ver mode.ts) —
 * informativos: nunca se llama a resolveLongFormProviders("real") aquí
 * porque exige LONG_FORM_REAL_RUN_CONFIRM solo para resolverlos.
 */
export const REAL_LONG_FORM_PROVIDER_NAMES = {
  voice: "elevenlabs",
  footage: "pexels-video-first",
  image: "openai",
  aiVideo: "veo",
  music: "curated-library",
} as const;

export function getRealLongFormProviderNames() {
  return { ...REAL_LONG_FORM_PROVIDER_NAMES, aiVideo: getFeatureFlags().videoProvider === "runway" ? "runway" : "veo" };
}

export function strategyToAiVideoCostPreset(strategy: VisualStrategy): AiVideoCostPreset {
  if (strategy === "economical") return "economic";
  if (strategy === "cinematic") return "premium";
  return "balanced";
}

export type ProductionPlanBeatInput = {
  id: string;
  type: BeatType;
  narration: string;
  /** `visuals` declarados por el guionista (ver documentary-script.ts) — opcional, se valida en visual-intents.ts. */
  visuals?: unknown;
};

export function estimateNarrationSeconds(narration: string): number {
  const words = narration.trim().split(/\s+/).filter(Boolean).length;
  // Ritmo CALIBRADO de Long Form (2.5 palabras/s, medido en producción) —
  // no el 2.8 de Reel, que subestimó ~10% la duración del Canal de Panamá.
  return Math.max(1, words / LONG_FORM_NARRATION_WORDS_PER_SECOND);
}

/** Hash estable del guion confirmado (id + narración + visuales por beat). */
export function computeScriptHash(beats: ProductionPlanBeatInput[]): string {
  const canonical = JSON.stringify(beats.map((b) => ({ id: b.id, narration: b.narration, visuals: b.visuals ?? null })));
  return createHash("sha256").update(canonical).digest("hex").slice(0, 32);
}

export type GenerativeUnitCosts = {
  imageUsd: number;
  /** Legacy property names; values belong to the provider pinned by the plan. */
  veoClipUsd: number;
  veoBilledSeconds: number;
};

/** Image providers a Long Form plan may pin. "recraft" / "flux" only when the creator chose it for this video. */
export const LONG_FORM_IMAGE_PROVIDERS = ["openai", "recraft", "flux"] as const;

/** Estimated price of ONE AI image of the plan's image provider. Recraft is priced as if every image also created
 * the style (USD 0.035 + 0.005): only the first one does, so the estimate is a ceiling, never below the bill. */
export function imageUnitUsd(imageProvider = "openai"): number {
  if (imageProvider === "recraft") return round4(RECRAFT_USD_PER_IMAGE + RECRAFT_USD_STYLE_CREATION);
  // FLUX.1 [dev] 1280×720 = 0.92 MP, billed as 1 MP at the published USD 0.025/MP (providers/image/flux.ts).
  if (imageProvider === "flux") return fluxEstimatedCostUsd({ aspectRatio: "16:9" });
  return OPENAI_IMAGE_ESTIMATED_COST_USD;
}

export function getGenerativeUnitCosts(provider = "veo", imageProvider = "openai"): GenerativeUnitCosts {
  const imageUsd = imageUnitUsd(imageProvider);
  // Product shots last up to 8s. Reserve a 10s Runway clip to cover motion/cut margins.
  if (provider === "runway") return {
    imageUsd,
    veoClipUsd: round4(10 * RUNWAY_COST_USD_PER_SECOND),
    veoBilledSeconds: 10,
  };
  return {
    imageUsd,
    veoClipUsd: round4(VEO_DURATION_SECONDS_1080P * getVeoCostUsdPerSecond()),
    veoBilledSeconds: VEO_DURATION_SECONDS_1080P,
  };
}

/** Video IA solo es alcanzable si los tres interruptores existentes están alineados (ver feature-flags.ts / video-gen/index.ts). */
export function isLongFormAiVideoConfigured(flags: FeatureFlags = getFeatureFlags()): boolean {
  return flags.longFormAiVideoEnabled && flags.premiumClipsEnabled && ["veo", "runway"].includes(flags.videoProvider);
}

export type AllocationLimits = {
  maxAiImageGenerations: number;
  maxAiVideoClips: number;
  maxGenerativeUsd: number;
  aiVideoEnabled: boolean;
  aiVideoCostConfig: AiVideoCostConfig;
  units: GenerativeUnitCosts;
  /**
   * Planes v4 (Cinematic Director): no se pide ninguna estrategia que el
   * Director prohíbe (figura generada para una identidad, fotorrealismo de
   * acción en épocas sin registro, video IA que fabricaría metraje de época,
   * reconstrucción por encima del 30 % de HERO). Solo RESTRINGE: nunca
   * asciende un shot ni añade movimiento. Ausente = v1-v3 sin cambios.
   */
  cinematic?: boolean;
  /**
   * Escenas de archivo sin material pertinente y único (plan.materialGapImages, decidido y PRECIADO al configurar):
   * se asignan como imagen IA, con las MISMAS reglas que una ranura de imagen IA del ciclo (topes de imágenes y USD,
   * reglas del Director en v4). Sin capacidad, vuelven a archivo como cualquier otra imagen. Ausente = sin cambios.
   */
  promoteToImage?: ReadonlySet<string>;
  /**
   * Escenas de archivo sin material pertinente y único que el worker cubre con la tarjeta del pasaje narrado (material
   * preflight de produce(), dentro de MAX_MATERIAL_TEXT_RATIO): gratis y determinista, nunca una imagen ajena.
   */
  promoteToText?: ReadonlySet<string>;
};

const STOCK_SHOT_TYPES: readonly ShotType[] = ["stock_video", "stock_image", "ken_burns_image"];

/** Topes por estrategia (antes de aplicar el snapshot confirmado). */
export function strategyLimits(
  strategy: VisualStrategy,
  voiceCostUsd: number,
  opts: { aiVideoEnabled?: boolean; budget?: LongFormBudget; units?: GenerativeUnitCosts } = {},
): AllocationLimits {
  const budget = opts.budget ?? getLongFormBudget();
  const units = opts.units ?? getGenerativeUnitCosts();
  const presetConfig = getAiVideoCostConfig(strategyToAiVideoCostPreset(strategy));
  // El cost guard compara contra la tarifa REAL de Veo (clip de duración fija), nunca contra la tarifa genérica del preset.
  const aiVideoCostConfig: AiVideoCostConfig = { ...presetConfig, aiVideoCostPerSecondUsd: units.veoClipUsd / units.veoBilledSeconds };
  const imagesByBudget = units.imageUsd > 0 ? Math.floor(budget.maxImageUsd / units.imageUsd) : 0;
  const aiVideoEnabled = strategy === "cinematic" && (opts.aiVideoEnabled ?? isLongFormAiVideoConfigured());
  return {
    maxAiImageGenerations: strategy === "economical" ? 0 : imagesByBudget,
    maxAiVideoClips: aiVideoEnabled ? presetConfig.maxClips : 0,
    maxGenerativeUsd: Math.max(0, round4(budget.maxTotalUsd - voiceCostUsd)),
    aiVideoEnabled,
    aiVideoCostConfig,
    units,
  };
}

/** Aplica el snapshot confirmado sobre los topes del entorno — el mínimo de ambos, nunca más que lo confirmado. */
export function limitsWithinAllocation(limits: AllocationLimits, allocation: ProductionPlanAllocation): AllocationLimits {
  return {
    ...limits,
    maxAiImageGenerations: Math.min(limits.maxAiImageGenerations, allocation.maxAiImageGenerations),
    maxAiVideoClips: Math.min(limits.maxAiVideoClips, allocation.maxAiVideoClips),
    maxGenerativeUsd: Math.min(limits.maxGenerativeUsd, allocation.maxGenerativeUsd),
    aiVideoEnabled: limits.aiVideoEnabled && allocation.maxAiVideoClips > 0,
  };
}

export type AllocatedShot = Shot & { plannedType: ShotType; degradeReason?: string };

export type AllocationResult = {
  shots: AllocatedShot[];
  stockVideoCount: number;
  stockImageCount: number;
  aiImageCount: number;
  aiVideoClipCount: number;
  aiVideoSeconds: number;
  textCount: number;
  aiImageGenerations: number;
  imageUsd: number;
  aiVideoUsd: number;
};

/**
 * Decide el tipo EJECUTADO de cada shot, en orden (determinístico):
 * - ranura "ai_video": solo si el contenido lo justifica (eligibility por
 *   intención visual + movimiento), cabe en el cost guard del preset, en
 *   el tope de clips/USD y hay imagen de referencia disponible; si no →
 *   imagen IA con movimiento si el tope de imágenes lo permite, si no →
 *   archivo con Ken Burns.
 * - "generated_placeholder": imagen IA solo si cabe en los topes; si no →
 *   archivo con Ken Burns.
 * Nunca asciende un shot a un tipo más caro.
 */
export function allocateShotTypes(shots: Shot[], totalDurationSec: number, limits: AllocationLimits): AllocationResult {
  let ledger = emptyAiVideoLedgerState();
  let aiImageGenerations = 0;
  let imageUsd = 0;
  let aiVideoUsd = 0;
  const out: AllocatedShot[] = [];

  const canAffordImage = () =>
    aiImageGenerations + 1 <= limits.maxAiImageGenerations &&
    imageUsd + aiVideoUsd + limits.units.imageUsd <= limits.maxGenerativeUsd + 1e-9;
  const imageOrStock = (shot: Shot, plannedType: ShotType, reason?: string) => {
    if (canAffordImage()) {
      aiImageGenerations += 1;
      imageUsd += limits.units.imageUsd;
      out.push({ ...shot, type: "generated_placeholder", motion: "ken_burns", plannedType, ...(reason ? { degradeReason: reason } : {}) });
    } else {
      out.push({ ...shot, type: "ken_burns_image", motion: "ken_burns", source: "stock", plannedType, degradeReason: reason ?? "tope de imágenes IA alcanzado" });
    }
  };
  const heroSeconds = Math.min(HERO_END_SEC, totalDurationSec);
  let heroReconstruction = 0;

  for (const planned of shots) {
    if (limits.promoteToText?.has(planned.id) && STOCK_SHOT_TYPES.includes(planned.type)) {
      out.push({ ...planned, type: "text", source: "local", motion: "static", plannedType: planned.type,
        degradeReason: "sin material de archivo pertinente y único: tarjeta con el pasaje narrado" });
      continue;
    }
    const shot: Shot = limits.promoteToImage?.has(planned.id) && STOCK_SHOT_TYPES.includes(planned.type)
      ? { ...planned, type: "generated_placeholder", source: "generated", motion: "ken_burns" }
      : planned;
    if (limits.cinematic) {
      const visual = shot.anchoredVisual;
      if (requiresSchematic(visual) && shot.type !== "text") {
        // Acción física sin registro de época: solo un esquema la representa; sin datos cartográficos verificados, el pasaje.
        out.push({ ...shot, type: "text", source: "local", motion: "static", plannedType: shot.type, degradeReason: "representación esquemática requerida (sin datos cartográficos verificados): nunca fotorrealismo" });
        continue;
      }
      if (shot.type === "generated_placeholder" || shot.type === "ai_video") {
        const image = generativeVerdict(visual, "image");
        const hero = tierSeconds(shot.startSec, shot.endSec).HERO;
        const overCap = hero > 0 && heroReconstruction + hero > HERO_RECONSTRUCTION_CAP * heroSeconds + 1e-9;
        const refusal = !image.allowed ? image.reason : overCap ? `reconstrucción en HERO limitada al ${HERO_RECONSTRUCTION_CAP * 100} %` : undefined;
        if (refusal) {
          // Nunca se reserva lo que el Director prohíbe: archivo con la guarda de identidad, o la ausencia.
          out.push({ ...shot, type: "ken_burns_image", motion: "ken_burns", source: "stock", plannedType: shot.type, degradeReason: refusal });
          continue;
        }
        const video = generativeVerdict(visual, "video");
        const before = aiImageGenerations;
        if (shot.type === "ai_video" && !video.allowed) imageOrStock(shot, "ai_video", video.reason);
        else allocateDefault(shot);
        if (aiImageGenerations > before) heroReconstruction += hero;
        continue;
      }
    }
    allocateDefault(shot);
  }

  function allocateDefault(shot: Shot): void {
    if (shot.type === "ai_video") {
      let reason: string | undefined;
      if (!limits.aiVideoEnabled || limits.maxAiVideoClips <= 0) {
        reason = "video IA no habilitado para esta estrategia/entorno";
      } else {
        const eligibility = scoreAiVideoEligibility(
          { id: shot.id, visualIntent: shot.visualIntent, durationSec: shot.durationSec, type: "ai_video", motionRequired: shot.motionRequired },
          limits.aiVideoCostConfig,
        );
        const clipCost = limits.units.veoClipUsd;
        if (eligibility.recommendedAssetType !== "ai_video") {
          reason = `el contenido no justifica video IA (${eligibility.reason})`;
        } else if (ledger.usedClips + 1 > limits.maxAiVideoClips) {
          reason = "tope de clips de video IA alcanzado";
        } else if (aiImageGenerations + 1 > limits.maxAiImageGenerations) {
          reason = "sin imagen de referencia disponible dentro del tope de imágenes";
        } else if (imageUsd + aiVideoUsd + limits.units.imageUsd + clipCost > limits.maxGenerativeUsd + 1e-9) {
          reason = "excedería el tope de costo generativo";
        } else {
          const decision = assertAiVideoBudget(ledger, shot.durationSec, clipCost, totalDurationSec, limits.aiVideoCostConfig);
          if (!decision.allowed) reason = decision.reason;
        }
        if (!reason) {
          ledger = recordAiVideoSpend(ledger, shot.durationSec, clipCost);
          aiImageGenerations += 1;
          imageUsd += limits.units.imageUsd;
          aiVideoUsd += clipCost;
          out.push({ ...shot, plannedType: "ai_video" });
          return;
        }
      }
      imageOrStock(shot, "ai_video", reason);
      return;
    }
    if (shot.type === "generated_placeholder") {
      if (canAffordImage()) {
        aiImageGenerations += 1;
        imageUsd += limits.units.imageUsd;
        out.push({ ...shot, plannedType: shot.type });
      } else {
        out.push({ ...shot, type: "ken_burns_image", motion: "ken_burns", source: "stock", plannedType: shot.type, degradeReason: "tope de imágenes IA alcanzado" });
      }
      return;
    }
    out.push({ ...shot, plannedType: shot.type });
  }

  const count = (types: ShotType[]) => out.filter((s) => types.includes(s.type)).length;
  return {
    shots: out,
    stockVideoCount: count(["stock_video"]),
    stockImageCount: count(["stock_image", "ken_burns_image"]),
    aiImageCount: count(["generated_placeholder"]),
    aiVideoClipCount: ledger.usedClips,
    aiVideoSeconds: round4(ledger.usedSeconds),
    textCount: count(["text", "diagram", "map"]),
    aiImageGenerations,
    imageUsd: round4(imageUsd),
    aiVideoUsd: round4(aiVideoUsd),
  };
}

/** Shots de producto de un guion con duraciones ESTIMADAS (misma forma que produce timeline.ts con duraciones reales). */
export function planShotsFromScript(
  beats: ProductionPlanBeatInput[],
  topic: string,
  strategy: VisualStrategy,
  /** true (planes v3+) = escenas ancladas a su pasaje narrado; false = reparto histórico (v1/v2). */
  anchored = true,
  /** Lee clase e identidad de cada escena (v4+). Por omisión, lo que diga PRODUCTION_PLAN_VERSION. */
  identityPlan: boolean = usesVisualIdentity({ version: PRODUCTION_PLAN_VERSION }),
): { shots: Shot[]; narrationSeconds: number } {
  let cursor = 0;
  const shots: Shot[] = [];
  const identity = anchored && identityPlan;
  const personActions = identity ? personActionIndex(beats) : undefined;
  beats.forEach((beat, i) => {
    const startSec = cursor;
    const endSec = cursor + estimateNarrationSeconds(beat.narration);
    cursor = endSec;
    shots.push(
      ...shotsForSpan({
        beatId: beat.id,
        beatType: beat.type,
        startSec,
        endSec,
        narration: beat.narration,
        typeOffset: i * 2,
        strategy,
        visuals: visualsForBeat(beat, topic, { identity, personActions }),
        anchoring: anchored ? {} : undefined,
      }),
    );
  });
  return { shots, narrationSeconds: cursor };
}

export function computeProductionPlan(input: {
  beats: ProductionPlanBeatInput[];
  topic?: string;
  strategy: VisualStrategy;
  providers: { voice: string; footage: string; image: string; aiVideo: string; music: string };
  /** Solo para pruebas/demo: fuerza la disponibilidad de video IA en vez de leer las flags del entorno. */
  aiVideoEnabled?: boolean;
  /** Duración pedida por el usuario (video_requests.duration_seconds). */
  requestedDurationSeconds?: number;
  /** v5: intención por secuencia del planner. Sin ella el plan es v4, exactamente como antes. */
  sequences?: SequenceIntent[];
  /** Versión sin secuencias (v3 o v4). El producto pide PRODUCT_DEFAULT_PLAN_VERSION; por omisión PRODUCTION_PLAN_VERSION. */
  version?: number;
  /**
   * Escenas de archivo sin material pertinente y único según el preflight de material (material-plan.ts): se
   * planean como imagen IA y su costo entra en el plan. Ignorado en Económico (sin imágenes IA) y en planes con
   * secuencias. Solo se registran los ids de escenas de archivo de ESTE plan.
   */
  materialGapImages?: string[];
}): ProductionPlan {
  const topic = input.topic ?? "";
  if (input.version !== undefined && input.sequences) throw new LongFormPlanNotExecutableError("version y sequences son excluyentes");
  if (input.version !== undefined && input.version !== 3 && input.version !== 4) throw new LongFormPlanNotExecutableError(`versión de plan sin secuencias no soportada: ${input.version}`);
  const version = input.sequences ? (declaresImpact(input.sequences) ? IMPACT_PLAN_VERSION : SEQUENCE_PLAN_VERSION) : (input.version ?? PRODUCTION_PLAN_VERSION);
  let sequenced: { shots: Shot[]; narrationSeconds: number } | undefined;
  if (input.sequences) {
    const check = validateSequenceIntents(input.sequences, input.beats, estimateNarrationSeconds);
    if (declaresImpact(input.sequences)) check.errors.push(...validateImpactIntents(input.sequences));
    if (check.errors.length > 0) throw new LongFormPlanNotExecutableError(`secuencias inválidas: ${check.errors.join("; ")}`);
    // Estimación del plan: cada rol se cuenta como ocupable; la ejecución lo resuelve contra el registro real.
    sequenced = planSequenceShots(input.beats, resolveSequences(input.sequences, PLAN_ESTIMATE_AVAILABILITY));
  }
  const { shots, narrationSeconds } = sequenced ?? planShotsFromScript(input.beats, topic, input.strategy, true, usesVisualIdentity({ version }));
  const voiceCharacters = input.beats.reduce((sum, b) => sum + b.narration.length, 0);
  const voiceCostUsd = round4((voiceCharacters / 1000) * getPricingConfig().elevenLabsUsdPer1kChars);
  const aiVideoAvailable = input.aiVideoEnabled ?? isLongFormAiVideoConfigured();
  const stockIds = new Set(shots.filter((s) => STOCK_SHOT_TYPES.includes(s.type)).map((s) => s.id));
  const materialGapImages = input.strategy === "economical" || input.sequences
    ? []
    : [...new Set(input.materialGapImages ?? [])].filter((id) => stockIds.has(id));
  const limits = {
    ...strategyLimits(input.strategy, voiceCostUsd, { aiVideoEnabled: aiVideoAvailable, units: getGenerativeUnitCosts(input.providers.aiVideo, input.providers.image) }),
    cinematic: usesVisualIdentity({ version }),
    ...(materialGapImages.length > 0 ? { promoteToImage: new Set(materialGapImages) } : {}),
  };
  // Recraft-first (image-priority.ts): original images go to the opening and the key moments first, within the approved
  // image budget at Recraft's price and the Director's rules, with a regeneration reserve. Economical stays archive-only.
  let imagePriority: ImagePriorityPlan | undefined;
  let allocation: AllocationResult;
  if (input.providers.image === "recraft" && input.strategy !== "economical") {
    const perImageUsd = imageUnitUsd("recraft");
    const { planned: maxImages, reserve } = recraftImageBudget(getLongFormBudget().maxImageUsd, perImageUsd);
    const recraftLimits = { ...limits, maxAiImageGenerations: Math.min(limits.maxAiImageGenerations, maxImages) };
    const prioritized = allocateWithImagePriority(shots, new Map(input.beats.map((b) => [b.id, b.type])), maxImages,
      (s) => allocateShotTypes(s, narrationSeconds, recraftLimits));
    allocation = prioritized.allocation;
    imagePriority = { version: RECRAFT_PRIORITY_VERSION, provider: "recraft", plannedImages: allocation.aiImageGenerations, regenerationReserve: reserve,
      openingImages: prioritized.opening, keyMomentImages: prioritized.keyMoments, protectedScenes: prioritized.protectedScenes,
      perImageUsd, styleCreationUsd: RECRAFT_USD_STYLE_CREATION, ceilingUsd: round4((allocation.aiImageGenerations + reserve) * perImageUsd) };
  } else {
    allocation = allocateShotTypes(shots, narrationSeconds, limits);
  }
  // The regeneration reserve is part of the approved ceiling (count and USD), never spent on new scenes.
  const reserveUsd = imagePriority ? round4(imagePriority.regenerationReserve * imagePriority.perImageUsd) : 0;
  const generativeUsd = round4(allocation.imageUsd + allocation.aiVideoUsd + reserveUsd);

  return {
    version,
    ...(input.sequences ? { sequences: input.sequences } : {}),
    strategy: input.strategy,
    durationSeconds: Math.round(narrationSeconds + VIDEO_TAIL_SECONDS),
    shotCount: allocation.shots.length,
    stockVideoCount: allocation.stockVideoCount,
    stockImageCount: allocation.stockImageCount,
    aiImageCount: allocation.aiImageCount,
    aiVideoClipCount: allocation.aiVideoClipCount,
    aiVideoSeconds: allocation.aiVideoSeconds,
    aiVideoBilledSeconds: allocation.aiVideoClipCount * limits.units.veoBilledSeconds,
    deterministicCount: allocation.textCount,
    voiceCharacters,
    scriptHash: computeScriptHash(input.beats),
    beatShotCounts: allocation.shots.reduce<Record<string, number>>((acc, shot) => {
      acc[shot.beatId] = (acc[shot.beatId] ?? 0) + 1;
      return acc;
    }, {}),
    requestedDurationSeconds: input.requestedDurationSeconds,
    aiVideoAvailable: input.strategy === "cinematic" ? aiVideoAvailable : undefined,
    providers: input.providers,
    estimatedVoiceCostUsd: voiceCostUsd,
    estimatedImageCostUsd: round4(allocation.imageUsd + reserveUsd),
    estimatedAiVideoCostUsd: allocation.aiVideoUsd,
    estimatedProviderCostUsd: round4(voiceCostUsd + generativeUsd),
    ...(imagePriority ? { imagePriority } : {}),
    allocation: {
      maxAiImageGenerations: allocation.aiImageGenerations + (imagePriority?.regenerationReserve ?? 0),
      maxAiVideoClips: allocation.aiVideoClipCount,
      maxGenerativeUsd: generativeUsd,
    },
    ...(materialGapImages.length > 0 ? { materialGapImages } : {}),
    estimatedCredits: null,
    confirmedAt: null,
  };
}

function round4(n: number): number {
  return Math.round(n * 10000) / 10000;
}

export class LongFormPlanNotExecutableError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "LongFormPlanNotExecutableError";
  }
}

/**
 * Valida el snapshot confirmado ANTES de cualquier llamada pagada — nunca
 * cae a una estrategia por defecto ni recalcula otro plan en silencio.
 */
export function resolveExecutablePlan(input: {
  confirmedAt: string | null;
  plan: unknown;
  beats: ProductionPlanBeatInput[];
}): ProductionPlan {
  if (!input.confirmedAt) {
    throw new LongFormPlanNotExecutableError("Esta producción de Long Form no tiene una confirmación humana registrada. No se ejecutará.");
  }
  if (!isProductionPlanValue(input.plan)) {
    throw new LongFormPlanNotExecutableError("El plan de producción confirmado falta o es inválido — no se ejecuta un plan por defecto.");
  }
  const plan = input.plan;
  if (!isExecutablePlanVersionValue(plan.version)) {
    throw new LongFormPlanNotExecutableError(`El plan de producción usa una versión (${plan.version}) que este worker no sabe ejecutar de forma segura.`);
  }
  const chars = input.beats.reduce((sum, b) => sum + b.narration.length, 0);
  const scriptChanged = plan.scriptHash ? plan.scriptHash !== computeScriptHash(input.beats) : plan.voiceCharacters !== chars;
  if (scriptChanged) {
    throw new LongFormPlanNotExecutableError("El guion cambió después de confirmar el plan de producción — no se ejecuta un plan distinto al confirmado.");
  }
  return plan;
}
