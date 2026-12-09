/**
 * Incidente 2026-12-08 (job 26919d06, documental de 30 min): el guion terminó con
 * «faltan el plan» tras 3 continuaciones, sin decir qué campo rechazó el plan y con un
 * «Reanudar» que repetía las mismas respuestas guardadas.
 * Cero llamadas a proveedores: `send` es un doble local y los esquemas son los reales.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { PlanFragmentSchema, BeatFragmentSchema } from "./documentary-script";
import { CreativeDirectionPromptSchema, CreativeDirectionSchema } from "./creative-direction";
import { DocumentaryResponseError } from "./json-response";
import { collectFragments, continuationPrompt, FragmentNoProgressError, writeFragmentDraft, MAX_CONTINUATIONS } from "./narrative-fragments";
import { creativeFixture } from "./editorial.test-fixtures";

const N = 20;
const narrations = Array.from({ length: N }, (_, i) => `Beat ${i} opens with a distinct situation number ${i * 7919} and its own words.`);
const long = (label: string, n = 900) => `${label} `.repeat(Math.ceil(n / (label.length + 1))).slice(0, n);

function planFragment(overrides: Record<string, unknown> = {}, sections = N) {
  const cd = creativeFixture(narrations) as unknown as Record<string, unknown>;
  return {
    fragment: "plan", creativeDirection: { ...cd, ...overrides }, title: "Un documental de 30 minutos", workingTitleOptions: ["Un documental"], hook: narrations[0],
    storyPlan: { centralQuestion: "¿Qué sabemos?", openingPromise: "Seguir la evidencia.", firstAnswer: narrations[0], endingAnswer: narrations[N - 1],
      sections: Array.from({ length: sections }, (_, i) => ({ beatIndex: i, newInformation: narrations[i], consequence: "Cambia la evaluación.", tension: i % 2 ? "reflection" : "rise" })) },
  };
}
const beatFragment = (i: number) => ({ fragment: "beat", index: i, type: i === 0 ? "hook" : "discovery", purpose: `Propósito ${i}`, narration: narrations[i], claims: [] });
const message = (objects: unknown[], stop_reason = "end_turn") => ({ stop_reason, content: [{ type: "text", text: objects.map(o => JSON.stringify(o)).join("\n") }] });

test("un plan de 20 secciones con campos breves largos (hasta 1600) se acepta; el pedido al modelo sigue en 300", () => {
  const longFields = {
    audience: long("audiencia"), emotionalPromise: long("promesa"), beliefToChallenge: long("creencia"), finalFeeling: long("sentimiento"),
    selectionReason: long("razon", 1500), weakness: long("debilidad"), evidenceThatWouldHelp: long("evidencia"),
    cloneTest: { substitutedTopic: long("tema"), whyThisStoryBreaks: long("rompe") },
    angles: (creativeFixture(narrations).angles).map((a, i) => ({ ...a, premise: `${long("premisa", 700)} ${i}`, hook: long("gancho"), genericRisk: long("riesgo") })),
  };
  const plan = PlanFragmentSchema.safeParse(planFragment(longFields));
  assert.equal(plan.success, true, plan.success ? "" : JSON.stringify(plan.error.issues.map(i => `${i.code}@${i.path.join(".")}`)));
  if (plan.success) assert.equal(plan.data.storyPlan.sections.length, 20);
  // El pedido (lo que fija las huellas pagadas) no cambia: sigue pidiendo 300.
  for (const f of ["audience", "emotionalPromise", "beliefToChallenge", "finalFeeling", "selectionReason", "weakness", "evidenceThatWouldHelp"] as const) {
    assert.equal(CreativeDirectionPromptSchema.shape[f].safeParse("x".repeat(301)).success, false, `${f}: el pedido sigue en 300`);
    assert.equal(CreativeDirectionSchema.shape[f].safeParse("x".repeat(1600)).success, true, `${f}: se acepta hasta 1600`);
    assert.equal(CreativeDirectionSchema.shape[f].safeParse("x".repeat(1601)).success, false, `${f}: sigue acotado`);
  }
  // Lo estricto sigue estricto: 7 ángulos exactos, 20 secciones como máximo, campos vacíos.
  assert.equal(PlanFragmentSchema.safeParse(planFragment({ angles: longFields.angles.slice(0, 6) })).success, false);
  assert.equal(PlanFragmentSchema.safeParse(planFragment({}, 21)).success, false);
  assert.equal(PlanFragmentSchema.safeParse(planFragment({ audience: "" })).success, false);
  assert.equal(PlanFragmentSchema.safeParse(planFragment({ hook: long("gancho", 1601) , audience: long("a", 1601) })).success, false);
});

test("un borrador completo de 20 bloques con plan de campos largos se ensambla en una sola llamada", async () => {
  const prompts: string[] = [];
  const draft = await writeFragmentDraft({
    prompt: "BASE", planSchema: PlanFragmentSchema, beatSchema: BeatFragmentSchema,
    send: async p => { prompts.push(p); return message([planFragment({ audience: long("audiencia", 1200) }), ...Array.from({ length: N }, (_, i) => beatFragment(i))]); },
  });
  assert.equal(draft.calls, 1);
  assert.equal(draft.beats.length, 20);
  assert.equal(prompts.length, 1);
});

test("un plan rechazado deja rutas y códigos (nunca valores) y la continuación lo dice al modelo", () => {
  const secret = "TEXTO-CONFIDENCIAL-DEL-GUION";
  const bad = planFragment({ audience: `${secret} ${long("x", 1700)}`, unexpected_key_with_secret: secret });
  const set = collectFragments({ beats: new Map(), rejected: 0 }, message([bad, { fragment: "otro", x: secret }, { ...beatFragment(0), claims: secret }], "max_tokens"), PlanFragmentSchema, BeatFragmentSchema);
  assert.equal(set.plan, undefined);
  const labels = set.issues ?? [];
  assert.ok(labels.includes("plan:too_big@creativeDirection.audience(1600)"), JSON.stringify(labels));
  assert.ok(labels.includes("fragment:unknown_kind"));
  assert.ok(labels.some(l => l.startsWith("beat:invalid_type@claims")), JSON.stringify(labels));
  assert.ok(labels.includes("stop:max_tokens"));
  assert.equal(JSON.stringify(labels).includes(secret), false, "ningún valor ni texto del guion en los diagnósticos");
  const prompt = continuationPrompt("BASE", set, { plan: true, beats: [] }, { feedback: set.issues });
  assert.match(prompt, /plan:too_big@creativeDirection\.audience\(1600\)/);
  assert.equal(prompt.includes(secret), false);
});

test("sin diagnósticos ni reintento, la continuación conserva exactamente su texto anterior (las respuestas pagadas se siguen reutilizando)", () => {
  const set = { beats: new Map(), rejected: 0 };
  const p = continuationPrompt("BASE", set, { plan: true, beats: [] });
  assert.equal(/rechazada|REINTENTO/.test(p), false);
  assert.ok(p.endsWith("BLOQUES GUARDADOS (datos): []"));
});

test("una continuación sin avance se detiene con un error propio, sin repetir la misma respuesta", async () => {
  const secret = "TEXTO-CONFIDENCIAL-DEL-GUION";
  const prompts: string[] = [];
  // Como el libro de gastos: el mismo prompt devuelve la misma respuesta guardada.
  const saved = new Map<string, ReturnType<typeof message>>();
  const send = async (p: string) => {
    prompts.push(p);
    if (!saved.has(p)) saved.set(p, message([planFragment({ audience: `${secret} ${long("x", 1700)}` })]));
    return saved.get(p)!;
  };
  await assert.rejects(writeFragmentDraft({ prompt: "BASE", planSchema: PlanFragmentSchema, beatSchema: BeatFragmentSchema, send }), (e: unknown) => {
    assert.ok(e instanceof FragmentNoProgressError);
    assert.ok(e instanceof DocumentaryResponseError, "sigue siendo un fallo técnico visible con su código");
    assert.match(e.message, /no avanzó/);
    assert.doesNotMatch(e.message, /incompleto tras/);
    assert.ok(e.issues.includes("plan:too_big@creativeDirection.audience(1600)"));
    assert.equal(JSON.stringify(e.issues).includes(secret), false);
    return true;
  });
  assert.equal(prompts.length, 2, "una llamada y una sola continuación con el motivo del rechazo");
  assert.equal(new Set(prompts).size, prompts.length, "nunca se envía dos veces el mismo prompt");
  assert.ok(prompts.length <= MAX_CONTINUATIONS);
});

test("sin avance porque la respuesta no agrega bloques nuevos: se detiene en la primera continuación estéril", async () => {
  const prompts: string[] = [];
  const send = async (p: string) => { prompts.push(p); return message(prompts.length === 1 ? [planFragment(), beatFragment(0), beatFragment(1)] : [beatFragment(1)]); };
  await assert.rejects(writeFragmentDraft({ prompt: "BASE", planSchema: PlanFragmentSchema, beatSchema: BeatFragmentSchema, send }), (e: unknown) => {
    assert.ok(e instanceof FragmentNoProgressError);
    assert.match(e.message, /faltan los bloques 3, 4, 5/);
    return true;
  });
  assert.equal(prompts.length, 2);
});

test("la continuación que sí avanza sigue funcionando (no se rompe el camino normal)", async () => {
  const prompts: string[] = [];
  const send = async (p: string) => {
    prompts.push(p);
    return message(prompts.length === 1 ? [planFragment(), ...Array.from({ length: 12 }, (_, i) => beatFragment(i))] : Array.from({ length: 8 }, (_, i) => beatFragment(12 + i)), prompts.length === 1 ? "max_tokens" : "end_turn");
  };
  const draft = await writeFragmentDraft({ prompt: "BASE", planSchema: PlanFragmentSchema, beatSchema: BeatFragmentSchema, send });
  assert.equal(draft.calls, 2);
  assert.equal(draft.beats.length, 20);
});

test("«Reanudar» tras un callejón sin salida pide UNA continuación distinta por reintento; no reutiliza la respuesta que ya falló", async () => {
  const run = async (attempt: number, fixOnRetry: boolean) => {
    const prompts: string[] = [];
    const saved = new Map<string, ReturnType<typeof message>>();
    const bad = message([planFragment({ audience: long("x", 1700) })]);
    const send = async (p: string) => {
      prompts.push(p);
      if (!saved.has(p)) saved.set(p, fixOnRetry && /REINTENTO/.test(p) ? message([planFragment(), ...Array.from({ length: N }, (_, i) => beatFragment(i))]) : bad);
      return saved.get(p)!;
    };
    const result = await writeFragmentDraft({ prompt: "BASE", planSchema: PlanFragmentSchema, beatSchema: BeatFragmentSchema, send, attempt }).then(() => "ok", e => e);
    return { result, prompts };
  };
  const first = await run(0, true);
  assert.ok(first.result instanceof FragmentNoProgressError, "sin reintento no se paga otra llamada");
  assert.equal(first.prompts.length, 2);
  const retry = await run(1, true);
  assert.equal(retry.result, "ok");
  assert.equal(retry.prompts.length, 3);
  assert.equal(new Set(retry.prompts).size, 3, "cada prompt es distinto: ninguna respuesta fallida se reutiliza");
  assert.match(retry.prompts[2], /REINTENTO 1/);
  const retry2 = await run(2, false);
  assert.ok(retry2.result instanceof FragmentNoProgressError, "si el reintento tampoco avanza, se detiene");
  assert.equal(retry2.prompts.length, 3);
  assert.match(retry2.prompts[2], /REINTENTO 2/);
  assert.equal(new Set(retry2.prompts).size, 3);
});

test("el agotamiento de continuaciones también deja las etiquetas del rechazo", async () => {
  // Cada respuesta aporta un bloque nuevo (hay progreso) pero nunca un plan válido.
  let n = 0;
  const send = async () => message([planFragment({ audience: long("x", 1700) }), beatFragment(n++)]);
  await assert.rejects(writeFragmentDraft({ prompt: "BASE", planSchema: PlanFragmentSchema, beatSchema: BeatFragmentSchema, send }), (e: unknown) => {
    assert.ok(e instanceof DocumentaryResponseError && !(e instanceof FragmentNoProgressError));
    assert.match(e.message, /incompleto tras 3 continuaciones: faltan el plan/);
    assert.ok(e.issues.includes("plan:too_big@creativeDirection.audience(1600)"));
    return true;
  });
});
