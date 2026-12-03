// Las migraciones aprobadas y pendientes deben poder aplicarse con el workflow manual: su escáner de líneas destructivas
// (DESTRUCTIVE_PATTERN de scripts/apply-supabase-migration.ts) se ejecuta aquí, tal cual, sobre cada archivo. El ensayo en
// PostgreSQL usa psql -f y no lo pasa: así se detectó tarde que «before truncate» bloqueaba #405.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const PENDING = ["supabase/migrations/20261130150000_pi_balance_registry.sql"];

function scannerFromApplyScript(): RegExp {
  const src = readFileSync("scripts/apply-supabase-migration.ts", "utf8");
  const m = src.match(/const DESTRUCTIVE_PATTERN = \/(.+)\/([a-z]*);/);
  assert.ok(m, "DESTRUCTIVE_PATTERN no encontrado en el script de aplicación");
  return new RegExp(m![1], m![2]);
}

test("el escáner real del workflow de aplicación no rechaza ninguna migración pendiente aprobada", () => {
  const re = scannerFromApplyScript();
  for (const f of PENDING) {
    const hits = readFileSync(f, "utf8").split("\n").map((l, i) => ({ l: l.replace(/--.*$/, ""), i: i + 1 })).filter(({ l }) => re.test(l));
    assert.deepEqual(hits.map((h) => `${f}:${h.i}`), [], "el workflow se detendría antes de BEGIN");
  }
});

test("el escáner sigue detectando lo que debe (no se aprueba en vacío)", () => {
  const re = scannerFromApplyScript();
  for (const bad of ["truncate public.x;", "drop table public.x;", "delete from public.x;", "update public.x set a=1;"]) assert.ok(re.test(bad), bad);
});

test("el registro de saldos sigue cerrado a TRUNCATE y a la API sin disparador de sentencia", () => {
  const sql = readFileSync(PENDING[0], "utf8").replace(/--.*$/gm, "");
  assert.match(sql, /revoke all on public\.pi_balance_registry from anon, authenticated, service_role;/);
  assert.match(sql, /grant select, insert on public\.pi_balance_registry to service_role;/);
  assert.match(sql, /revoke all on function public\.pi_balance_registry_append_only\(\) from public, anon, authenticated;/);
});
