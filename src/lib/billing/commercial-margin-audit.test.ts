import assert from "node:assert/strict";
import test from "node:test";
import { buildCommercialSensitivityMatrix } from "./commercial-margin-audit";

test("los 4 paquetes aprobados cumplen >= 60% de margen bruto en escenario base y +10%", () => {
  const rows = buildCommercialSensitivityMatrix(60);
  assert.equal(rows.length, 4);

  for (const r of rows) {
    assert.equal(r.meetsTarget60AtBaseline, true, `${r.name} base margin ${r.baselineMarginPct}% < 60%`);
    assert.equal(r.meetsTarget60AtShock10, true, `${r.name} +10% margin ${r.shock10MarginPct}% < 60%`);
    assert.ok(r.shock10MarginPct < r.baselineMarginPct);
    assert.ok(r.shock20MarginPct < r.shock10MarginPct);
    assert.ok(r.shock30MarginPct < r.shock20MarginPct);
  }
});
