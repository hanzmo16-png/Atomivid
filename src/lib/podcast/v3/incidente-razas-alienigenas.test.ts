/**
 * REPRODUCCIÓN EXACTA del incidente de Producción 2026-12-12 12:08–12:09 (Cancún), deployment dpl_6G1pMRDRfkSG183RHdoTvJoeijBW
 * (commit 7c0409b): «Razas alienígenas: los secretos de la 3ª, 4ª y 5ª dimensión», conversación con dos avatares,
 * presupuesto USD 30. Cuatro POST /api/podcast/v3 → «Error: El guion de conversación necesita etiquetas de hablante»
 * (stack: turnsFor ← preflight ← studioAction), es decir, una excepción NO capturada → 500 sin cuerpo JSON.
 *
 * Solo usa lo que ya existía en 7c0409b (studioAction, stepErrors), para poder correrla ANTES y DESPUÉS del arreglo.
 * Proveedores: ninguno (la estimación usa tarifas, no llama a nadie). Esto NO certifica la producción real.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { studioAction, type ApiDeps } from "./api";
import type { AccountVoice } from "@/lib/podcast/voices";
import { stepErrors, STEP, defaultDraft } from "./wizard";

const V = (voiceId: string, name: string): AccountVoice => ({ voiceId, name, category: "premade", language: "es", accent: null, gender: null, previewUrl: null } as AccountVoice);
const VOICES = [V("voiceHostAAAA1", "Valeria"), V("voiceGuestBBB2", "Hans")];
let inserts = 0;
const deps = (over: Partial<ApiDeps> = {}): ApiDeps => ({ userId: "u1", viewer: { id: "u1", email: "h@example.com", email_confirmed_at: "x" }, voices: async () => VOICES, enabled: true, llm: null, env: {},
  insert: async () => { inserts++; return { id: "11111111-1111-4111-8111-111111111111" }; }, load: async () => null, authorize: async () => true, dispatch: async () => true, ...over });
const TITLE = "Razas alienígenas: los secretos de la 3ª, 4ª y 5ª dimensión";
const spec = (script: string) => ({ mode: "dialogo", title: TITLE, topic: TITLE, script, target_minutes: 30,
  participants: [{ id: "A", name: "Valeria", voice_id: "voiceHostAAAA1", avatar: { kind: "existente", avatar_id: "a1" } }, { id: "B", name: "Hans", voice_id: "voiceGuestBBB2", avatar: { kind: "existente", avatar_id: "a2" } }],
  visual: {}, music: {}, budget_usd: 30 });
// Lo que una persona escribe cuando el producto le pide «una idea» (sin «Nombre: …» por cada turno).
const IDEAS = [
  TITLE,
  "Quiero un podcast sobre las razas alienígenas y los secretos de la tercera, cuarta y quinta dimensión, con casos documentados.",
  TITLE + "\nTema: razas alienígenas y dimensiones superiores, casos documentados y teorías.",
];

for (const [i, idea] of IDEAS.entries()) {
  for (const action of ["estimate", "create"] as const) {
    test(`incidente 2026-12-12 [${i}] ${action}: una idea sin etiquetas NO lanza (antes: 500 sin cuerpo); responde 422 con código, mensaje accionable y sin crear nada`, async () => {
      inserts = 0;
      let out: Awaited<ReturnType<typeof studioAction>> | null = null; let thrown: unknown = null;
      try { out = await studioAction(deps(), { action, spec: spec(idea) }); } catch (e) { thrown = e; }
      assert.equal(thrown, null, `studioAction lanzó: ${String((thrown as Error)?.message ?? thrown)}`);
      assert.equal(out!.status, 422);
      assert.equal(out!.body.code, "IDEA_SIN_GUION");
      assert.match(String(out!.body.error), /Escribir la conversación con IA/);
      assert.doesNotMatch(String(out!.body.error), /No se pudo completar la acción/);
      assert.equal(out!.body.estimate, null, "sin estimación inventada");
      assert.ok(out!.body.estimateUnavailable, "la pantalla dice POR QUÉ no hay costo");
      assert.equal(inserts, 0, "no se creó ningún borrador");
    });
  }
}

test("incidente 2026-12-12: el asistente NO deja estimar ni generar con una idea en «Guion» y NO pide teclear etiquetas", () => {
  const d = { ...defaultDraft(), mode: "dialogo" as const, modality: "dialogo" as const, count: 2 as const, title: TITLE, topic: TITLE, script: IDEAS[1], minutes: 30 };
  d.participants = [{ ...d.participants[0], name: "Valeria" }, { ...d.participants[1], name: "Hans" }];
  const e = stepErrors(d, STEP.vista, { unavailableVoices: [] }); // rediseño: la conversación se valida en «Revisar y generar», antes de estimar
  assert.ok(e.length > 0, "antes el asistente dejaba pasar cualquier texto de 20+ caracteres y el servidor fallaba");
  assert.ok(!e.some((m) => /Pega un guion con nombres/.test(m)), "no se pide al cliente escribir etiquetas de hablante");
});
