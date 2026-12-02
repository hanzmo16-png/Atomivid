import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
// @ts-expect-error -- js-yaml (dependencia transitiva) no trae tipos; solo se usa load() para validar YAML.
import { load as loadYaml } from "js-yaml";

const yml = readFileSync(".github/workflows/supply-observe.yml", "utf8");

test("el observador de saldos arranca con cada ciclo AQL (BALANCE_STALE), no solo con el schedule de GitHub", () => {
  assert.match(yml, /workflow_run:\s*\n\s*workflows: \["Mystery Shopper AI"\]\s*\n\s*types: \[requested\]/);
  const aql = readFileSync(".github/workflows/mystery-shopper.yml", "utf8");
  assert.match(aql, /^name: Mystery Shopper AI$/m, "el nombre del workflow AQL coincide con el disparador");
});

test("el observador nace con los mismos eventos que el ciclo AQL (workflow_run llegó 4-12 min tarde el 2-dic)", () => {
  assert.match(yml, /repository_dispatch:\s*\n\s*types: \[aql-tick\]/);
  assert.match(yml, /^  deployment_status:$/m);
  assert.match(yml, /github\.event\.action == 'aql-tick'/);
  assert.match(yml, /github\.event\.deployment_status\.state == 'success' &&\s*\n\s*github\.event\.deployment\.environment == 'Production'/);
  const aql = readFileSync(".github/workflows/mystery-shopper.yml", "utf8");
  assert.match(aql, /types: \[mystery-shopper-run, aql-tick\]/, "el tick de Vercel sigue siendo «aql-tick»");
  assert.match(aql, /github\.event\.deployment\.environment == 'Production'/);
  // Resolución del run AQL hermano: por evento filtrado en jq (el ?event= de la API llega con retraso) y ventana de 2 min.
  assert.match(yml, /select\(\.event == \\"\$GITHUB_EVENT_NAME\\" and \.head_sha == \\"\$GITHUB_SHA\\" and \(\.created_at \| fromdateiso8601\) >= \(\$mine - 120\)\)/);
  assert.match(yml, /sort_by\(\(\.created_at \| fromdateiso8601\) - \$mine \| fabs\)/, "el run más cercano, no el más antiguo");
  assert.match(yml, /if \[ "\$ql" != skipped \]/, "descarta runs cuyo quality-loop quedó omitido (pending, Preview, mystery-shopper-run)");
  assert.doesNotMatch(yml, /runs\?event=/);
});

test("el observador nunca corre por pull requests y sigue sin generar ni escribir en ledger", () => {
  assert.match(yml, /github\.event_name == 'workflow_run' && github\.event\.workflow_run\.event == 'workflow_dispatch'/);
  assert.doesNotMatch(yml, /pull_request/);
  assert.match(yml, /permissions:\s*\n\s*contents: read/);
  assert.doesNotMatch(yml, /OPENAI_API_KEY|ANTHROPIC_API_KEY|STRIPE/, "solo claves de lectura de saldo");
  assert.match(yml, /cancel-in-progress: \$\{\{ github\.event_name == 'repository_dispatch' \|\| github\.event_name == 'deployment_status' \}\}/);
});

test("ciclos AQL lentos: relee cada 120 s hasta que el ciclo llega a «Recorrido» (tope 8 min) y la concurrencia es por job", () => {
  assert.match(yml, /startswith\("Recorrido"\)/);
  assert.match(yml, /-ge 120 \]; then node --import tsx scripts\/supply\/monitor\.ts/);
  assert.match(yml, /-lt 480 \]/);
  assert.match(yml, /\n    concurrency:\n      group: atomivid-supply-observation/, "concurrencia dentro del job, no del workflow");
  assert.doesNotMatch(yml, /^concurrency:/m);
  assert.match(yml, /actions: read/);
  const aql = readFileSync(".github/workflows/mystery-shopper.yml", "utf8");
  assert.match(aql, /^  quality-loop:$/m);
  assert.match(aql, /- name: Recorrido periódico no mutante/, "el paso que lee provider-readiness conserva su nombre");
});

test("los workflows del Sentinel son YAML válido para GitHub (sin claves duplicadas)", () => {
  // GitHub rechaza claves duplicadas (#396 dejó dos `env:` en un paso y el workflow no llegó a ejecutarse).
  for (const f of [".github/workflows/supply-observe.yml", ".github/workflows/apply-supabase-migration.yml"]) {
    assert.doesNotThrow(() => loadYaml(readFileSync(f, "utf8")), f);
  }
  const step = yml.slice(yml.indexOf("- name: Read billing endpoints"));
  assert.equal(step.match(/^ {8}env:$/gm)?.length, 1, "un único bloque env en el paso del observador");
  assert.match(step, /GH_TOKEN: \$\{\{ github\.token \}\}/);
  assert.match(step, /SUPABASE_SERVICE_ROLE_KEY: \$\{\{ secrets\.SUPABASE_SERVICE_ROLE_KEY \}\}/);
});
