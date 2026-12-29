/**
 * ATOMIVID — Motor puro de cotización, reserva presupuestaria, créditos diferenciados
 * y conciliación financiera para los 3 productos visuales × 2 perfiles de calidad.
 *
 * GARANTÍAS:
 * 1. Cero discrepancia entre créditos publicados, `safeCostUsd` y `reservedCapUsd`.
 * 2. Separación estricta de créditos por `(product, profileId, durationSeconds)`.
 * 3. Conciliación idempotente: preserva cargos `uncertain`, libera solo si gasto === 0.
 * 4. Propuesta comercial de paquetes lista para aprobación (`liveBillingEnabled: false`).
 *    NO modifica precios de Stripe ni activa cobros nuevos prematuramente.
 */
import {
  estimateUniversalQuote,
  type CommercialVisualProductId,
  type QualityProfileId,
  type UniversalQuote,
} from "@/lib/video/quality-profiles";

export type CreditReservationStatus = "reserved" | "settled" | "released" | "uncertain";

export type ProductionCreditReservation = {
  idempotencyKey: string;
  product: CommercialVisualProductId;
  requestId: string;
  userId: string;
  profileId: QualityProfileId;
  durationSeconds: number;
  presenterMinutes: number;
  reservedCredits: number;
  reservedCapUsd: number;
  quotedSafeCostUsd: number;
  status: CreditReservationStatus;
  actualCostUsd: number | null;
  varianceUsd: number | null;
};

export type SettlementResult = ProductionCreditReservation & {
  reconciled: boolean;
  requiresManualReview: boolean;
};

export class CreditMismatchError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "CreditMismatchError";
  }
}

const round4 = (n: number) => Math.round(n * 10_000) / 10_000;

/** Clave idempotente única por producto y solicitud. */
export function buildReservationKey(product: CommercialVisualProductId, requestId: string): string {
  const cleanId = requestId.trim();
  if (!cleanId) throw new CreditMismatchError("requestId vacío en reserva de créditos");
  return `${product}:${cleanId}`;
}

/**
 * Crea una reserva financiera validada contra la cotización real.
 * Falla en cerrado si el tope presupuestario reservado NO cubre el `safeCostUsd`
 * o si los créditos no coinciden con el perfil/producto/duración.
 */
export function createValidatedReservation(input: {
  product: CommercialVisualProductId;
  requestId: string;
  userId: string;
  profileId: QualityProfileId;
  durationSeconds: number;
  presenterMinutes?: number;
  overrideCapUsd?: number;
}): { quote: UniversalQuote; reservation: ProductionCreditReservation } {
  const quote = estimateUniversalQuote({
    product: input.product,
    profileId: input.profileId,
    durationSeconds: input.durationSeconds,
    presenterMinutes: input.presenterMinutes,
  });

  const reservedCapUsd = round4(
    input.overrideCapUsd !== undefined ? input.overrideCapUsd : quote.safeCostUsd,
  );

  // Nunca permitir que una reserva quede por debajo del costo seguro cotizado.
  if (!Number.isFinite(reservedCapUsd) || reservedCapUsd + 1e-6 < quote.safeCostUsd) {
    throw new CreditMismatchError(
      `Tope reservado ($${reservedCapUsd.toFixed(2)}) menor al COGS seguro cotizado ($${quote.safeCostUsd.toFixed(2)}) para ${input.product}/${input.profileId}/${input.durationSeconds}s`,
    );
  }

  // En Reels, respetar el techo duro de PostgreSQL (<= USD 25.00).
  if (input.product === "reels" && reservedCapUsd > 25) {
    throw new CreditMismatchError(
      `Reserva Reels ($${reservedCapUsd.toFixed(2)}) supera el tope DB permitido de USD 25.00`,
    );
  }

  return {
    quote,
    reservation: {
      idempotencyKey: buildReservationKey(input.product, input.requestId),
      product: input.product,
      requestId: input.requestId.trim(),
      userId: input.userId.trim(),
      profileId: input.profileId,
      durationSeconds: quote.durationSeconds,
      presenterMinutes: quote.presenterMinutes,
      reservedCredits: quote.proposedCredits,
      reservedCapUsd,
      quotedSafeCostUsd: quote.safeCostUsd,
      status: "reserved",
      actualCostUsd: null,
      varianceUsd: null,
    },
  };
}

/** Verifica integridad entre cotización publicada y reserva guardada antes de pagar a proveedores. */
export function assertQuoteMatchesReservation(
  quote: UniversalQuote,
  reservation: ProductionCreditReservation,
): void {
  if (reservation.product !== quote.product || reservation.profileId !== quote.profileId) {
    throw new CreditMismatchError("Discrepancia de producto/perfil entre cotización y reserva");
  }
  if (reservation.reservedCredits !== quote.proposedCredits) {
    throw new CreditMismatchError(
      `Discrepancia de créditos: reserva=${reservation.reservedCredits} vs cotización=${quote.proposedCredits}`,
    );
  }
  if (reservation.reservedCapUsd + 1e-6 < quote.safeCostUsd) {
    throw new CreditMismatchError(
      `Reserva insuficiente: cap=$${reservation.reservedCapUsd} < cotización=$${quote.safeCostUsd}`,
    );
  }
}

/** Concilia una reserva tras finalizar, fallar o quedar incierta una producción. */
export function settleReservation(
  reservation: ProductionCreditReservation,
  outcome: { status: "succeeded" | "failed_not_sent" | "uncertain"; actualCostUsd?: number },
): SettlementResult {
  if (outcome.status === "failed_not_sent") {
    return {
      ...reservation,
      status: "released",
      actualCostUsd: 0,
      varianceUsd: round4(-reservation.quotedSafeCostUsd),
      reconciled: true,
      requiresManualReview: false,
    };
  }
  if (outcome.status === "uncertain") {
    return {
      ...reservation,
      status: "uncertain",
      actualCostUsd: outcome.actualCostUsd ?? null,
      varianceUsd: null,
      reconciled: false,
      requiresManualReview: true,
    };
  }
  const actual = round4(Math.max(0, outcome.actualCostUsd ?? 0));
  const variance = round4(actual - reservation.quotedSafeCostUsd);
  return {
    ...reservation,
    status: "settled",
    actualCostUsd: actual,
    varianceUsd: variance,
    reconciled: true,
    requiresManualReview: actual > reservation.reservedCapUsd + 1e-4,
  };
}

export type CommercialPackageProposal = {
  id: "starter_credits" | "creator_credits" | "studio_credits" | "cinema_pack";
  name: string;
  monthlyPriceUsd: number;
  includedCredits: number;
  pricePerCreditUsd: number;
  /** Ejemplos reales de qué produce el paquete con separación estricta de créditos. */
  examples: {
    motionStudioReels30s: number;
    cinemaUltraReels30s: number;
    longForm30mMotionStudio: number;
    longForm30mCinemaUltra: number;
  };
  estimatedMaxCogsUsd: number;
  estimatedMinGrossMarginPct: number;
  liveBillingEnabled: false;
};

/**
 * Propuesta consolidada de paquetes por créditos lista para aprobación de dirección.
 * `liveBillingEnabled: false` — NO activa cobros ni altera `PLAN_CONFIGS` / Stripe todavía.
 */
export function buildCommercialPackageCatalog(): CommercialPackageProposal[] {
  const packages: Array<{
    id: CommercialPackageProposal["id"];
    name: string;
    monthlyPriceUsd: number;
    includedCredits: number;
  }> = [
    { id: "starter_credits", name: "Starter", monthlyPriceUsd: 29, includedCredits: 16 },
    { id: "creator_credits", name: "Creator", monthlyPriceUsd: 79, includedCredits: 48 },
    { id: "studio_credits", name: "Studio", monthlyPriceUsd: 199, includedCredits: 130 },
    { id: "cinema_pack", name: "Cinema Pack (Add-on)", monthlyPriceUsd: 149, includedCredits: 90 },
  ];

  // Peor caso conservador: ~$0.50 COGS seguro por crédito (basado en Cinema Ultra 30s = $6.09 / 12 cr).
  const WORST_CASE_COGS_PER_CREDIT = 0.5075;

  return packages.map((pkg) => {
    const stripeFee = pkg.monthlyPriceUsd * 0.029 + 0.30;
    const netRevenue = pkg.monthlyPriceUsd - stripeFee;
    const estimatedMaxCogsUsd = Math.round(pkg.includedCredits * WORST_CASE_COGS_PER_CREDIT * 100) / 100;
    const marginPct = Math.round(((netRevenue - estimatedMaxCogsUsd) / pkg.monthlyPriceUsd) * 10000) / 100;

    return {
      ...pkg,
      pricePerCreditUsd: Math.round((pkg.monthlyPriceUsd / pkg.includedCredits) * 100) / 100,
      examples: {
        motionStudioReels30s: Math.floor(pkg.includedCredits / 2),
        cinemaUltraReels30s: Math.floor(pkg.includedCredits / 12),
        longForm30mMotionStudio: Math.floor(pkg.includedCredits / 29),
        longForm30mCinemaUltra: Math.floor(pkg.includedCredits / 65),
      },
      estimatedMaxCogsUsd,
      estimatedMinGrossMarginPct: marginPct,
      liveBillingEnabled: false,
    };
  });
}
