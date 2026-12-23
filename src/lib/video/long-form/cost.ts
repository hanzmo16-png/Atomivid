import { longFormRenderTimeout } from "./render-timeout";
import type { LongFormCostEstimate, NarrativeBeat } from "./types";
import { getPricingConfig } from "@/lib/billing/pricing";
import { MAX_RENDER_ATTEMPTS } from "@/lib/video/limits";

/** Minutos máximos del job de render long_form (timeout-minutes de .github/workflows/render.yml). */
export const LONG_FORM_RENDER_JOB_TIMEOUT_MIN = 330;
/** Peor caso del render (fuera del ledger): intentos máximos × timeout del job × tarifa. Cuenta dentro del techo total. */
export function longFormRenderCeilingUsd(durationSeconds?: number | null): number {
  return MAX_RENDER_ATTEMPTS * longFormRenderTimeout(durationSeconds).jobMinutes * getPricingConfig().renderUsdPerMinute;
}

export type LongFormBudget = {
  maxTotalUsd: number;
  maxLlmUsd: number;
  maxTtsUsd: number;
  maxImageUsd: number;
};

export const DEFAULT_LONG_FORM_BUDGET: LongFormBudget = {
  // Techo total por producción, aplicado en el servidor (confirmar y worker leen este mismo valor; LONG_FORM_MAX_TOTAL_USD
  // lo sobrescribe). 12 → 20 autorizado por Hans el 23-11-2026: el documental de Nazca (20 min) estima 12,22 y con 12 no
  // podía confirmarse. Es un tope, no un gasto: la autorización de cada pedido sigue siendo subtotal + contingencia ≤ 20.
  maxTotalUsd: 20,
  maxLlmUsd: 3,
  maxTtsUsd: 6,
  maxImageUsd: 2,
};

function envNumber(name: string, fallback: number, env: Record<string, string | undefined>): number {
  const raw = env[name];
  if (!raw) return fallback;
  const n = Number(raw);
  return Number.isFinite(n) && n >= 0 ? n : fallback;
}

const SCOPED_REQUEST_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** Hard safety upper bound for a single-request scoped budget authorization. */
export const MAX_SCOPED_REQUEST_BUDGET_USD = 30;

/**
 * Resolves a single-request ceiling from `LONG_FORM_REQUEST_MAX_TOTAL_USD`
 * (format: "<uuid>=<usd>" or "<uuid>:<usd>", comma/semicolon separated).
 * Never raises the global product cap for any other request.
 */
export function parseScopedRequestMaxTotalUsd(
  raw: string | undefined,
  requestId: string | undefined,
): number | null {
  if (!raw || !requestId || !SCOPED_REQUEST_UUID.test(requestId.trim())) return null;
  const target = requestId.trim().toLowerCase();
  for (const entry of raw.split(/[;,]/)) {
    const trimmed = entry.trim();
    if (!trimmed) continue;
    const match = trimmed.match(/^([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\s*[:=]\s*(\d+(?:\.\d+)?)$/i);
    if (!match) continue;
    if (match[1].toLowerCase() !== target) continue;
    const usd = Number(match[2]);
    if (Number.isFinite(usd) && usd > 0 && usd <= MAX_SCOPED_REQUEST_BUDGET_USD) {
      return usd;
    }
  }
  return null;
}

export function getLongFormBudget(
  env: Record<string, string | undefined> = process.env,
  requestId?: string,
): LongFormBudget {
  const baseMaxTotalUsd = envNumber("LONG_FORM_MAX_TOTAL_USD", DEFAULT_LONG_FORM_BUDGET.maxTotalUsd, env);
  const scopedUsd = parseScopedRequestMaxTotalUsd(env.LONG_FORM_REQUEST_MAX_TOTAL_USD, requestId);
  return {
    maxTotalUsd: scopedUsd !== null ? scopedUsd : baseMaxTotalUsd,
    maxLlmUsd: envNumber("LONG_FORM_MAX_LLM_USD", DEFAULT_LONG_FORM_BUDGET.maxLlmUsd, env),
    maxTtsUsd: envNumber("LONG_FORM_MAX_TTS_USD", DEFAULT_LONG_FORM_BUDGET.maxTtsUsd, env),
    maxImageUsd: envNumber("LONG_FORM_MAX_IMAGE_USD", DEFAULT_LONG_FORM_BUDGET.maxImageUsd, env),
  };
}

/** Image dollars follow generated shots, not one still per beat. */
export function estimateLongFormCost(input: {
  durationSec: number;
  beats: NarrativeBeat[];
  llmUsd?: number;
  ttsUsdPer1kChars?: number;
  imageUsdEach?: number;
}): LongFormCostEstimate {
  const narration = input.beats.map((b) => b.narration).join(" ");
  const chars = narration.length;
  const shots = input.beats.flatMap((b) => b.shots);
  const ttsRate = input.ttsUsdPer1kChars ?? 0.3;
  const imageEach = input.imageUsdEach ?? 0.04;
  const generatedStills = shots.filter(
    (s) => s.type === "generated_placeholder" || s.source === "generated",
  ).length;
  const llmUsd = input.llmUsd ?? 0.4;
  const ttsUsd = (chars / 1000) * ttsRate;
  const imageUsd = generatedStills * imageEach;
  const visualUsd = imageUsd;
  const totalUsd = llmUsd + ttsUsd + visualUsd;
  const minutes = Math.max(input.durationSec / 60, 0.01);
  return {
    durationSec: input.durationSec,
    sceneCount: input.beats.length,
    assetCount: shots.length,
    llmUsd: round4(llmUsd),
    ttsUsd: round4(ttsUsd),
    imageUsd: round4(imageUsd),
    visualUsd: round4(visualUsd),
    totalUsd: round4(totalUsd),
    usdPerMinute: round4(totalUsd / minutes),
  };
}

export function assertWithinBudget(
  estimate: LongFormCostEstimate,
  budget = getLongFormBudget(),
): void {
  if (estimate.llmUsd > budget.maxLlmUsd) {
    throw new Error(`LLM budget exceeded: ${estimate.llmUsd} > ${budget.maxLlmUsd}`);
  }
  if (estimate.ttsUsd > budget.maxTtsUsd) {
    throw new Error(`TTS budget exceeded: ${estimate.ttsUsd} > ${budget.maxTtsUsd}`);
  }
  if (estimate.imageUsd > budget.maxImageUsd) {
    throw new Error(`Image budget exceeded: ${estimate.imageUsd} > ${budget.maxImageUsd}`);
  }
  if (estimate.totalUsd > budget.maxTotalUsd) {
    throw new Error(`Total budget exceeded: ${estimate.totalUsd} > ${budget.maxTotalUsd}`);
  }
}

export type DocumentaryCostProfile = "economical" | "balanced" | "cinematic";

export type DocumentaryProfileCostBreakdown = {
  durationMinutes: number;
  profile: DocumentaryCostProfile;
  estimatedWords: number;
  estimatedChars: number;
  estimatedVoiceUsd: number;
  estimatedImagesUsd: number;
  estimatedAiVideoUsd: number;
  estimatedScriptTypicalUsd: number;
  estimatedRenderCeilingUsd: number;
  estimatedProviderCashUsd: number;
  estimatedWorstCaseTotalUsd: number;
  providerUsdPerMinute: number;
};

/**
 * Matriz transparente de costo estimado por duración (5, 10, 20, 30 min) y perfil de calidad,
 * calculada desde las tarifas vigentes de `getPricingConfig()` y los techos de `getLongFormBudget()`.
 * Pura y sin red — no altera precios comerciales ni facturación.
 */
export function estimateDocumentaryProfileCost(input: {
  durationMinutes: number;
  profile: DocumentaryCostProfile;
  imageProvider?: "openai" | "recraft" | "flux";
  aiVideoProvider?: "veo" | "runway";
  aiVideoEnabled?: boolean;
}): DocumentaryProfileCostBreakdown {
  const pricing = getPricingConfig();
  const budget = getLongFormBudget();
  const minutes = Math.max(1, Math.round(input.durationMinutes));
  const durationSeconds = minutes * 60;
  const estimatedWords = Math.round(durationSeconds * 2.5);
  const estimatedChars = Math.round(estimatedWords * 6);
  const estimatedVoiceUsd = round4((estimatedChars / 1000) * pricing.elevenLabsUsdPer1kChars);

  const imageProvider = input.imageProvider ?? "recraft";
  const unitImageUsd = imageProvider === "flux" ? 0.025 : imageProvider === "recraft" ? 0.04 : 0.05;
  const approxShots = Math.max(12, Math.round(durationSeconds / 4));
  const plannedImages =
    input.profile === "economical"
      ? 0
      : Math.min(Math.floor(budget.maxImageUsd / unitImageUsd), Math.ceil(approxShots * (input.profile === "cinematic" ? 0.33 : 0.25)));
  const estimatedImagesUsd = round4(plannedImages * unitImageUsd);

  const aiVideoClipUsd = input.aiVideoProvider === "runway" ? 0.5 : 0.96;
  const aiVideoClips =
    input.profile === "cinematic" && input.aiVideoEnabled
      ? Math.min(input.aiVideoProvider === "runway" ? 15 : 10, Math.max(2, Math.round(minutes / 3)))
      : 0;
  const estimatedAiVideoUsd = round4(aiVideoClips * aiVideoClipUsd);

  const estimatedScriptTypicalUsd = round4(0.25 + minutes * 0.05);
  const estimatedRenderCeilingUsd = round4(longFormRenderCeilingUsd(durationSeconds));
  const estimatedProviderCashUsd = round4(estimatedScriptTypicalUsd + estimatedVoiceUsd + estimatedImagesUsd + estimatedAiVideoUsd);
  const estimatedWorstCaseTotalUsd = round4(estimatedProviderCashUsd + estimatedRenderCeilingUsd);

  return {
    durationMinutes: minutes,
    profile: input.profile,
    estimatedWords,
    estimatedChars,
    estimatedVoiceUsd,
    estimatedImagesUsd,
    estimatedAiVideoUsd,
    estimatedScriptTypicalUsd,
    estimatedRenderCeilingUsd,
    estimatedProviderCashUsd,
    estimatedWorstCaseTotalUsd,
    providerUsdPerMinute: round4(estimatedProviderCashUsd / minutes),
  };
}

function round4(n: number): number {
  return Math.round(n * 10000) / 10000;
}
