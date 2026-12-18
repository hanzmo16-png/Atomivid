import type { ProductionPlan } from "./production-plan-types";

// Optimistic comparison only. The browser never sets prices, eligibility or the plan.
export function planReceipt(plan: ProductionPlan): string {
  const p = plan.providers;
  return JSON.stringify([plan.version, plan.strategy, plan.scriptHash, p?.voice, p?.footage, p?.image,
    p?.aiVideo, p?.music, plan.estimatedProviderCostUsd, plan.shotCount, plan.aiImageCount,
    plan.allocation?.maxAiImageGenerations, plan.allocation?.maxAiVideoClips, plan.allocation?.maxGenerativeUsd,
    plan.materialGapImages, plan.aiVideoAvailable,
    plan.aiVideoClipCount, plan.aiVideoBilledSeconds, plan.stockVideoCount, plan.stockImageCount,
    plan.deterministicCount, plan.requestedDurationSeconds, plan.durationSeconds]);
}

export function planLabel(plan: ProductionPlan) {
  return plan.version === 6 && plan.sequences?.length
    ? "Cinematic V6 · dirección por secuencias e impacto"
    : plan.version === 3 ? "Estándar V3 · sin dirección V6" : "Plan no disponible";
}

export function newPlanBlock(plan: ProductionPlan, enabled: boolean): string | null {
  if (enabled && plan.version !== 6)
    return "El guion no cumple el contrato de secuencias e impacto de V6. Revisa el guion: no se sustituirá por V3.";
  if (plan.version === 6)
    return enabled && plan.sequences?.length ? null : "V6 requiere acceso habilitado y secuencias válidas.";
  return plan.version === 3 ? null : "Versión no disponible para nuevas producciones.";
}

export const PLAN_CHANGED = "El plan cambió desde la vista previa. Recarga y revisa el motor, los recursos y el costo antes de producir.";
