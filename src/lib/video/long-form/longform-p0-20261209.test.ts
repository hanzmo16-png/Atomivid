/**
 * P0 2026-12-09 — fallos recurrentes del guion de 30 min (jobs 26919d06 y c2e24d3c, producción).
 * Formas reales de las respuestas guardadas (sin su texto): Cero llamadas a proveedores; `send` es un doble local.
 *  - llamada 2 de 26919d06: stop max_tokens con SOLO razonamiento (0 texto, 16 000 tokens);
 *  - llamadas 3 y 4: JSON inválido por comillas dobles sin escapar dentro de la narración;
 *  - llamada 5: plan válido rechazado porque `tension` usaba `escalation`/`twist` (vocabulario de beats);
 *  - c2e24d3c: un beat con `type: "reflection"` (vocabulario de tension) y el documento final ilegible por comillas.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { PlanFragmentSchema, BeatFragmentSchema } from "./documentary-script";
import { DocumentaryResponseError, readDocumentaryJson, validateDocumentaryValue } from "./json-response";
import { collectFragments, thinkingExhausted, writeFragmentDraft } from "./narrative-fragments";
import { acceptContract, extractJsonDocument, repairJsonSyntax } from "./response-normalizer";
import { EditorialReviewSchema, StoryPlanSchema } from "./editorial";
import { creativeFixture } from "./editorial.test-fixtures";

const N = 20;
const narrations = Array.from({ length: N }, (_, i) => `Beat ${i} opens with a distinct situation number ${i * 7919} and its own words.`);
const TENSIONS = ["rise", "escalation", "twist", "reflection", "release"];
function planFragment(tension = (i: number) => TENSIONS[i % TENSIONS.length]) {
  return {
    fragment: "plan", creativeDirection: creativeFixture(narrations), title: "Un documental de 30 minutos", workingTitleOptions: ["Un documental"], hook: narrations[0],
    storyPlan: { centralQuestion: "¿Qué sabemos?", openingPromise: "Seguir la evidencia.", firstAnswer: narrations[0], endingAnswer: narrations[N - 1],
      sections: Array.from({ length: N }, (_, i) => ({ beatIndex: i, newInformation: narrations[i], consequence: "Cambia la evaluación.", tension: tension(i) })) },
  };
}
const beat = (i: number, type = i === 0 ? "hook" : i === 7 ? "reflection" : "discovery") =>
  ({ fragment: "beat", index: i, type, purpose: `Propósito ${i}`, narration: narrations[i], claims: [] });
/** JSON lines where every narration carries a quotation with BARE double quotes, like calls 3/4 and n17/n21. */
const withBareQuotes = (objects: unknown[]) => objects.map(o => JSON.stringify(o)).join("\n")
  .replace(/opens with a distinct/g, 'opens with "a distinct" and "the') // odd count per string too
  .replace(/and its own words\./g, 'and its own words."');
const msg = (text: string, stop_reason = "end_turn") => ({ stop_reason, content: [{ type: "text", text }] });
const thinkingOnly = { stop_reason: "max_tokens", content: [{ type: "thinking", thinking: "…" }] };

test("26919d06 llamada 5: un plan con tension escalation/twist se acepta y queda en el vocabulario del contrato", () => {
  assert.equal(PlanFragmentSchema.safeParse(planFragment()).success, false, "el esquema por sí solo lo rechaza (como en producción)");
  const parsed = acceptContract(PlanFragmentSchema, planFragment());
  assert.equal(parsed.success, true);
  if (parsed.success) {
    const tensions = parsed.data.storyPlan.sections.map(s => s.tension);
    assert.deepEqual([...new Set(tensions)].sort(), ["reflection", "release", "rise"]);
    assert.equal(tensions[1], "rise"); assert.equal(tensions[2], "rise");
    // Ninguna narración, hecho ni texto cambia: solo la etiqueta.
    assert.deepEqual(parsed.data.storyPlan.sections.map(s => s.newInformation), narrations);
  }
});

test("c2e24d3c: un beat con type reflection se acepta como insight; un valor desconocido sigue rechazado", () => {
  const ok = acceptContract(BeatFragmentSchema, beat(7));
  assert.equal(ok.success && ok.data.type, "insight");
  for (const unknown of ["banana", "", "drama", "summary"]) assert.equal(acceptContract(BeatFragmentSchema, beat(3, unknown)).success, false, unknown);
  const badTension = acceptContract(StoryPlanSchema, planFragment(() => "banana").storyPlan);
  assert.equal(badTension.success, false, "la tabla de alias es cerrada");
});

test("los veredictos del revisor no se reinterpretan: el alias solo cubre tension y type", () => {
  assert.deepEqual(EditorialReviewSchema.shape.sections.element.shape.function.options, ["setup", "new_information", "consequence", "reversal", "resolution", "restatement"]);
  const r = acceptContract(EditorialReviewSchema.shape.sections.element, { beatIndex: 0, quote: "q", contribution: "c", function: "climax" });
  assert.equal(r.success, false);
});

test("comillas dobles sin escapar dentro de un texto: se reparan sin perder un solo carácter", () => {
  const original = { narration: 'He called it "the cave" and said "nothing, really". Then "left', title: "A 5\" tape" };
  const broken = JSON.stringify(original).replace(/\\"/g, '"');
  assert.throws(() => JSON.parse(broken));
  const r = repairJsonSyntax(broken);
  assert.ok(r.rules.some(x => x.startsWith("unescaped_inner_quote*")), JSON.stringify(r.rules));
  assert.deepEqual(JSON.parse(r.text), original);
  assert.deepEqual(extractJsonDocument(broken), original);
});

test("documento final de c2e24d3c (n17/n21): readDocumentaryJson ya no lo declara ilegible", () => {
  const doc = { title: "T", hook: 'El "monstruo" del lago', beats: [{ narration: 'Dijo "aaaa" aa a y se fue.' }] };
  const text = JSON.stringify(doc).replace(/\\"/g, '"');
  assert.deepEqual(readDocumentaryJson(msg(text)), doc);
});

test("lo estructural sigue fallando: comas o dos puntos ausentes, claves rotas, duplicados, prosa y truncados", () => {
  for (const bad of [
    '{"a":"x" "b":"y"}',             // coma ausente: nunca se fusionan dos campos
    '{"a" "x"}',                     // dos puntos ausentes
    '{"delivered" true}',            // clave sin dos puntos
    '{"a":"x" , "b" : "y" "c":1}',
    'Aquí va: {"a":"he said "hi" ok"}',
    '{"a":"he said "hi" ok"',        // truncado
    '{"a":"he said "hi" ok","a":"2"}', // clave duplicada tras reparar
  ]) assert.throws(() => extractJsonDocument(bad), bad);
  assert.throws(() => readDocumentaryJson(msg('{"a":"x" "b":"y"}')), DocumentaryResponseError);
  assert.deepEqual(repairJsonSyntax('{"ok":"a \\"b\\" c"}').rules, [], "un documento válido no se toca");
});

test("fragmentos con comillas sin escapar y tension cruzada: se recuperan todos en la MISMA respuesta", () => {
  const text = withBareQuotes([planFragment(), ...Array.from({ length: N }, (_, i) => beat(i))]);
  const set = collectFragments({ beats: new Map(), rejected: 0 }, msg(text), PlanFragmentSchema, BeatFragmentSchema);
  assert.ok(set.plan, JSON.stringify(set.issues));
  assert.equal(set.beats.size, N, JSON.stringify(set.issues));
  assert.equal(set.rejected, 0);
  assert.match(set.beats.get(3)!.narration, /opens with "a distinct" and "the situation/);
  assert.equal(set.beats.get(7)!.type, "insight");
});

test("26919d06 de punta a punta: razonamiento que agota el límite, luego fragmentos con comillas y tension cruzada → guion completo", async () => {
  const sent: { prompt: string; thinking?: false }[] = [];
  const replies = [thinkingOnly, msg(withBareQuotes([planFragment(), ...Array.from({ length: N }, (_, i) => beat(i))]))];
  const draft = await writeFragmentDraft({ prompt: "BASE", planSchema: PlanFragmentSchema, beatSchema: BeatFragmentSchema,
    send: async (prompt, opts) => { sent.push({ prompt, ...(opts ?? {}) }); return replies.shift()!; } });
  assert.equal(draft.calls, 2);
  assert.equal(draft.beats.length, N);
  assert.equal(sent[0].thinking, undefined, "la primera llamada conserva sus parámetros (las respuestas pagadas se reutilizan)");
  assert.equal(sent[1].thinking, false, "tras agotar el límite solo razonando, la continuación deja todo el presupuesto al texto");
  assert.equal(thinkingExhausted(thinkingOnly), true);
  assert.equal(thinkingExhausted(msg("{}", "max_tokens")), false);
  assert.equal(thinkingExhausted(msg("", "end_turn")), false);
});

test("un plan ensamblado con alias sigue pasando la validación del documento completo", () => {
  const parsed = acceptContract(PlanFragmentSchema, planFragment());
  assert.ok(parsed.success);
  assert.doesNotThrow(() => validateDocumentaryValue(StoryPlanSchema, parsed.success ? parsed.data.storyPlan : null));
});

test("c2e24d3c n17 / 26919d06 n3: una comilla interna seguida de coma se resuelve por la posición del error, sin perder caracteres", () => {
  const original = { beats: [{ narration: 'Los vecinos lo llamaban "el pozo", aunque nadie sabía por qué.', claims: [{ text: 'Según "La Gaceta", 1932.', supported: true }] }], title: "T" };
  const broken = JSON.stringify(original).replace(/\\"/g, '"');
  assert.throws(() => JSON.parse(broken));
  assert.deepEqual(extractJsonDocument(broken), original);
  assert.deepEqual(readDocumentaryJson(msg(broken)), original);
});

test("la reparación guiada no fusiona campos ni inventa estructura", () => {
  for (const bad of ['{"a":"x" "b":"y"}', '{"a":"x",,"b":"y"}', '{"a":"x", "b"}', '{"a":[1,2}', '{"a":"x"']) assert.throws(() => extractJsonDocument(bad), bad);
});

test("26919d06 n3 y c2e24d3c n17: un objeto abierto con { y cerrado con ] se corrige sin tocar el texto", () => {
  // Formas reales (enmascaradas): `"cloneTest":{"a":"…","b":"… a, b — c"],"angles":[…` y `…,"x":{…,"y":1}],"visuals":[…`.
  const n3 = '{"cloneTest":{"substitutedTopic":"Otro (s. XIX) tema","whyThisStoryBreaks":"Porque — a/b/c \'x\' y, z"],"angles":["uno"]}';
  assert.deepEqual(extractJsonDocument(n3), { cloneTest: { substitutedTopic: "Otro (s. XIX) tema", whyThisStoryBreaks: "Porque — a/b/c 'x' y, z" }, angles: ["uno"] });
  const n17 = '{"beat":{"visuals":[{"a":"x"}],"meta":{"n":1,"t":"y"},"more":{"n":2,"ok":true}],"next":[{"type":"place"}]}';
  assert.deepEqual(extractJsonDocument(n17), { beat: { visuals: [{ a: "x" }], meta: { n: 1, t: "y" }, more: { n: 2, ok: true } }, next: [{ type: "place" }] });
  assert.deepEqual(repairJsonSyntax(n3).rules, ["mismatched_close*1"]);
  // Lo que sigue desequilibrado sigue fallando.
  for (const bad of ['{"a":[1,2}', '{"a":{"b":1]', '[{"a":1}}}', '{"a":1]]']) assert.throws(() => extractJsonDocument(bad), bad);
});

test("c2e24d3c n17 real (revisión editorial con un ] huérfano en la raíz): se lee; si el esquema falla, el mensaje lo dice con el campo", async () => {
  const { readEditorialJson } = await import("./editorial-json");
  const { EditorialReviewSchema: S } = await import("./editorial");
  const { passingReview, editorialFixture } = await import("./editorial.test-fixtures");
  const value = passingReview(editorialFixture());
  const text = JSON.stringify(value);
  const orphan = text.replace(/\],"firstAnswer"/, ']],"firstAnswer"');
  assert.deepEqual(readEditorialJson(msg(orphan), S), value);
  const bad = JSON.stringify({ ...value, firstAnswer: { ...value.firstAnswer, delivered: "true" } }).replace(/\],"firstAnswer"/, ']],"firstAnswer"');
  assert.throws(() => readEditorialJson(msg(bad), S), (e: unknown) => e instanceof DocumentaryResponseError
    && /no cumple el formato requerido/.test(e.message) && e.issues.some(x => x.includes("firstAnswer.delivered")));
  assert.equal(repairJsonSyntax('{"a":1]').rules.includes("mismatched_close*1"), true, "la capa genérica solo convierte");
});

test("revisión independiente: una clave duplicada en un fragmento reparado nunca gana en silencio", () => {
  const dupNarration = '{"fragment":"beat","index":0,"type":"hook","purpose":"p","narration":"Texto real","claims":[],narration:"OTRO"}';
  const set = collectFragments({ beats: new Map(), rejected: 0 }, msg(dupNarration), PlanFragmentSchema, BeatFragmentSchema);
  assert.equal(set.beats.size, 0);
  assert.ok(set.issues?.includes("fragment:duplicate_key"), JSON.stringify(set.issues));
  const swallowedIndex = '{"fragment":"beat","index":0,"type":"hook","purpose":"p","narration":"a "b", "index":1,"claims":[]}';
  const set2 = collectFragments({ beats: new Map(), rejected: 0 }, msg(swallowedIndex), PlanFragmentSchema, BeatFragmentSchema);
  assert.equal(set2.beats.has(1), false, "el índice tragado por una comilla no cambia el número del bloque");
});

test("revisión independiente: nunca se fusionan elementos de un arreglo", () => {
  for (const bad of ['{"a":["x" "b"]}', '{"a":["rejected"x,"approved"]}', '{"sources":["Smith" et al, "Title"]}']) {
    let v: unknown = null;
    try { v = extractJsonDocument(bad); } catch { continue; }
    assert.fail(`${bad} → ${JSON.stringify(v)}`);
  }
  // Las comillas internas dentro de UN elemento siguen reparándose.
  assert.deepEqual(extractJsonDocument('{"a":["El "pozo" seco","otro"]}'), { a: ['El "pozo" seco', "otro"] });
});
