import assert from "node:assert/strict";
import test from "node:test";
import {
  APPROVED_PLANS,
  YT_30M_RECONCILIATION,
  buildMultiPlanFormatMatrix,
  buildTenFormatMatrix,
} from "./ten-format-matrix";

test("matriz de 10 formatos separa observado, modelado 30m, extrapolación lineal y techo BUDGET_CAP", () => {
  const rows = buildTenFormatMatrix();
  assert.equal(rows.length, 10);
  for (const r of rows) {
    assert.ok(r.productionRef.length > 0, `${r.id} requiere productionRef`);
    assert.equal(r.isLossMaking, false, `${r.id} no debe dar pérdida`);
    assert.ok(r.grossMarginPct >= 60, `${r.id} margen ${r.grossMarginPct}% < 60%`);
  }

  const civ = rows.find((r) => r.id === "yt-30m")!;
  assert.equal(civ.basis, "MEASURED");
  assert.equal(civ.observedDeliveredCostUsd, 23.56);
  assert.equal(civ.deliveredDurationMinutes, 22.42);
  assert.equal(civ.targetDurationModeledCostUsd, 26.81);
  assert.equal(civ.budgetCapUsd, 26.0);
  assert.equal(civ.exceedsBudgetCap, true);
  assert.equal(civ.budgetCapGapUsd, 0.81);
  assert.equal(YT_30M_RECONCILIATION.naiveLinear30MinUsd, 31.53);
  assert.equal(YT_30M_RECONCILIATION.optimized30MinModeledCostUsd, 25.65);
  assert.equal(YT_30M_RECONCILIATION.optimizedHeadroomUnderCapUsd, 0.35);
  assert.ok(YT_30M_RECONCILIATION.optimized30MinModeledCostUsd <= YT_30M_RECONCILIATION.budgetCapUsd);
});

test("matriz multi-plan evalúa 40 combinaciones y distingue créditos incluidos vs recarga/acumulación", () => {
  const rows = buildMultiPlanFormatMatrix();
  assert.equal(rows.length, APPROVED_PLANS.length * 10);
  for (const r of rows) {
    assert.equal(r.isLossMaking, false, `${r.formatId}/${r.planId} no debe dar pérdida`);
    assert.ok(r.shock10MarginPct <= r.grossMarginPct);
    assert.ok(r.shock20MarginPct <= r.shock10MarginPct);
    assert.ok(r.shock30MarginPct <= r.shock20MarginPct);
  }

  // Starter incluye 16 créditos: yt-30m requiere 65 → déficit 49 cr
  const starter30m = rows.find((r) => r.formatId === "yt-30m" && r.planId === "starter")!;
  assert.equal(starter30m.creditEligibility, "REQUIRES_TOPUP_OR_ACCUMULATION");
  assert.equal(starter30m.creditShortage, 49);

  // Studio incluye 130 créditos: yt-30m cabe dentro del paquete
  const studio30m = rows.find((r) => r.formatId === "yt-30m" && r.planId === "studio")!;
  assert.equal(studio30m.creditEligibility, "INCLUDED_IN_PLAN");
  assert.equal(studio30m.creditShortage, 0);
});
