/**
 * Auditoría de sensibilidad financiera de solo lectura para los 4 paquetes comerciales aprobados.
 * NO altera precios públicos, NO activa cobros live, NO cambia PLAN_CONFIGS.
 */
import { buildCommercialPackageCatalog } from "./credit-ledger";

export type SensitivityRow = {
  packageId: string;
  name: string;
  priceUsd: number;
  credits: number;
  pricePerCreditUsd: number;
  stripeFeeUsd: number;
  netRevenueUsd: number;
  baselineCogsUsd: number;
  baselineMarginPct: number;
  shock10MarginPct: number;
  shock20MarginPct: number;
  shock30MarginPct: number;
  meetsTarget60AtBaseline: boolean;
  meetsTarget60AtShock10: boolean;
};

const round2 = (n: number) => Math.round(n * 100) / 100;

export function buildCommercialSensitivityMatrix(
  targetMarginPct = 60,
): SensitivityRow[] {
  const catalog = buildCommercialPackageCatalog();
  return catalog.map((pkg) => {
    const stripeFeeUsd = round2(pkg.monthlyPriceUsd * 0.029 + 0.30);
    const netRevenueUsd = round2(pkg.monthlyPriceUsd - stripeFeeUsd);
    const marginAt = (mult: number) =>
      round2(((netRevenueUsd - pkg.estimatedMaxCogsUsd * mult) / pkg.monthlyPriceUsd) * 100);

    const baselineMarginPct = marginAt(1.0);
    const shock10MarginPct = marginAt(1.1);
    const shock20MarginPct = marginAt(1.2);
    const shock30MarginPct = marginAt(1.3);

    return {
      packageId: pkg.id,
      name: pkg.name,
      priceUsd: pkg.monthlyPriceUsd,
      credits: pkg.includedCredits,
      pricePerCreditUsd: pkg.pricePerCreditUsd,
      stripeFeeUsd,
      netRevenueUsd,
      baselineCogsUsd: pkg.estimatedMaxCogsUsd,
      baselineMarginPct,
      shock10MarginPct,
      shock20MarginPct,
      shock30MarginPct,
      meetsTarget60AtBaseline: baselineMarginPct >= targetMarginPct,
      meetsTarget60AtShock10: shock10MarginPct >= targetMarginPct,
    };
  });
}
