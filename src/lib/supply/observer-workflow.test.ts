import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const yml = readFileSync(".github/workflows/supply-observe.yml", "utf8");

test("el observador de saldos arranca con cada ciclo AQL (BALANCE_STALE), no solo con el schedule de GitHub", () => {
  assert.match(yml, /workflow_run:\s*\n\s*workflows: \["Mystery Shopper AI"\]\s*\n\s*types: \[requested\]/);
  const aql = readFileSync(".github/workflows/mystery-shopper.yml", "utf8");
  assert.match(aql, /^name: Mystery Shopper AI$/m, "el nombre del workflow AQL coincide con el disparador");
});

test("el observador nunca corre por pull requests y sigue sin generar ni escribir en ledger", () => {
  assert.match(yml, /github\.event\.workflow_run\.event != 'pull_request'/);
  assert.match(yml, /permissions:\s*\n\s*contents: read/);
  assert.doesNotMatch(yml, /OPENAI_API_KEY|ANTHROPIC_API_KEY|STRIPE/, "solo claves de lectura de saldo");
  assert.match(yml, /cancel-in-progress: false/);
});
