import assert from "node:assert/strict";
import test from "node:test";
import {
  APPROVED_PLANS,
  buildMultiPlanFormatMatrix,
  buildTenFormatMatrix,
} from "./ten-format-matrix";

test("matriz de 10 formatos cubre todos los productos, cero deficitarios y procedencia estricta", () => {
  const rows = buildTenFormatMatrix();
  assert.equal(rows.length, 10);
  const expectedIds = [
    "reel-30s", "reel-60s", "yt-5m", "yt-10m", "yt-15m",
    "yt-20m", "yt-25m", "yt-30m", "audio-podcast-30m", "video-podcast-30m",
  ];
  assert.deepEqual(rows.map((r) => r.id), expectedIds);

  const validBases = new Set(["MEASURED", "ESTIMATED", "MODELED", "BUDGET_CAP", "UNVERIFIED"]);
  for (const r of rows) {
    assert.ok(validBases.has(r.basis), `${r.id} tiene basis inválida: ${r.basis}`);
    assert.ok(r.productionRef.length > 0, `${r.id} requiere productionRef`);
    assert.equal(r.isLossMaking, false, `${r.id} no debe dar pérdida`);
    assert.ok(r.grossMarginPct >= 60, `${r.id} margen ${r.grossMarginPct}% < 60%`);
  }

  // Civilizaciones V2: $23.56 MEDIDO a 22.42 min (NO confundir con techo $26.00 a 30 min)
  const civ = rows.find((r) => r.id === "yt-30m")!;
  assert.equal(civ.basis, "MEASURED");
  assert.equal(civ.totalCostUsd, 23.56);
  assert.equal(civ.deliveredDurationMinutes, 22.42);
  assert.equal(civ.targetDurationMinutes, 30);
  assert.equal(civ.budgetCapUsd, 26.0);

  // Extraterrestres V2: 25.27 min entregado, techo $26.00 no etiquetado falsamente como MEASURED
  const et = rows.find((r) => r.id === "yt-25m")!;
  assert.equal(et.basis, "BUDGET_CAP");
  assert.equal(et.deliveredDurationMinutes, 25.27);
  assert.equal(et.budgetCapUsd, 26.0);
});

test("matriz multi-plan cubre 4 paquetes aprobados × 10 formatos con shocks de COGS", () => {
  const rows = buildMultiPlanFormatMatrix();
  assert.equal(rows.length, APPROVED_PLANS.length * 10);
  for (const r of rows) {
    assert.equal(r.isLossMaking, false, `${r.formatId}/${r.planId} no debe dar pérdida`);
    assert.ok(r.shock10MarginPct <= r.grossMarginPct);
    assert.ok(r.shock20MarginPct <= r.shock10MarginPct);
    assert.ok(r.shock30MarginPct <= r.shock20MarginPct);
  }
});
