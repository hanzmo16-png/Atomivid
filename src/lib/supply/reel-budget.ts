import { InvalidEnvVarError } from "@/lib/env-errors";
import { estimateUniversalQuote, type QualityProfileId } from "@/lib/video/quality-profiles";

/** Stored on creation, before the first script call; changing env never raises an existing Reel's cap. */
export function reelProviderSpendCap(env: Record<string, string | undefined> = process.env): number {
  const raw = env.REEL_MAX_PROVIDER_SPEND_USD ?? "1.50";
  const cap = Number(raw);
  if (!/^(?:0|[1-9]\d{0,2})(?:\.\d{1,4})?$/.test(raw) || !(cap > 0 && cap <= 25))
    throw new InvalidEnvVarError("REEL_MAX_PROVIDER_SPEND_USD", "USD positivos, hasta 25 y con un máximo de cuatro decimales");
  return cap;
}

/**
 * Profile-aware spend ceiling stored immutably on creation:
 * - `motion_studio`: preserves the existing `REEL_MAX_PROVIDER_SPEND_USD` cap (default $1.50, or higher safe cost for 60s/90s).
 * - `cinema_ultra`: reserves the exact duration-based safe COGS (e.g. $6.09 for 30s), strictly bounded by DB CHECK <= $25.00.
 */
export function reelProviderSpendCapForProfile(
  profile: QualityProfileId,
  durationSeconds: number,
  env: Record<string, string | undefined> = process.env,
): number {
  const baseCap = reelProviderSpendCap(env);
  if (profile === "motion_studio") {
    const quote = estimateUniversalQuote({ product: "reels", profileId: "motion_studio", durationSeconds });
    return Math.min(25, Math.max(baseCap, quote.safeCostUsd));
  }
  const quote = estimateUniversalQuote({ product: "reels", profileId: "cinema_ultra", durationSeconds });
  if (quote.safeCostUsd > 25) {
    throw new InvalidEnvVarError(
      "REEL_MAX_PROVIDER_SPEND_USD",
      `Cinema Ultra de ${durationSeconds}s requiere USD ${quote.safeCostUsd.toFixed(2)}, superando el tope DB vigente de USD 25.00`,
    );
  }
  return Math.max(baseCap, quote.safeCostUsd);
}

export class ReelBudgetExceededError extends Error {
  readonly customerMessage: string;
  constructor(readonly reason: string, capUsd?: unknown) {
    super(reason);
    this.name = "ReelBudgetExceededError";
    const cap = typeof capUsd === "number" && Number.isFinite(capUsd) ? ` (USD ${capUsd.toFixed(2)})` : "";
    this.customerMessage = (reason === "reel budget exceeded"
      ? `El siguiente paso superaría el presupuesto total de este Reel${cap}. `
      : reason === "reel budget: project id noncanonical"
        ? "No se pudo verificar el presupuesto de esta solicitud. "
        : "No se pudo verificar el costo del siguiente paso de este Reel. ")
      + "No se hizo ninguna llamada nueva. El guion, los archivos y los gastos anteriores se conservan; contacta al soporte antes de continuar.";
  }
}

export const isReelBudgetRefusal = (reason: unknown): reason is string =>
  reason === "reel budget exceeded" || reason === "reel budget: cost unverified" || reason === "reel budget: project id noncanonical";
