import { test } from "node:test";
import assert from "node:assert/strict";
import { scriptCostCeiling, scriptCallPlan, INPUT_CEILING } from "./script-cost-ceiling";

// Uso real (tokens) de las 16 llamadas del job c2e24d3c (9-dic, llegó a la 3.ª corrección): 456 931 entrada, 115 757 salida.
const OBSERVED = { input: 456_931, output: 115_757, maxInputPerCall: 44_568 };

test("30 min: el peor caso de UNA ejecución se calcula antes de ejecutar y cubre lo observado en producción", () => {
  const c = scriptCostCeiling(30);
  assert.equal(c.callCount, 77);
  assert.equal(Math.round(c.run * 100) / 100, 6.92);
  assert.ok(c.run >= (OBSERVED.input * 2 + OBSERVED.output * 10) / 1e6, "el techo supera el gasto real del fallo más caro");
  assert.ok(Object.values(INPUT_CEILING).some(v => v > OBSERVED.maxInputPerCall));
  assert.equal(Math.round(c.withAllOwnerActions * 100) / 100, 14.13);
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
    assert.equal(configuredScriptCostCeilings().ceilings[30], 6.92);
    process.env.PRICING_SCRIPT_INPUT_USD_PER_1M_TOKENS = "4"; process.env.PRICING_SCRIPT_OUTPUT_USD_PER_1M_TOKENS = "20";
    const c = configuredScriptCostCeilings();
    assert.equal(c.ceilings[30], 13.83, "fixture de Codex 4/20: 13.826 → 13.83");
    assert.deepEqual(c.rates, { inputUsdPer1M: 4, outputUsdPer1M: 20 });
    process.env.ANTHROPIC_LONG_FORM_SCRIPT_MODEL = "claude-haiku-4-5";
    assert.ok(configuredScriptCostCeilings().ceilings[30] < c.ceilings[30], "otro modelo cambia el límite de salida del escritor (8 000)");
  } finally { for (const k of keys) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; } }
});

// Each repair has its own input usage even when it corrects the same review.
test("owner rounds count separate repair inputs without increasing production caps", () => {
  const rates = { inputUsdPer1M: 1, outputUsdPer1M: 0, webSearchUsd: 0 };
  const plan = scriptCallPlan(30);
  const writer = plan.find(c => c.label.startsWith("corrección del guion"))!;
  const reviewAndRepairs = plan.filter(c => c.label.endsWith("(pase 1)"));
  const expected = [writer, ...reviewAndRepairs].reduce((sum, c) => sum + c.count * c.inputTokens / 1e6, 0);
  assert.ok(Math.abs(expected - 0.505) < 1e-10);
  assert.ok(Math.abs(scriptCostCeiling(30, rates).extraRound - expected) < 1e-10);
});

test("citation repair quote covers the generator's actual output allowance", async () => {
  const { readFileSync } = await import("node:fs");
  const source = readFileSync("src/lib/video/long-form/documentary-script.ts", "utf8");
  const marker = source.indexOf('system: jsonResponseSystem("Corrige SOLO las citas inválidas');
  assert.ok(marker > 0);
  const match = source.slice(marker - 150, marker).match(/max_tokens:\s*(\d+)/);
  assert.ok(match);
  const quoted = scriptCallPlan(30).find(c => c.label.startsWith("reparación de referencias del revisor"))!;
  assert.ok(quoted.outputTokens >= Number(match[1]));
});

test("documentary admission quotes the same effective price and all 77 calls before charging", async () => {
  const { configuredScriptDemand, configuredScriptCostCeilings } = await import("./script-cost-config");
  const d = configuredScriptDemand(30);
  assert.equal(d.calls,77);
  assert.equal(d.usd,configuredScriptCostCeilings().ceilings[30]);
  assert.equal(d.units,d.usd);
  assert.equal(d.provider,"anthropic");
  for (const value of [NaN,Infinity,2,31]) assert.throws(()=>configuredScriptDemand(value));
});

test("admission never turns an invalid tariff or an unpriced model into a default quote", async () => {
 const {configuredScriptDemand}=await import("./script-cost-config");
 const names=["PRICING_SCRIPT_INPUT_USD_PER_1M_TOKENS","PRICING_SCRIPT_OUTPUT_USD_PER_1M_TOKENS","ANTHROPIC_LONG_FORM_SCRIPT_MODEL"] as const;
 const old=Object.fromEntries(names.map(k=>[k,process.env[k]]));
 try {
  process.env.PRICING_SCRIPT_INPUT_USD_PER_1M_TOKENS="invalid";
  assert.throws(()=>configuredScriptDemand(30),/price unverified/);
  delete process.env.PRICING_SCRIPT_INPUT_USD_PER_1M_TOKENS;delete process.env.PRICING_SCRIPT_OUTPUT_USD_PER_1M_TOKENS;
  process.env.ANTHROPIC_LONG_FORM_SCRIPT_MODEL="unpriced-model";
  assert.throws(()=>configuredScriptDemand(30),/price unverified/);
 } finally {for(const k of names){if(old[k]===undefined)delete process.env[k];else process.env[k]=old[k];}}
});
