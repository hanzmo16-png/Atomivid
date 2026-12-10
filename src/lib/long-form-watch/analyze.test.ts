// Vigilancia Long Form: sin red ni proveedores. Las formas de las respuestas son las reales del 9-dic (enmascaradas).
import { test } from "node:test";
import assert from "node:assert/strict";
import { analyzeCanary, analyzeJobs, analyzeLedger, classifyStoredResponse, failureSignature, renderSummary, type JobRow } from "./analyze";

const NOW = Date.parse("2026-12-09T18:00:00Z");
const row = (status: string, minutesAgo: number, extra: Partial<JobRow> = {}): JobRow => ({
  status, failure_kind: status === "failed" ? "technical" : null, error_message: null, stage: "En cola",
  updated_at: new Date(NOW - minutesAgo * 60_000).toISOString(), created_at: new Date(NOW - (minutesAgo + 30) * 60_000).toISOString(), ...extra });

test("9-dic: dos guiones de 30 min con la misma familia de fallo en 24 h → ALERTA (antes nadie lo señaló)", () => {
  const rows = [
    row("failed", 600, { error_message: "El guion no avanzó: la continuación no aportó fragmentos nuevos válidos (faltan el plan). Se detuvo sin repetir la misma respuesta guardada. (Código: 3fa2c1d9)", stage: "Escribiendo la historia" }),
    row("failed", 90, { error_message: "El guion no avanzó: la continuación no aportó fragmentos nuevos válidos (faltan los bloques 3, 4). Se detuvo sin repetir la misma respuesta guardada. (Código: 77aa0b12)", stage: "Continuando el guion: bloques 3, 4" }),
    row("completed", 2000),
  ];
  const f = analyzeJobs(rows, NOW);
  assert.equal(f.failed, 2);
  assert.equal(f.signatures.length, 1, "misma firma aunque cambien el código y los números");
  assert.equal(f.signatures[0].count, 2);
  assert.equal(f.alert, true);
  assert.ok(f.reasons.some(r => r.includes("se repitió 2 veces")));
});

test("un fallo aislado no alerta; tres distintos sí; guiones colgados sí", () => {
  assert.equal(analyzeJobs([row("failed", 60, { error_message: "A." }), row("completed", 30), row("completed", 20)], NOW).alert, false);
  assert.equal(analyzeJobs([row("failed", 60, { error_message: "A." }), row("failed", 50, { error_message: "B." }), row("failed", 40, { error_message: "C." }),
    row("completed", 1), row("completed", 2), row("completed", 3), row("completed", 4)], NOW).alert, true);
  const stuck = analyzeJobs([row("running", 45)], NOW);
  assert.equal(stuck.stuckRunning, 1); assert.equal(stuck.alert, true);
  assert.equal(analyzeJobs([row("failed", 60 * 30, { error_message: "A." }), row("failed", 60 * 29, { error_message: "A." })], NOW).alert, false, "fuera de la ventana");
});

test("auditoría Codex A4: la firma y las etapas son códigos de lista cerrada; ningún texto libre se publica", () => {
  const leaky = { failure_kind: "technical", error_message: "Falló el guion de juan.perez@example.com sobre El pozo de Nazca 3fa2c1d9 (Código: abcdef12)" };
  const s = failureSignature(leaky);
  assert.match(s, /^technical\/otro#[0-9a-f]{8}: otro fallo \(texto no publicado\)$/);
  assert.equal(/juan|example|Nazca|pozo|3fa2c1d9|abcdef12/.test(s), false, s);
  const f = analyzeJobs([row("failed", 10, { ...leaky, stage: "Paso secreto de juan.perez@example.com" }), row("failed", 20, { ...leaky, stage: "Revisando el guion" })], NOW);
  const md = renderSummary(f, analyzeCanary([]));
  assert.equal(/juan|example|Nazca|secreto/.test(md), false, md);
  assert.match(md, /etapa: (otra, revisión|revisión, otra)/);
  assert.equal(failureSignature({ failure_kind: "<script>", error_message: "El modelo devolvió un documento que no se pudo leer. (Código: 1)" }), "technical/response:unreadable: respuesta ilegible");
});

const text = (t: string, stop = "end_turn") => ({ stop_reason: stop, content: [{ type: "thinking" }, { type: "text", text: t }] });
test("canario: clasifica las formas reales sin devolver contenido", () => {
  assert.equal(classifyStoredResponse({ stop_reason: "end_turn", content: [{ type: "server_tool_use" }, { type: "text", text: "# Notas" }] }).kind, "research");
  assert.deepEqual(classifyStoredResponse({ stop_reason: "max_tokens", content: [{ type: "thinking" }] }), { kind: "truncated", labels: ["stop:thinking_only"] });
  assert.equal(classifyStoredResponse(text('{"a":"El \"pozo\" seco"}')).kind, "readable");
  assert.equal(classifyStoredResponse(text('{"sections":[1],"x":2]}')).kind, "readable", "cierre cruzado reparado");
  assert.equal(classifyStoredResponse(text("Aquí tienes el guion: lo siento")).kind, "unreadable");
  const frag = classifyStoredResponse(text('{"fragment":"beat","index":0,"type":"banana","purpose":"p","narration":"n","claims":[]}'));
  assert.equal(frag.kind, "rejected", "leída pero rechazada por el esquema (n4 del 9-dic)");
  assert.equal(classifyStoredResponse(text('{"fragment":"beat","index":0,"narration":"a" "b"}')).kind, "unreadable");
  assert.ok(frag.labels.some(l => l.startsWith("beat:invalid_value@type")), JSON.stringify(frag.labels));
  assert.equal(JSON.stringify(frag).includes("banana"), false, "nunca el valor");
});

test("canario: alerta ante una respuesta pagada ilegible o rechazos de esquema repetidos; silencio si todo se lee", () => {
  const ok = analyzeCanary([{ kind: "readable", labels: [] }, { kind: "fragments", labels: [] }, { kind: "research", labels: [] }, { kind: "truncated", labels: [] }]);
  assert.equal(ok.alert, false);
  assert.equal(analyzeCanary([{ kind: "unreadable", labels: ["document:unreadable"] }]).alert, true);
  assert.equal(analyzeCanary([{ kind: "fragments", labels: ["plan:invalid_value@storyPlan.sections.4.tension"] }, { kind: "fragments", labels: ["beat:invalid_value@type"] }]).alert, true);
  assert.equal(analyzeCanary([{ kind: "truncated", labels: ["stop:thinking_only"] }, { kind: "truncated", labels: ["stop:thinking_only"] }]).alert, true);
  const md = renderSummary(analyzeJobs([], NOW), ok);
  assert.match(md, /sin alertas · USD 0/);
});

test("cobros: detecta la misma petición pagada dos veces y cobros colgados; los reenvíos numerados cuentan como la misma", () => {
  const at = (m: number) => new Date(NOW - m * 60_000).toISOString();
  const ok = analyzeLedger([
    { project_id: "documentary:a", shot_id: "script:documentary:h1", status: "COMMITTED", created_at: at(100) },
    { project_id: "documentary:a", shot_id: "script:documentary:h2", status: "COMMITTED", created_at: at(90) },
    { project_id: "documentary:b", shot_id: "script:documentary:h1", status: "COMMITTED", created_at: at(80) },
    { project_id: "documentary:a", shot_id: "script:documentary:h3", status: "SUBMITTED", created_at: at(5) },
  ], NOW);
  assert.equal(ok.alert, false, "mismo hash en otro proyecto no es duplicado; un envío reciente no está colgado");
  const bad = analyzeLedger([
    { project_id: "documentary:a", shot_id: "script:documentary:h1", status: "COMMITTED", created_at: at(100) },
    { project_id: "documentary:a", shot_id: "script:documentary:h1:resubmit-1", status: "COMMITTED", created_at: at(50) },
    { project_id: "documentary:a", shot_id: "script:documentary:h9", status: "RECONCILIATION_REQUIRED", created_at: at(45) },
  ], NOW);
  assert.equal(bad.duplicatePaid, 1); assert.equal(bad.openStale, 1); assert.equal(bad.alert, true);
  assert.match(renderSummary(analyzeJobs([], NOW), analyzeCanary([]), bad), /posible cargo duplicado[\s\S]*sin cerrar/);
});

test("auditoría Codex A6: re-leer una respuesta con clave duplicada no escribe el nombre de la clave en ningún log", async () => {
  const lines: string[] = [];
  const { warn, error, log } = console;
  console.warn = console.error = console.log = (...a: unknown[]) => { lines.push(a.map(String).join(" ")); };
  try {
    classifyStoredResponse(text('{"juan.perez@example.com":1,"juan.perez@example.com":2,}'));
    classifyStoredResponse(text('{"fragment":"beat","index":0,"type":"hook","purpose":"p","narration":"n","claims":[],"secreto@x.com":"",}'));
  } finally { Object.assign(console, { warn, error, log }); }
  assert.equal(/juan|example|secreto/.test(lines.join("\n")), false, lines.join("\n"));
  const src = (await import("node:fs")).readFileSync("scripts/long-form-watch.ts", "utf8");
  assert.match(src, /console\.warn = console\.error = console\.log = \(\) => \{\}/, "el canario silencia el parser mientras re-lee");
});
