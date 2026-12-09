import { test } from "node:test";
import assert from "node:assert/strict";
import { scriptCostCeiling, scriptCallPlan, INPUT_CEILING } from "./script-cost-ceiling";

// Uso real (tokens) de las 16 llamadas del job c2e24d3c (9-dic, llegó a la 3.ª corrección): 456 931 entrada, 115 757 salida.
const OBSERVED = { input: 456_931, output: 115_757, maxInputPerCall: 44_568 };

test("30 min: el peor caso de UNA ejecución se calcula antes de ejecutar y cubre lo observado en producción", () => {
  const c = scriptCostCeiling(30);
  assert.equal(c.callCount, 77);
  assert.equal(Math.round(c.run * 100) / 100, 6.91);
  assert.ok(c.run >= (OBSERVED.input * 2 + OBSERVED.output * 10) / 1e6, "el techo supera el gasto real del fallo más caro");
  assert.ok(Object.values(INPUT_CEILING).some(v => v > OBSERVED.maxInputPerCall));
  assert.equal(Math.round(c.withAllOwnerActions * 100) / 100, 13.77);
});

test("el plan usa los límites reales del código (si cambian, esta prueba obliga a recalcular)", () => {
  const plan = scriptCallPlan(30);
  assert.equal(plan.find(c => c.label.startsWith("escritura"))!.count, 4);
  assert.equal(plan.find(c => c.label.startsWith("escritura"))!.outputTokens, 16_000);
  assert.equal(plan.find(c => c.label.startsWith("revisión editorial (pase 1)"))!.outputTokens, 12_000);
  assert.equal(plan.find(c => c.label.startsWith("plan visual"))!.count, 20);
});

test("el formulario de Long Form muestra el costo máximo del guion según la duración escrita", async () => {
  const { readFileSync } = await import("node:fs");
  const page = readFileSync("src/app/dashboard/long-form/new/page.tsx", "utf8");
  const note = readFileSync("src/app/dashboard/long-form/new/ScriptCostNote.tsx", "utf8");
  assert.match(page, /<ScriptCostNote[\s\S]*scriptCostCeiling\(i \+ 3\)\.run/);
  assert.match(note, /Costo máximo del guion para \{minutes\} min/);
  assert.match(note, /getElementById\("duration_minutes"\)/);
  assert.ok(scriptCostCeiling(3).run > 0 && scriptCostCeiling(30).run > scriptCostCeiling(10).run, "más minutos, más costo máximo");
});
