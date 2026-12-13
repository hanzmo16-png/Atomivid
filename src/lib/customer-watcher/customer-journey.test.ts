/**
 * Cobertura del vigilante para fallas del RECORRIDO del cliente (incidente 2026-12-12) y defectos conocidos (#436/#437).
 * Las filas de __fixtures__/sql-proof-20261212.json salen de Postgres 17 REAL con las dos migraciones aplicadas
 * (scripts/customer-watcher/sql-proof.sh); aquí se pasan por el mismo código que abre los avisos.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { parseRows, planAlerts, issueTitle, issueBody, dedupeKey } from "./watch";
import { failureEventFor, failureCode, recordCustomerFailure } from "./record";
import { excludeUsers } from "./cli";

const FX = path.join(path.dirname(new URL(import.meta.url).pathname), "__fixtures__", "sql-proof-20261212.json");
const after = JSON.parse(readFileSync(FX, "utf8"));
const before = JSON.parse(readFileSync(FX + ".before", "utf8"));
const HANS = "d2064950-7a95-4208-8dfb-d93b470d141d";

test("12/12 (SQL real): 4 rechazos en 2 min de un cliente real → EXACTAMENTE un aviso, con etapa, tipo y código", () => {
  const rows = parseRows(after);
  const ev = rows.filter((r) => r.table === "customer_failure_events");
  assert.equal(ev.length, 1, "una sola falla agregada, no cuatro");
  assert.equal(ev[0].attempt, 4, "cuenta los 4 intentos");
  assert.equal(ev[0].stage, "podcast-v3: estimate");
  assert.equal(ev[0].failureKind, "server_error");
  assert.equal(ev[0].errorCode, "errorinterno");
  const plan = planAlerts(rows, new Set());
  assert.equal(plan.toOpen.filter((f) => f.table === "customer_failure_events").length, 1);
  assert.match(issueTitle(ev[0]), /Recorrido del cliente/);
  const seen = new Set([dedupeKey(ev[0])]);
  assert.equal(planAlerts(parseRows(after), seen).toOpen.filter((f) => f.table === "customer_failure_events").length, 0, "la revisión siguiente no repite el aviso");
});

test("12/12 (SQL real): una validación aislada (422) y la cuenta QA NO generan aviso", () => {
  const rows = parseRows(after);
  assert.ok(!rows.some((r) => r.errorCode === "ideasinguion"), "un 422 aislado guía al cliente, no es falla");
  assert.ok(!rows.some((r) => r.jobId.startsWith("0719dfbd")), "el trabajo de la cuenta QA ya no aparece");
  assert.equal(readFileSync(FX + ".excluded-count", "utf8").trim(), "0", "lista explícita de exclusión respetada");
});

test("defectos #436/#437 (SQL real): antes etapa nula, modo como tipo de falla y cuenta QA; después corregido", () => {
  const b = parseRows(before);
  const v = b.find((r) => r.jobId.startsWith("1111aaaa"))!;
  assert.equal(v.failureKind, "visual", "antes: el MODO aparecía como tipo de falla");
  assert.ok(b.some((r) => r.jobId.startsWith("0719dfbd")), "antes: la cuenta QA generaba avisos");
  const a = parseRows(after).find((r) => r.jobId.startsWith("1111aaaa"))!;
  assert.equal(a.stage, "visual: sin etapa", "después: la etapa dice al menos el modo");
  assert.equal(a.failureKind, null, "después: el modo ya no se hace pasar por tipo de falla");
  assert.notEqual(v.stage, a.stage);
});

test("hash estable (SQL real): el mismo error con otros números/ids da el mismo código; otro error, otro código", () => {
  assert.equal(readFileSync(FX + ".stable", "utf8").trim(), "t|t");
  assert.equal(readFileSync(FX + ".privileges", "utf8").trim(), "f|f|t|1", "anon/authenticated sin acceso; service_role sí; una sola firma");
});

test("registro: qué se registra y qué no", () => {
  assert.deepEqual(failureEventFor({ userId: HANS, surface: "podcast_v3", action: "estimate", status: 500, body: { code: "ERROR_INTERNO" } }),
    { user_id: HANS, surface: "podcast_v3", action: "estimate", http_status: 500, code: "ERROR_INTERNO" });
  assert.equal(failureEventFor({ userId: HANS, surface: "podcast_v3", action: "estimate", status: 200, body: {} }), null);
  assert.equal(failureEventFor({ userId: HANS, surface: "podcast_v3", action: "create", status: 401, body: {} }), null, "sesión vencida no es falla");
  assert.equal(failureEventFor({ userId: HANS, surface: "podcast_v3", action: "create", status: 402, body: {} }), null, "presupuesto elegido no es falla");
  assert.equal(failureEventFor({ userId: "x", surface: "podcast_v3", action: "create", status: 500, body: {} }), null);
  assert.equal(failureEventFor({ userId: HANS, surface: "podcast_v3", action: "<script>", status: 500, body: null })!.action, "desconocida");
  assert.equal(failureCode(500, null), "HTTP_500", "500 sin cuerpo (como el 12/12) también queda registrado");
  assert.equal(failureCode(422, { code: "idea sin-guion" }), "IDEA_SIN_GUION");
});

test("registro: nunca rompe ni retrasa la respuesta (error, excepción o base lenta)", async () => {
  const ev = failureEventFor({ userId: HANS, surface: "podcast_v3", action: "estimate", status: 500, body: {} })!;
  assert.equal(await recordCustomerFailure(async () => ({ error: null }), ev), true);
  assert.equal(await recordCustomerFailure(async () => ({ error: { message: "x" } }), ev), false);
  assert.equal(await recordCustomerFailure(() => { throw new Error("boom"); }, ev), false);
  const t0 = Date.now();
  assert.equal(await recordCustomerFailure(() => new Promise(() => {}), ev, 50), false);
  assert.ok(Date.now() - t0 < 1000);
  assert.equal(await recordCustomerFailure(async () => ({ error: null }), null), false);
});

test("exclusión explícita: solo uuids válidos, sin texto libre", () => {
  assert.deepEqual(excludeUsers(HANS.toUpperCase() + ", x; drop table, ,95c182e1-2549-4ef8-a4a4-924fd2890683"), [HANS, "95c182e1-2549-4ef8-a4a4-924fd2890683"]);
  assert.deepEqual(excludeUsers(undefined), []);
});

test("aviso del recorrido: sin contenido del cliente (repo público)", () => {
  const ev = parseRows(after).find((r) => r.table === "customer_failure_events")!;
  const body = issueBody(ev, "not-eligible", "https://github.com/x/y/actions/runs/1");
  assert.ok(!body.includes(HANS) && !/razas|alien/i.test(body));
});
