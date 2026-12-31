import assert from "node:assert/strict";
import test from "node:test";
import { buildProductEconomicsAudit } from "./product-economics-audit";

test("verifica equivalencias mínimas de créditos contra costos históricos reales y cero escenarios deficitarios", () => {
  const rows = buildProductEconomicsAudit();
  assert.equal(rows.length, 8);

  const reelV7 = rows.find((r) => r.id === "reel-30s-cinema-ultra")!;
  assert.equal(reelV7.minCreditsAtWorstCaseCogs, 11);
  assert.equal(reelV7.currentCommercialCredits, 12);
  assert.equal(reelV7.potentiallyDeficit, false);

  const civV2 = rows.find((r) => r.id === "long-form-30m-cinema-ultra-civ")!;
  assert.equal(civV2.minCreditsAtWorstCaseCogs, 47);
  assert.equal(civV2.currentCommercialCredits, 65);
  assert.equal(civV2.meets60PctAtBaseline, true);

  const doc26 = rows.find((r) => r.id === "long-form-30m-cinema-ultra-cap")!;
  assert.equal(doc26.minCreditsAtWorstCaseCogs, 52);
  assert.equal(doc26.currentCommercialCredits, 65);
  assert.equal(doc26.meets60PctAtBaseline, true);

  for (const r of rows) {
    assert.equal(r.potentiallyDeficit, false, `${r.id} no debe ser deficitario`);
    assert.ok(r.shock10MarginPct < r.baselineMarginPct);
    assert.ok(r.shock20MarginPct < r.shock10MarginPct);
    assert.ok(r.shock30MarginPct < r.shock20MarginPct);
  }
});
