/**
 * Contrato del diálogo (dialogue.ts) y pruebas ADVERSARIALES de la ruta del estudio: guiones mal formados, salidas de
 * modelo incompletas, doble envío, presupuesto excedido, sesión vencida. Sin red ni proveedores (USD 0): esto NO certifica
 * una producción real.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { idempotentEpisodeId, studioAction, type ApiDeps } from "./api";
import type { AccountVoice } from "@/lib/podcast/voices";
import { normalizeDialogue, renderDialogue, DIALOGUE_MAX_TURNS, DIALOGUE_MAX_TURN_CHARS, ScriptContractError } from "./dialogue";
import { turnsFor } from "./pipeline";
import { StudioSpec, STUDIO_VERSION } from "./spec";
import { parseDialogue } from "./script-client";
import { createIdempotencyKey, defaultDraft, apiErrorMessage, draftToSpec } from "./wizard";

const N = { A: "Valeria Moncler", B: "El Duro Hans" };
const line = (n: number) => `Esta es la intervención número ${n}, con contenido suficiente para contar como turno.`;

test("contrato: guion etiquetado con nombres abreviados → turnos A/B sin reparaciones", () => {
  const r = normalizeDialogue("Valeria: Hola.\nHans: Hola, Valeria.\nValeria: ¿Qué sabemos?\nHans: Poco.", N);
  assert.ok(r.ok); if (!r.ok) return;
  assert.deepEqual(r.turns.map((t) => t.speaker), ["A", "B", "A", "B"]);
});

test("contrato: etiquetas que no son los presentadores (Host/Guest) → se asignan y la reparación es visible", () => {
  const r = normalizeDialogue("Host: Bienvenidos al programa de hoy.\nGuest: Gracias por invitarme.\nHost: Empecemos.\nGuest: Claro que sí.", N);
  assert.ok(r.ok); if (!r.ok) return;
  assert.deepEqual(r.turns.map((t) => t.speaker), ["A", "B", "A", "B"]);
  assert.equal(r.source, "etiquetas_reparadas"); assert.match(r.repairs.join(" "), /host|guest/);
});

test("contrato: 3+ etiquetas (Narrador + presentadores) → los presentadores van a su persona; lo demás alterna (antes: error)", () => {
  const r = normalizeDialogue("Narrador: En 1947 todo cambió.\nValeria: ¿Qué pasó en Roswell?\nHans: Un globo, dicen.\nNarrador: Pero no todos lo creen.", N);
  assert.ok(r.ok); if (!r.ok) return;
  assert.deepEqual(r.turns.map((t) => t.speaker), ["A", "A", "B", "A"]);
  assert.match(r.repairs.join(" "), /narrador/);
});

test("contrato: formato de modelo «**Ana:** …» se limpia y se asigna", () => {
  const r = normalizeDialogue("**Valeria:** Hola a todos.\n**Hans:** Hola, Valeria.\n**Valeria:** Empecemos.", N);
  assert.ok(r.ok); if (!r.ok) return;
  assert.deepEqual(r.turns.map((t) => t.speaker), ["A", "B", "A"]);
  assert.ok(r.turns.every((t) => !t.text.includes("**")), "sin asteriscos en lo que se dice");
});

test("contrato: el texto antes del primer turno ya no se pierde en silencio", () => {
  const r = normalizeDialogue("Episodio sobre Roswell\nValeria: Hola.\nHans: Hola.", N);
  assert.ok(r.ok); if (!r.ok) return;
  assert.equal(r.turns[0].text, "Episodio sobre Roswell");
  assert.ok(r.repairs.length > 0);
});

test("contrato: texto sin etiquetas con varios párrafos → alternancia determinista y visible", () => {
  const r = normalizeDialogue("Primer párrafo con una idea.\n\nSegundo párrafo con otra idea.\n\nTercero.", N);
  assert.ok(r.ok); if (!r.ok) return;
  assert.equal(r.source, "alternancia_parrafos");
  assert.deepEqual(r.turns.map((t) => t.speaker), ["A", "B", "A"]);
});

test("contrato: un solo hablante, vacío, nombres iguales → códigos específicos (nunca un Error genérico)", () => {
  const one = normalizeDialogue("Valeria: uno dos tres cuatro.\nValeria: cinco seis siete.\nValeria: ocho.", N);
  assert.equal(one.ok, false); if (!one.ok) assert.equal(one.code, "UN_SOLO_HABLANTE");
  const empty = normalizeDialogue("   ", N);
  assert.equal(empty.ok, false); if (!empty.ok) assert.equal(empty.code, "GUION_VACIO");
  const same = normalizeDialogue("Ana: hola hola hola.\nAna: adiós adiós.", { A: "Ana", B: " ana " });
  assert.equal(same.ok, false); if (!same.ok) assert.equal(same.code, "NOMBRES_IGUALES");
});

test("contrato: guion enorme → límite de turnos con código; un turno gigante se divide (mismo hablante)", () => {
  const many = Array.from({ length: DIALOGUE_MAX_TURNS + 5 }, (_, i) => `${i % 2 ? "Hans" : "Valeria"}: ${line(i)}`).join("\n");
  const r = normalizeDialogue(many, N);
  assert.equal(r.ok, false); if (!r.ok) assert.equal(r.code, "GUION_DEMASIADO_LARGO");
  const giant = "Valeria: " + Array.from({ length: 80 }, (_, i) => `Oración número ${i} del monólogo.`).join(" ") + "\nHans: Interesante.";
  const g = normalizeDialogue(giant, N);
  assert.ok(g.ok); if (!g.ok) return;
  assert.ok(g.turns.length > 2 && g.turns.every((t) => t.text.length <= DIALOGUE_MAX_TURN_CHARS));
  assert.equal(g.turns.at(-1)!.speaker, "B");
});

test("contrato: turnos estructurados de la IA mandan si el cuadro coincide; si la persona editó el texto, manda el texto", () => {
  const dialogue = [{ speaker: "A" as const, text: "Hola, soy Valeria." }, { speaker: "B" as const, text: "Y yo, Hans." }, { speaker: "A" as const, text: "Hablemos de dimensiones." }];
  const script = renderDialogue(dialogue, N);
  const r = normalizeDialogue(script, N, dialogue);
  assert.ok(r.ok); if (r.ok) assert.equal(r.source, "estructurado");
  const edited = normalizeDialogue(script + "\nEl Duro Hans: Una línea añadida a mano.", N, dialogue);
  assert.ok(edited.ok); if (edited.ok) { assert.notEqual(edited.source, "estructurado"); assert.equal(edited.turns.length, 4); }
});

test("respuesta incompleta/malformada del servidor o del modelo: turnos estructurados inválidos se ignoran (manda el texto)", () => {
  assert.equal(parseDialogue([{ speaker: "C", text: "x" }, { speaker: "A", text: "y" }]), null);
  assert.equal(parseDialogue([{ speaker: "A", text: "solo uno" }]), null);
  assert.equal(parseDialogue({}), null);
  assert.equal(parseDialogue([{ speaker: "A", text: "" }, { speaker: "B", text: "y" }]), null);
  const bad = [{ speaker: "A", text: "" }, { speaker: "B", text: "" }] as unknown as { speaker: "A"; text: string }[];
  const r = normalizeDialogue("Valeria: Hola a todos.\nHans: Hola.", N, bad);
  assert.ok(r.ok); if (r.ok) assert.equal(r.source, "etiquetas");
});

test("orquestador: turnsFor lanza ScriptContractError tipado (422), no un Error genérico", () => {
  const spec = StudioSpec.parse({ version: STUDIO_VERSION, mode: "dialogo", title: "T", script: "Una idea suelta sobre razas alienígenas y dimensiones.", target_minutes: 5,
    participants: [{ id: "A", name: "Ana", voice_id: "voiceAnaHost1" }, { id: "B", name: "Luis", voice_id: "voiceLuisGuest" }], visual: {}, music: {}, budget_usd: 5 });
  assert.throws(() => turnsFor(spec), (e: unknown) => e instanceof ScriptContractError && e.status === 422 && e.code === "IDEA_SIN_GUION");
});

// ---- Ruta del estudio (studioAction) ----
const V = (voiceId: string, name: string): AccountVoice => ({ voiceId, name, category: "premade", language: "es", accent: null, gender: null, previewUrl: null } as AccountVoice);
const VOICES = [V("voiceHostAAAA1", "Valeria"), V("voiceGuestBBB2", "Hans")];
const deps = (over: Partial<ApiDeps> = {}): ApiDeps => ({ userId: "u1", viewer: { id: "u1", email: "h@example.com", email_confirmed_at: "x" }, voices: async () => VOICES, enabled: true, llm: null, env: {},
  insert: async () => ({ id: "11111111-1111-4111-8111-111111111111" }), load: async () => null, authorize: async () => true, dispatch: async () => true, ...over });
const conv = (turns: number) => Array.from({ length: turns }, (_, i) => `${i % 2 ? "Hans" : "Valeria"}: ${line(i)}`).join("\n");
const spec = (script: string, extra: Record<string, unknown> = {}) => ({ mode: "dialogo", title: "Razas alienígenas", topic: "razas alienígenas", script, target_minutes: 3,
  participants: [{ id: "A", name: "Valeria", voice_id: "voiceHostAAAA1", avatar: { kind: "existente", avatar_id: "a1" } }, { id: "B", name: "Hans", voice_id: "voiceGuestBBB2", avatar: { kind: "existente", avatar_id: "a2" } }],
  visual: {}, music: {}, budget_usd: 30, ...extra });

test("ruta: estimación válida trae costo desglosado con tarifas del código y cómo se obtuvieron los turnos", async () => {
  const r = await studioAction(deps(), { action: "estimate", spec: spec(conv(24)) });
  assert.equal(r.status, 200);
  const e = r.body.estimate as { totalUsd: number; lines: { concept: string; usd: number }[]; rates: Record<string, number>; script: { source: string } };
  assert.ok(e.totalUsd > 0 && e.lines.length >= 4);
  assert.ok(Number.isFinite(e.rates.voiceUsdPer1kChars) && e.rates.voiceUsdPer1kChars > 0);
  assert.equal(e.script.source, "etiquetas");
});

test("ruta: guion de UN solo hablante → 422 UN_SOLO_HABLANTE, sin borrador", async () => {
  let inserts = 0;
  const r = await studioAction(deps({ insert: async () => { inserts++; return { id: "x" }; } }), { action: "create", spec: spec("Valeria: uno dos tres cuatro cinco.\nValeria: seis siete ocho nueve.") });
  assert.equal(r.status, 422); assert.equal(r.body.code, "UN_SOLO_HABLANTE"); assert.equal(inserts, 0);
});

test("ruta: guion vacío o corto → 400 con mensaje en español accionable (antes: texto técnico de zod)", async () => {
  const r = await studioAction(deps(), { action: "estimate", spec: spec("hola") });
  assert.equal(r.status, 400); assert.match(String(r.body.error), /Escribir la conversación con IA/);
});

test("doble envío de «Generar» con la misma clave → el MISMO borrador (un solo insert); otra clave → otro", async () => {
  const store = new Map<string, string>(); let inserts = 0;
  const d = deps({
    findByIdempotencyKey: async (k) => (store.has(k) ? { id: store.get(k)! } : null),
    insert: async (row) => { inserts++; const id = `id-${inserts}`; const k = (row.estimate as { idempotency_key?: string }).idempotency_key; if (k) store.set(k, id); return { id }; },
  });
  const key = "0f8fad5b-d9cb-469f-a165-70867728950e-1a2b3c4d";
  const a = await studioAction(d, { action: "create", idempotencyKey: key, spec: spec(conv(24)) });
  const b = await studioAction(d, { action: "create", idempotencyKey: key, spec: spec(conv(24)) });
  assert.equal(a.status, 200); assert.equal(b.status, 200);
  assert.equal(a.body.id, b.body.id); assert.equal(b.body.reused, true); assert.equal(inserts, 1);
  const c = await studioAction(d, { action: "create", idempotencyKey: "another-key-123456789", spec: spec(conv(24)) });
  assert.notEqual(c.body.id, a.body.id); assert.equal(inserts, 2);
  const junk = await studioAction(d, { action: "create", idempotencyKey: "x;drop", spec: spec(conv(24)) });
  assert.equal(junk.status, 200); assert.equal(inserts, 3, "una clave inválida no se usa para buscar (no se confía en ella)");
});

test("clave de idempotencia del asistente: misma configuración → misma clave; otra configuración → otra (nunca recibe el episodio anterior)", () => {
  const d = { ...defaultDraft(), mode: "dialogo" as const, modality: "dialogo" as const, count: 2 as const, title: "T", script: conv(4) };
  const k1 = createIdempotencyKey(d, "0f8fad5b-d9cb-469f-a165-70867728950e");
  assert.equal(k1, createIdempotencyKey({ ...d }, "0f8fad5b-d9cb-469f-a165-70867728950e"));
  assert.notEqual(k1, createIdempotencyKey({ ...d, budgetUsd: d.budgetUsd + 1 }, "0f8fad5b-d9cb-469f-a165-70867728950e"));
  assert.match(k1, /^[A-Za-z0-9_-]{16,80}$/);
});

test("presupuesto excedido → 402 sin crear; nunca se crea un borrador por encima del presupuesto", async () => {
  let inserts = 0;
  const r = await studioAction(deps({ insert: async () => { inserts++; return { id: "x" }; } }), { action: "create", spec: spec(conv(60), { budget_usd: 0.01, target_minutes: 5 }) });
  assert.equal(r.status, 402); assert.match(String(r.body.error), /supera tu presupuesto/); assert.equal(inserts, 0);
});

test("sesión vencida (401) → mensaje claro, borrador guardado, sin cargo", () => {
  assert.match(apiErrorMessage(401, "No autenticado"), /sesión expiró/);
  assert.equal(apiErrorMessage(422, "x"), "x");
});

test("el asistente envía los turnos estructurados solo en conversación y solo si existen", () => {
  const base = { ...defaultDraft(), mode: "dialogo" as const, modality: "dialogo" as const, count: 2 as const, title: "T", script: conv(4) };
  assert.equal("dialogue" in draftToSpec(base), false);
  const withD = draftToSpec({ ...base, dialogue: [{ speaker: "A", text: "a" }, { speaker: "B", text: "b" }] });
  assert.equal((withD as { dialogue?: unknown[] }).dialogue?.length, 2);
  assert.equal("dialogue" in draftToSpec({ ...base, mode: "narracion", dialogue: [{ speaker: "A", text: "a" }, { speaker: "B", text: "b" }] }), false);
});


test("concurrent creates race past lookup: same DB primary key, one episode, winner estimate preserved", async () => {
  const key = "concurrent-key-123456789";
  const rows = new Map<string, Record<string, unknown>>();
  let waiting = 0; let release!: () => void;
  const barrier = new Promise<void>(r => { release = r; });
  const d = deps({
    findByIdempotencyKey: async () => { if (++waiting === 2) release(); await barrier; return null; },
    insert: async row => {
      const id = String(row.id); const winner = rows.get(id);
      if (winner) return { id, estimate: winner.estimate, reused: true };
      rows.set(id, row); return { id, estimate: row.estimate };
    },
  });
  const both = await Promise.all([studioAction(d, { action: "create", idempotencyKey: key, spec: spec(conv(24)) }), studioAction(d, { action: "create", idempotencyKey: key, spec: spec(conv(24)) })]);
  assert.equal(rows.size, 1); assert.equal(both[0].status,200); assert.equal(both[1].status,200);
  assert.equal(both[0].body.id, both[1].body.id); assert.equal(both.filter(r => r.body.reused).length,1);
  assert.notEqual(idempotentEpisodeId("owner1", key), idempotentEpisodeId("owner2", key));
  assert.notEqual(idempotentEpisodeId("owner1", key), idempotentEpisodeId("owner1", key+"2"));
});


test("idempotency lookup failure cannot fall through to a second insert", async () => {
  let inserts = 0;
  await assert.rejects(studioAction(deps({ findByIdempotencyKey: async () => { throw new Error("DB unavailable"); }, insert: async () => { inserts++; return { id: "wrong" }; } }), { action: "create", idempotencyKey: "retry-key-123456789", spec: spec(conv(24)) }), /DB unavailable/);
  assert.equal(inserts, 0);
});


test("real insert adapter: 23505 returns owned winner, never upserts, fails closed on mismatch/read error", async () => {
  const { insertStudioDraft } = await import("./store");
  const owner = "11111111-1111-4111-8111-111111111111", key = "key-1234567890123456";
  const row = { id: idempotentEpisodeId(owner,key), user_id: owner, estimate: { idempotency_key: key } };
  const winner = { id: row.id, estimate: { idempotency_key: key, totalUsd: 2 } };
  function service(result: { data: unknown; error: unknown }) {
    const calls: unknown[][] = []; const b: Record<string, unknown> = {};
    for (const op of ["from","insert","select","eq"]) b[op] = (...args: unknown[]) => { calls.push([op,...args]); return b; };
    b.single = async () => ({ data: null, error: { code: "23505" } });
    b.maybeSingle = async () => result;
    return { b, calls };
  }
  const good = service({data:winner,error:null});
  assert.deepEqual(await insertStudioDraft(good.b as never,owner,row), {...winner,reused:true});
  assert.ok(good.calls.some(c=>c[0]==="eq" && c[1]==="user_id" && c[2]===owner));
  assert.ok(!good.calls.some(c=>c[0]==="upsert" || c[0]==="update"));
  for (const result of [{data:null,error:null},{data:winner,error:{code:"DB_DOWN"}},{data:{...winner,estimate:{idempotency_key:"different"}},error:null}]) {
    assert.equal(await insertStudioDraft(service(result).b as never,owner,row), null);
  }
  const alien = service({data:winner,error:null});
  assert.equal(await insertStudioDraft(alien.b as never,"other-owner",row),null);
  assert.equal(alien.calls.length,0);
});
