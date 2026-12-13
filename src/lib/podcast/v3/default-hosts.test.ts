/**
 * Presentadores por defecto de la cuenta (2026-12-13): un borrador SIN TOCAR empieza con el avatar guardado «Hans…» (voz
 * Brian si la cuenta la tiene) y Valeria Montclair del catálogo. Es una preferencia por cuenta: sin ese avatar no cambia
 * nada. Nunca pisa lo que la persona eligió ni un borrador con trabajo; uno viejo sin trabajo que dejó a Víctor elegido
 * (episodio de prueba 5b616e40) sí cuenta como sin tocar.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { BRIAN_VOICE_ID, defaultDraft, hostsUntouched, loadDraft, markHostsChosen, withHost, withPreferredHosts, withSavedAvatar, withoutHost, withDefaultVoices, draftToSpec, type WizardDraft } from "./wizard";

const hans = { id: "6a3e434b-677c-495d-ab8f-f1730511a698", name: "Hans — Estudio podcast" };
const valeriaAvatar = { id: "118f0eae-6aa1-45fa-b88a-36515734904e", name: "Valeria Montclair" };
const hosts = [{ id: "valeria" }, { id: "ximena" }, { id: "victor" }];
const brian = { voiceId: BRIAN_VOICE_ID, name: "Brian", available: true, kind: "sintetica" as const, gender: "male" };
const other = { voiceId: "voz-otra", name: "Otra", available: true, kind: "sintetica" as const, gender: "male" };
const ctx = { avatars: [valeriaAvatar, hans], voices: [other, brian], hosts };

test("borrador en blanco + cuenta con avatar Hans: A = Hans con voz Brian, B = Valeria del catálogo", () => {
  const d = withPreferredHosts(defaultDraft(), ctx);
  const [a, b] = d.participants;
  assert.equal(a.name, "Hans");
  assert.deepEqual(a.avatar, { kind: "existente", avatar_id: hans.id });
  assert.equal(a.host ?? null, null);
  assert.equal(a.voice_id, BRIAN_VOICE_ID);
  assert.equal(a.voice_kind, "sintetica");
  assert.equal(a.gender, "masculino");
  assert.equal(b.host, "valeria");
  assert.equal(b.name, "Valeria Montclair");
  assert.deepEqual(b.avatar, { kind: "catalogo", host_id: "valeria" });
  assert.equal(b.voice_id, "7YaUDeaStRuoYg3FKsmU");
  assert.equal(d.hostsChosen, undefined, "aplicar el valor por defecto no cuenta como una elección de la persona");
  assert.equal(draftToSpec({ ...d, mode: "dialogo", count: 2, modality: "dialogo", topic: "x", title: "t", script: "" }).participants.length, 2);
});

test("no hay avatar «Hans» (otra cuenta) o falta Valeria: el MISMO borrador, sin cambios", () => {
  const d0 = defaultDraft();
  assert.equal(withPreferredHosts(d0, { ...ctx, avatars: [valeriaAvatar] }), d0);
  assert.equal(withPreferredHosts(d0, { ...ctx, avatars: [] }), d0);
  assert.equal(withPreferredHosts(d0, { ...ctx, hosts: [{ id: "ximena" }] }), d0);
  // «Hansel» o «Johanna Hans» no son «Hans…»
  assert.equal(withPreferredHosts(d0, { ...ctx, avatars: [{ id: "x", name: "Hansel" }] }), d0);
  assert.equal(withPreferredHosts(d0, { ...ctx, avatars: [{ id: "x", name: "Johanna Hans" }] }), d0);
  assert.notEqual(withPreferredHosts(d0, { ...ctx, avatars: [{ id: "x", name: "hans estudio" }] }), d0, "mayúsculas no importan");
});

test("sin la voz Brian en la cuenta (o no disponible): A queda sin voz y la regla de voz por defecto elige una masculina", () => {
  for (const voices of [[other], [{ ...brian, available: false }], [{ ...brian, kind: "clonada" as const }]]) {
    const d = withPreferredHosts(defaultDraft(), { ...ctx, voices });
    assert.equal(d.participants[0].voice_id, "", JSON.stringify(voices[0]));
    assert.equal(d.participants[0].avatar.kind, "existente");
    const settled = withDefaultVoices(d, voices);
    assert.ok(settled.participants[0].voice_id !== BRIAN_VOICE_ID);
  }
});

test("solo con nada elegido: hostsChosen, trabajo (tema, guion, guion en curso) o episodio ligado lo impiden", () => {
  const base = withPreferredHosts(defaultDraft(), ctx);
  assert.equal(hostsUntouched(defaultDraft()), true);
  for (const patch of [{ hostsChosen: true }, { topic: "Tema" }, { script: "A: hola" }, { scriptJob: { id: 1 } }, { episodeId: "e1" }, { draftId: "d1" }] as Partial<WizardDraft>[]) {
    const d: WizardDraft = { ...defaultDraft(), ...patch, participants: [{ ...defaultDraft().participants[0], name: "Otro" }, defaultDraft().participants[1]] };
    assert.equal(withPreferredHosts(d, ctx), d, JSON.stringify(patch));
  }
  // idempotente: volver a aplicarlo sobre lo ya aplicado da lo mismo (recargar no cambia nada)
  assert.deepEqual(withPreferredHosts(base, ctx).participants, base.participants);
});

test("borrador viejo en localStorage (clave atomivid.podcast.asistente.v2) con Víctor y sin trabajo: no pisa los valores por defecto", () => {
  const stale = { ...defaultDraft(), participants: [withHost(defaultDraft().participants[0], "valeria"), withHost(defaultDraft().participants[1], "victor")] };
  const raw = JSON.stringify(stale);
  const loaded = loadDraft(raw);
  assert.equal(loaded.participants[1].host, "victor", "así llega del almacenamiento");
  const d = withPreferredHosts(loaded, ctx);
  assert.equal(d.participants[0].name, "Hans");
  assert.equal(d.participants[1].host, "valeria");
  assert.ok(!JSON.stringify(d.participants).includes("victor"));
});

test("borrador viejo CON trabajo (tema o guion): se respeta tal cual, incluso con Víctor", () => {
  const stale = { ...defaultDraft(), topic: "Razas alienígenas", participants: [withHost(defaultDraft().participants[0], "valeria"), withHost(defaultDraft().participants[1], "victor")] };
  const loaded = loadDraft(JSON.stringify(stale));
  assert.equal(withPreferredHosts(loaded, ctx), loaded);
});

test("la persona puede cambiar los presentadores: queda hostsChosen y ya no se vuelve a aplicar (ni al recargar)", () => {
  const start = withPreferredHosts(defaultDraft(), ctx);
  // 1) elegir otro del catálogo para B
  const toXimena: WizardDraft = { ...start, participants: [start.participants[0], withHost(start.participants[1], "ximena")] };
  const marked = markHostsChosen(start, toXimena);
  assert.equal(marked.hostsChosen, true);
  assert.equal(marked.participants[1].host, "ximena");
  // se guarda y se recarga: lo elegido se conserva
  const reloaded = withPreferredHosts(loadDraft(JSON.stringify(marked)), ctx);
  assert.equal(reloaded.participants[1].host, "ximena");
  assert.equal(reloaded.participants[0].name, "Hans");
  // 2) «Otro / personalizado» deja el borrador con aspecto de recién empezado: aun así NO se vuelve a pisar
  const blank = defaultDraft().participants;
  const custom = markHostsChosen(marked, { ...marked, participants: [{ ...blank[0] }, withoutHost(marked.participants[1])] });
  const after = withPreferredHosts(loadDraft(JSON.stringify(custom)), ctx);
  assert.equal(after.participants[1].host ?? null, null);
  assert.equal(after.participants[0].avatar.kind, "ninguno");
  // 3) elegir otro avatar guardado para A
  const swapA = markHostsChosen(start, { ...start, participants: [withSavedAvatar(start.participants[0], valeriaAvatar, 0, "Valeria Montclair"), start.participants[1]] });
  assert.equal(swapA.hostsChosen, true);
  // un cambio que no toca a los presentadores no marca nada
  assert.equal(markHostsChosen(start, { ...start, title: "otro título" }).hostsChosen, undefined);
  assert.equal(markHostsChosen(start, start), start);
});

test("el asistente aplica los valores por defecto al cargar y al «Empezar de nuevo», y marca la elección del usuario", () => {
  const src = readFileSync(new URL("../../../app/dashboard/podcast/PodcastWizard.tsx", import.meta.url), "utf8");
  assert.match(src, /withPreferredHosts\(loadDraft\(raw\), \{ avatars, voices, hosts \}\)/, "al cargar el borrador");
  assert.match(src, /setRawState\(withPreferredHosts\(defaultDraft\(\), \{ avatars, voices, hosts \}\)\)/, "al empezar de nuevo");
  assert.match(src, /markHostsChosen\(x, syncScriptNames\(/, "todo cambio de presentadores del usuario queda marcado");
  assert.doesNotMatch(src, /withPreferredHosts\(takeParked|recoverPrevious[\s\S]{0,600}withPreferredHosts/, "recuperar un borrador aparcado es explícito: no se toca");
});
