/**
 * Pruebas estáticas de la migración que dispara el vigilante desde Supabase (pg_cron + pg_net + Vault).
 * Sin red, sin base de datos, sin secretos. USD 0.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const root = resolve(__dirname, "../../..");
const migration = readFileSync(resolve(root, "supabase/migrations/20261210140000_watcher_github_dispatch_cron.sql"), "utf8");
const workflow = readFileSync(resolve(root, ".github/workflows/customer-failure-watcher.yml"), "utf8");
const code = migration.split("\n").map((l) => l.split("--")[0]).join("\n"); // sin comentarios

test("la migración no contiene ningún token literal de GitHub", () => {
  assert.doesNotMatch(migration, /gh[pousr]_[A-Za-z0-9]{20,}/);
  assert.doesNotMatch(migration, /github_pat_[A-Za-z0-9_]{20,}/);
});

test("el token se lee de Vault y la función no es invocable por la API pública", () => {
  assert.match(code, /vault\.decrypted_secrets/);
  assert.match(code, /github_watcher_dispatch_token/);
  assert.match(code, /security definer/i);
  assert.match(code, /set search_path = ''/);
  assert.match(code, /revoke all on function public\.watcher_github_dispatch\(\) from public, anon, authenticated, service_role/);
});

test("es idempotente y programa cada 10 minutos", () => {
  assert.match(code, /cron\.unschedule\('watcher-github-dispatch'\)/);
  assert.match(code, /cron\.schedule\('watcher-github-dispatch', '5-55\/10 \* \* \* \*'/);
});

test("dispara el workflow correcto en la rama por defecto que exige `scan`", () => {
  assert.match(code, /actions\/workflows\/customer-failure-watcher\.yml\/dispatches/);
  const ref = /v_ref constant text := '([^']+)'/.exec(code)?.[1];
  assert.ok(ref);
  assert.ok(workflow.includes(`github.ref == 'refs/heads/${ref}'`), "la rama de la migración debe ser la que exige el workflow");
});

test("el workflow admite disparo manual y no cancela una corrida en curso", () => {
  assert.match(workflow, /^\s*workflow_dispatch:/m);
  assert.match(workflow, /group: customer-failure-watcher/);
  assert.match(workflow, /cancel-in-progress: false/);
});

test("sin SQL destructivo (el aplicador automático lo frenaría)", () => {
  assert.doesNotMatch(code, /\b(drop\s+table|drop\s+column|truncate|delete\s+from|update\s+public\.|alter\s+column\s+\w+\s+type|rename\s+(table|column))\b/i);
});
