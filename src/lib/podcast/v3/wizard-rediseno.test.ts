/** Rediseño 2026-12-12 del asistente audiovisual (4 pasos): reparto avatar/imágenes, voz por defecto, idea sin guion y costo de la IA. Sin red. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { STEP, SCREENS, autoAvatarMinutes, defaultDraft, durationSplit, loadDraft, screenErrors, stepErrors, withAutoSplit, withDefaultVoices, withHost } from "./wizard";
import { aiScriptCost, ASSUMED_INPUT_TOKENS_PER_CALL } from "./script-cost";
import { PLAN_MAX_TOKENS, segmentChars, segmentMaxTokens } from "./long-script";

const ctx = { unavailableVoices: [] as string[] };
const dlg = () => ({ ...defaultDraft(), modality: "dialogo" as const, mode: "dialogo" as const, count: 2 as const, title: "Las 5 razas", topic: "Describe 5 razas alienígenas", minutes: 30 });

test("reparto automático: 30 min = 5 con avatar + 25 de imágenes; narración sin avatar", () => {
  assert.equal(autoAvatarMinutes(30, "dialogo"), 5);
  assert.deepEqual(durationSplit({ ...withAutoSplit(dlg()) }), { total: 30, avatar: 5, visual: 25 });
  assert.equal(autoAvatarMinutes(60, "avatar"), 10, "nunca más que el máximo facturable");
  assert.equal(autoAvatarMinutes(2, "dialogo"), 1);
  assert.equal(autoAvatarMinutes(30, "narracion"), 0);
  assert.deepEqual(durationSplit({ minutes: 30, avatarMinutes: 7, mode: "narracion" }), { total: 30, avatar: 0, visual: 30 });
});

test("reparto: nunca pisa un ajuste manual ni un borrador anterior al rediseño", () => {
  assert.equal(withAutoSplit({ ...dlg(), avatarMinutesAuto: false, avatarMinutes: 8 }).avatarMinutes, 8);
  const legacy = JSON.parse(JSON.stringify({ ...dlg(), avatarMinutes: 3 })); delete legacy.avatarMinutes; delete legacy.avatarMinutesAuto; legacy.avatarMinutes = 3;
  const old = loadDraft(JSON.stringify(legacy));
  assert.equal(old.avatarMinutesAuto, false, "un borrador anterior al rediseño no trae la marca: se trata como ajuste a mano");
  assert.equal(withAutoSplit(old).avatarMinutes, 3, "sus minutos de avatar no cambian solos");
  assert.equal(loadDraft(JSON.stringify(dlg())).avatarMinutesAuto, true, "uno nuevo sigue en automático");
});

test("voz por defecto: asignada por género, distinta entre los dos, nunca reemplaza una elegida ni la del catálogo", () => {
  const voices = [{ voiceId: "m1", available: true, gender: "male" }, { voiceId: "f1", available: true, gender: "female" }, { voiceId: "c1", available: true, kind: "clonada" as const, gender: "male" }, { voiceId: "x", available: false, gender: "female" }];
  const d = dlg(); d.participants = [{ ...d.participants[0], gender: "femenino" }, { ...d.participants[1], gender: "masculino" }];
  const out = withDefaultVoices(d, voices);
  assert.deepEqual(out.participants.map((p) => p.voice_id), ["f1", "m1"]);
  const kept = withDefaultVoices({ ...d, participants: [{ ...d.participants[0], voice_id: "m1" }, d.participants[1]] }, voices);
  assert.equal(kept.participants[0].voice_id, "m1"); assert.notEqual(kept.participants[1].voice_id, "m1", "voces distintas");
  const host = withDefaultVoices({ ...d, participants: [withHost(d.participants[0], "valeria"), d.participants[1]] }, voices);
  assert.equal(host.participants[0].voice_id, "7YaUDeaStRuoYg3FKsmU", "la voz del presentador del catálogo no se toca");
  assert.ok(!out.participants.some((p) => p.voice_id === "c1" || p.voice_id === "x"), "ni clones privados ni voces no disponibles");
  assert.equal(withDefaultVoices(d, []), d);
});

test("paso 1 Contenido: basta la idea (sin cuadro de etiquetas); la conversación se exige en el paso 4", () => {
  assert.equal(SCREENS[0], "Contenido");
  const d = dlg();
  assert.deepEqual(stepErrors(d, STEP.tema, ctx), [], "título + idea bastan para seguir");
  assert.ok(stepErrors({ ...d, topic: "" }, STEP.tema, ctx).some((m) => /Escribe tu idea/.test(m)));
  assert.ok(screenErrors(d, 3, ctx).some((m) => /Escribir la conversación con IA/.test(m)), "no se estima ni genera sin conversación");
  assert.ok(!screenErrors(d, 3, ctx).some((m) => /Nombre: texto|etiqueta/i.test(m)), "nunca se pide teclear etiquetas");
});

test("costo de la IA del guion: calculado con las tarifas del código, con supuestos declarados y tope diario", () => {
  const c = aiScriptCost(30, { inputUsdPer1M: 2, outputUsdPer1M: 10, dailyCapUsd: 3 })!;
  assert.equal(c.blocks, 3); assert.equal(c.calls, 4);
  assert.equal(c.outputTokensMax, PLAN_MAX_TOKENS + 3 * segmentMaxTokens(segmentChars(30)));
  assert.equal(c.inputTokensAssumed, 4 * ASSUMED_INPUT_TOKENS_PER_CALL);
  const expected = Math.ceil(((c.outputTokensMax * 10 + c.inputTokensAssumed * 2) / 1e6) * 100) / 100;
  assert.equal(c.usdUpTo, expected);
  assert.ok(c.usdWorstCase >= c.usdUpTo);
  assert.equal(c.callsWorstCase, 30, "3 plan attempts + 3 blocks × 3 attempts × (base + 2 extensions)");
  assert.ok(c.outputTokensWorstCase > c.outputTokensMax * 3);
  assert.equal(aiScriptCost(30, { inputUsdPer1M: Infinity, outputUsdPer1M: 10, dailyCapUsd: 3 }), null);
  const high = aiScriptCost(60, { inputUsdPer1M: 50, outputUsdPer1M: 100, dailyCapUsd: 0.5 })!;
  assert.ok(high.usdWorstCase > high.dailyCapUsd, "daily cap must not hide actual theoretical cost");
  assert.equal(aiScriptCost(30, { inputUsdPer1M: 0, outputUsdPer1M: 10, dailyCapUsd: 3 }), null, "sin tarifa no se inventa una cifra");
  assert.equal(aiScriptCost(5, { inputUsdPer1M: 2, outputUsdPer1M: 10, dailyCapUsd: 3 })!.blocks, 1);
});
