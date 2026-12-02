import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
// @ts-expect-error -- js-yaml (dependencia transitiva) no trae tipos; solo se usa load() para validar YAML.
import { load as loadYaml } from "js-yaml";

const yml = readFileSync(".github/workflows/supply-observe.yml", "utf8");
const aql = readFileSync(".github/workflows/mystery-shopper.yml", "utf8");

test("el observador acompaña al reloj de AQL: mismo cron que mystery-shopper.yml cuando existe (#399), sin reloj propio", () => {
  assert.match(aql, /^name: Mystery Shopper AI$/m, "el nombre del workflow AQL coincide con el disparador workflow_run");
  assert.match(yml, /workflow_run:\s*\n\s*workflows: \["Mystery Shopper AI"\]\s*\n\s*types: \[requested\]/);
  assert.match(yml, /- cron: "23,53 \* \* \* \*"/);
  assert.match(yml, /\[ "\$AQL_SCHEDULE" = "23,53 \* \* \* \*" \] && RESOLVE_S=480/);
  const aqlCrons = [...aql.matchAll(/^\s*- cron: "([^"]+)"/gm)].map((m) => m[1]);
  for (const cron of aqlCrons) assert.ok(yml.includes(`- cron: "${cron}"`), `el observador acompaña el cron AQL ${cron}`);
  // Sin #399 el ciclo de :23/:53 es el tick de Vercel; con #399, el schedule nativo. El reloj nativo acepta ambos.
  assert.match(yml, /match='\(\.event == "schedule" or \.event == "repository_dispatch"\)'/);
  assert.match(yml, /github\.event\.workflow_run\.event == 'schedule'/, "respaldo workflow_run para ciclos schedule");
});

test("el observador nace con los mismos eventos que el ciclo AQL (workflow_run llegó 4-26 min tarde el 2-dic)", () => {
  assert.match(yml, /repository_dispatch:\s*\n\s*types: \[aql-tick\]/);
  assert.match(yml, /^  deployment_status:$/m);
  assert.match(yml, /github\.event\.action == 'aql-tick'/);
  assert.match(yml, /github\.event\.deployment_status\.state == 'success' &&\s*\n\s*github\.event\.deployment\.environment == 'Production'/);
  assert.match(aql, /github\.event\.deployment\.environment == 'Production'/);
  // Resolución del run AQL hermano: evento filtrado en jq (el ?event= de la API llega con retraso), mismo SHA,
  // ventana desde 2 min antes, el más cercano y nunca uno cuyo quality-loop quedó omitido.
  assert.match(yml, /match="\.event == \\"\$GITHUB_EVENT_NAME\\""/);
  assert.match(yml, /select\(\$match and \.head_sha == \\"\$GITHUB_SHA\\" and \(\.created_at \| fromdateiso8601\) >= \(\$mine - \$LOOKBACK_S\)\)/);
  assert.match(yml, /sort_by\(\(\.created_at \| fromdateiso8601\) - \$mine \| fabs\)/, "el run más cercano, no el más antiguo");
  assert.match(yml, /if \[ "\$ql" != skipped \]/, "descarta runs con quality-loop omitido (pending, Preview, mystery-shopper-run)");
  assert.doesNotMatch(yml, /runs\?event=/);
});

test("el observador nunca corre por pull requests y sigue sin generar ni escribir en ledger", () => {
  assert.match(yml, /github\.event\.workflow_run\.event == 'workflow_dispatch'/);
  assert.doesNotMatch(yml, /pull_request/);
  assert.match(yml, /permissions:\s*\n\s*contents: read/);
  assert.doesNotMatch(yml, /OPENAI_API_KEY|ANTHROPIC_API_KEY|STRIPE/, "solo claves de lectura de saldo");
});

test("ciclos AQL lentos: relee cada 120 s hasta «Recorrido» y la concurrencia es por job (un ciclo nuevo desplaza)", () => {
  assert.match(yml, /startswith\("Recorrido"\)/);
  assert.match(yml, /-ge 120 \]; then read_balances; fi/);
  assert.match(yml, /if timeout 90 node --import tsx scripts\/supply\/monitor\.ts; then/, "una lectura fallida no termina el paso");
  assert.match(yml, /-ge 1320 \]; then echo "OBSERVER_TIME_CAP_REACHED"/);
  assert.match(yml, /timeout-minutes: 30/, "tope del bucle 25 min más instalación");
  assert.match(yml, /\n    concurrency:\n      group: atomivid-supply-observation/, "concurrencia dentro del job, no del workflow");
  assert.doesNotMatch(yml, /^concurrency:/m);
  assert.match(yml, /cancel-in-progress: \$\{\{ github\.event_name == 'repository_dispatch' \|\| github\.event_name == 'deployment_status' \|\| \(github\.event_name == 'schedule' && github\.event\.schedule == '23,53 \* \* \* \*'\) \}\}/);
  assert.match(yml, /actions: read/);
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

test("decisión C: el observador ejecuta la verificación de costos con claves de solo lectura y límites declarados", () => {
  assert.match(yml, /timeout 60 node --import tsx scripts\/supply\/cost-verification\.ts \|\| true/);
  assert.match(yml, /OPENAI_ADMIN_KEY: \$\{\{ secrets\.OPENAI_ADMIN_KEY \}\}/);
  assert.match(yml, /ANTHROPIC_ADMIN_KEY: \$\{\{ secrets\.ANTHROPIC_ADMIN_KEY \}\}/);
  assert.match(yml, /OPENAI_MONTHLY_LIMIT_USD: \$\{\{ vars\.OPENAI_MONTHLY_LIMIT_USD \}\}/);
  assert.doesNotMatch(yml, /OPENAI_API_KEY|ANTHROPIC_API_KEY/, "nunca claves de generación");
});
