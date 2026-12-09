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
  assert.match(page, /<ScriptCostNote[\s\S]*configuredScriptCostCeilings\(\)\.ceilings/);
  assert.match(note, /Costo máximo del guion para \{minutes\} min/);
  assert.match(note, /getElementById\("duration_minutes"\)/);
  assert.ok(scriptCostCeiling(3).run > 0 && scriptCostCeiling(30).run > scriptCostCeiling(10).run, "más minutos, más costo máximo");
});

test("auditoría Codex A3: el costo visible usa las tarifas y el modelo EFECTIVOS del servidor, no los valores por defecto", async () => {
  const { configuredScriptCostCeilings } = await import("./script-cost-config");
  const keys = ["PRICING_SCRIPT_INPUT_USD_PER_1M_TOKENS", "PRICING_SCRIPT_OUTPUT_USD_PER_1M_TOKENS", "ANTHROPIC_LONG_FORM_SCRIPT_MODEL", "ANTHROPIC_SCRIPT_MODEL"] as const;
  const saved = Object.fromEntries(keys.map(k => [k, process.env[k]]));
  try {
    for (const k of keys) delete process.env[k];
    assert.equal(configuredScriptCostCeilings().ceilings[30], 6.91);
    process.env.PRICING_SCRIPT_INPUT_USD_PER_1M_TOKENS = "4"; process.env.PRICING_SCRIPT_OUTPUT_USD_PER_1M_TOKENS = "20";
    const c = configuredScriptCostCeilings();
    assert.equal(c.ceilings[30], 13.81, "fixture de Codex 4/20: 13.806 → 13.81");
    assert.deepEqual(c.rates, { inputUsdPer1M: 4, outputUsdPer1M: 20 });
    process.env.ANTHROPIC_LONG_FORM_SCRIPT_MODEL = "claude-haiku-4-5";
    assert.ok(configuredScriptCostCeilings().ceilings[30] < c.ceilings[30], "otro modelo cambia el límite de salida del escritor (8 000)");
  } finally { for (const k of keys) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; } }
});
