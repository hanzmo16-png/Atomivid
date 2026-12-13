/**
 * Podcast Video — control de avatares (orden P0 del propietario, 4-dic-2026). Sin red ni base, USD 0.
 * Límite acumulado de avatar facturable en planificador, estimación, servidor y worker; reparto equilibrado entre
 * presentadores; tomas individuales y compartidas; visible ≠ facturable; cuota diaria de HeyGen; borrado de fallidos.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { allocateAvatar, isAvatarShot, planEpisode, MIN_AVATAR_CLIP_SECONDS, type PlanInput, type VisualAsset } from "./editorial";
import { syntheticTurns } from "./studio";
import { estimateEpisodeCost } from "./cost";
import { heygenShortfall, startOfDayIn, type HeygenToday } from "./readiness";
import { assertAvatarLimits, AvatarLimitError } from "./pipeline";
import { StudioSpec } from "./spec";
import { avatarCapSeconds, defaultDraft, draftToSpec, loadDraft, DEFAULT_AVATAR_MINUTES } from "./wizard";
import { deleteFailedEpisode, backupPath, type DeleteDeps } from "./delete-failed";
import { avatarPreview } from "../../../app/dashboard/podcast/AvatarControl";
import { estimateHeygenCost } from "@/lib/providers/avatar/heygen";

const assets: VisualAsset[] = Array.from({ length: 400 }, (_, i) => ({ id: `a${String(i).padStart(3, "0")}`, query: "volcanes", kind: "foto", tags: ["volcanes", "turno"] }));
/** Turnos de conversación con duraciones variadas (8–45 s), como un guion real largo. */
function turns(minutes: number) {
  const base = syntheticTurns(minutes, true);
  return base.map((t, i) => ({ ...t, seconds: [12, 28, 45, 9, 33, 18, 40, 22, 15, 30][i % 10] }));
}
const plan = (minutes: number, capMin: number | undefined, extra: Partial<PlanInput> = {}) => planEpisode({ mode: "dialogo", turns: turns(minutes), assets,
  avatarFrequency: 0.5, avatarMaxSeconds: 20, recreations: false, hasAvatar: { A: true, B: true }, introSeconds: 4,
  ...(capMin !== undefined ? { avatarTotalSeconds: capMin * 60 } : {}), ...extra });
const billable = (p: ReturnType<typeof planEpisode>) => p.shots.filter((s) => isAvatarShot(s.kind)).reduce((n, s) => n + (s.end - s.start), 0);
const bySpeaker = (p: ReturnType<typeof planEpisode>, x: "A" | "B") => p.shots.filter((s) => isAvatarShot(s.kind) && s.speaker === x).reduce((n, s) => n + (s.end - s.start), 0);

for (const minutes of [10, 30, 35, 60]) for (const capMin of [0, 1, 3, 5, 10]) {
  test(`episodio ${minutes} min · límite ${capMin} min de avatar: nunca se supera, equilibrado y el resto con imágenes`, () => {
    const p = plan(minutes, capMin);
    const cap = capMin * 60;
    assert.ok(billable(p) <= cap + 0.01, `facturable ${billable(p)} > ${cap}`);
    assert.equal(p.avatarBillableSeconds, Math.round(billable(p) * 100) / 100);
    assert.equal(p.issues.length, 0, p.issues.join("; "));
    // Continuidad: todo el episodio cubierto sin huecos (la voz de ambos sigue sobre las imágenes).
    for (let i = 1; i < p.shots.length; i++) assert.ok(Math.abs(p.shots[i].start - p.shots[i - 1].end) < 1e-6);
    if (cap === 0) { assert.equal(p.shots.filter((s) => isAvatarShot(s.kind)).length, 0); return; }
    // Aprovecha el límite (al menos la mitad cuando el episodio tiene apariciones suficientes) sin pasarse.
    assert.ok(billable(p) >= Math.min(cap, minutes * 60 * 0.25) * 0.5, `usa muy poco: ${billable(p)} de ${cap}`);
    // Equilibrio entre presentadores: diferencia como mucho una aparición.
    assert.ok(Math.abs(bySpeaker(p, "A") - bySpeaker(p, "B")) <= 20 + 0.01, `A ${bySpeaker(p, "A")} vs B ${bySpeaker(p, "B")}`);
    // Repartido a lo largo del episodio: hay avatar en la primera y en la última mitad.
    const end = p.shots[p.shots.length - 1].end, av = p.shots.filter((s) => isAvatarShot(s.kind));
    assert.ok(av.some((s) => s.start < end / 2) && av.some((s) => s.start >= end / 2), "todo el avatar quedó en una mitad");
    // Cada clip respeta el máximo por aparición y el mínimo útil.
    for (const s of av) { const d = s.end - s.start; assert.ok(d <= 20 + 1e-6 && d >= MIN_AVATAR_CLIP_SECONDS - 1e-6, `clip de ${d}s`); }
  });
}

const realTurns = () => Array.from({ length: 110 }, (_, i) => ({ id: `T${i + 1}`, speaker: (i % 2 ? "B" : "A") as "A" | "B", kind: (["apertura", "comentario", "pregunta", "respuesta", "reaccion", "respuesta"] as const)[i % 6], text: "x".repeat(250), seconds: 19 }));
test("tomas individuales y compartidas: en un episodio con límite hay primeros planos de A y B y algún plano general", () => {
  const p = planEpisode({ mode: "dialogo", turns: realTurns(), assets, avatarFrequency: 0.5, avatarMaxSeconds: 20, recreations: false, hasAvatar: { A: true, B: true }, introSeconds: 4, avatarTotalSeconds: 300 });
  const kinds = new Set(p.shots.map((s) => s.kind));
  assert.ok(kinds.has("avatar_a") && kinds.has("avatar_b"), [...kinds].join(","));
  assert.ok(kinds.has("two_shot"), "sin plano compartido");
});

test("visible ≠ facturable: en el plano compartido el oyente se ve pero no se cobra", () => {
  const p = plan(35, 5);
  assert.ok((p.avatarVisibleSeconds ?? 0) > (p.avatarBillableSeconds ?? 0), `${p.avatarVisibleSeconds} vs ${p.avatarBillableSeconds}`);
  const est = estimateEpisodeCost({ ttsChars: 27566, plan: p, recreationImages: 0, episodeSeconds: 2092 });
  const line = est.lines.find((l) => l.concept === "avatar")!;
  assert.match(line.detail, /clips \(llamadas a HeyGen\) · \d+ s facturables · \d+ s visibles/);
  // El costo se calcula SOLO con lo facturable (un clip por aparición).
  const expected = p.shots.filter((s) => isAvatarShot(s.kind)).reduce((n, s) => n + estimateHeygenCost(Math.max(1, s.end - s.start)), 0);
  assert.equal(line.usd, Math.round(expected * 1e4) / 1e4);
});

test("límite de clips (llamadas a HeyGen): nunca más clips que los permitidos, repartidos entre ambos", () => {
  for (const clipsMax of [1, 4, 7, 15]) {
    const p = plan(35, 10, { avatarClipsMax: clipsMax });
    assert.ok((p.avatarClips ?? 0) <= clipsMax, `${p.avatarClips} > ${clipsMax}`);
    if (clipsMax >= 2) assert.ok(p.shots.some((s) => isAvatarShot(s.kind) && s.speaker === "A") && p.shots.some((s) => isAvatarShot(s.kind) && s.speaker === "B"));
  }
});

test("sin límite (episodios anteriores) el plan es idéntico al de siempre", () => {
  const before = planEpisode({ mode: "dialogo", turns: turns(10), assets, avatarFrequency: 0.5, avatarMaxSeconds: 20, recreations: false, hasAvatar: { A: true, B: true }, introSeconds: 4 });
  assert.equal(allocateAvatar({ mode: "dialogo", turns: turns(10), assets, avatarFrequency: 0.5, avatarMaxSeconds: 20, recreations: false, hasAvatar: { A: true, B: true } }), null);
  const again = plan(10, undefined);
  assert.deepEqual(again.shots, before.shots);
});

test("los segmentos de imagen nunca generan avatar: solo los turnos asignados llevan clip", () => {
  const input: PlanInput = { mode: "dialogo", turns: turns(35), assets, avatarFrequency: 0.5, avatarMaxSeconds: 20, recreations: false, hasAvatar: { A: true, B: true }, avatarTotalSeconds: 300 };
  const alloc = allocateAvatar(input)!;
  const p = planEpisode(input);
  for (const s of p.shots.filter((x) => isAvatarShot(x.kind))) assert.ok(alloc.has(s.turn_id!), `clip fuera del reparto en ${s.turn_id}`);
});

test("caso real «El pasillo del horror» (35 min, Hans y Valeria): con 300 s de avatar cabe en la política diaria de HeyGen", () => {
  // Sin límite: 56 clips y USD 33.96 de avatar → la política (40 llamadas y USD 20 al día) lo bloqueaba siempre.
  const real = Array.from({ length: 110 }, (_, i) => ({ id: `T${i + 1}`, speaker: (i % 2 ? "B" : "A") as "A" | "B", kind: (["apertura", "comentario", "pregunta", "respuesta"] as const)[i % 4], text: "x".repeat(250), seconds: 19 }));
  const base: PlanInput = { mode: "dialogo", turns: real, assets, avatarFrequency: 0.5, avatarMaxSeconds: 20, recreations: false, hasAvatar: { A: true, B: true }, introSeconds: 4 };
  const unlimited = planEpisode(base);
  assert.ok((unlimited.avatarClips ?? 0) > 40, `sin límite ${unlimited.avatarClips}`);
  const p = planEpisode({ ...base, avatarTotalSeconds: 300 });
  assert.ok((p.avatarBillableSeconds ?? 0) <= 300);
  const est = estimateEpisodeCost({ ttsChars: 27566, plan: p, recreationImages: 0, episodeSeconds: 2092 });
  const avatarUsd = est.lines.find((l) => l.concept === "avatar")!.usd;
  const today: HeygenToday = { maxDailyCalls: 40, callsUsedToday: 0, callsLeft: 40, dailyCapUsd: 20, spentTodayUsd: 0, usdLeft: 20, walletUsd: 100.55, timezone: "America/Cancun" };
  assert.equal(heygenShortfall({ clips: p.avatarClips ?? 0, usd: avatarUsd }, today), null);
  assert.ok(avatarUsd <= 12, `avatar USD ${avatarUsd}`);
  // Mismo plan sin límite: la verificación previa lo explica antes de producir.
  const estU = estimateEpisodeCost({ ttsChars: 27566, plan: unlimited, recreationImages: 0, episodeSeconds: 2092 });
  assert.match(heygenShortfall({ clips: unlimited.avatarClips ?? 0, usd: estU.lines.find((l) => l.concept === "avatar")!.usd }, today)!, /admite hoy 40 de 40 llamadas/);
});

test("cuota de HeyGen: llamadas, gasto diario y saldo del monedero; sin datos no se inventa nada", () => {
  const t: HeygenToday = { maxDailyCalls: 40, callsUsedToday: 38, callsLeft: 2, dailyCapUsd: 20, spentTodayUsd: 19, usdLeft: 1, walletUsd: 5, timezone: "America/Cancun" };
  assert.match(heygenShortfall({ clips: 3, usd: 0.5 }, t)!, /admite hoy 2 de 40 llamadas/);
  assert.match(heygenShortfall({ clips: 2, usd: 1.5 }, t)!, /USD 1.00 de gasto/);
  assert.match(heygenShortfall({ clips: 1, usd: 0.9 }, { ...t, usdLeft: 10, walletUsd: 0.5 })!, /saldo verificado/);
  assert.equal(heygenShortfall({ clips: 2, usd: 0.9 }, t), null);
  assert.equal(heygenShortfall({ clips: 0, usd: 0 }, t), null);
  assert.equal(heygenShortfall({ clips: 99, usd: 99 }, null), null);
});

test("inicio del día en la zona de la política (America/Cancun = UTC−5)", () => {
  assert.equal(startOfDayIn("America/Cancun", new Date("2026-12-04T03:00:00Z")).toISOString(), "2026-12-03T05:00:00.000Z");
  assert.equal(startOfDayIn("America/Cancun", new Date("2026-12-04T15:00:00Z")).toISOString(), "2026-12-04T05:00:00.000Z");
});

const spec = (visual: Record<string, unknown>) => StudioSpec.parse({ version: "podcast-studio/3", mode: "dialogo", title: "t", script: "A: hola a todos, bienvenidos.\nB: gracias por invitarme hoy.", target_minutes: 5,
  participants: [{ id: "A", name: "Hans", voice_id: "vozHans01", avatar: { kind: "existente", avatar_id: "av-hans" } }, { id: "B", name: "Valeria", voice_id: "vozVale02", avatar: { kind: "existente", avatar_id: "av-vale" } }],
  visual: { avatar_frequency: 0.5, avatar_max_seconds: 20, ...visual }, music: { enabled: false, mood: "auto" }, budget_usd: 10 });

test("worker: el límite del episodio se comprueba antes de cualquier cargo (segundos y clips)", () => {
  const p = plan(10, undefined);
  assert.throws(() => assertAvatarLimits(spec({ avatar_total_seconds: 30 }), p), (e: Error) => e instanceof AvatarLimitError && /límite del episodio es 30 s. No se hizo ningún cargo/.test(e.message));
  assert.throws(() => assertAvatarLimits(spec({ avatar_clips_max: 1 }), p), AvatarLimitError);
  assert.doesNotThrow(() => assertAvatarLimits(spec({ avatar_total_seconds: 3600 }), p));
  assert.doesNotThrow(() => assertAvatarLimits(spec({}), p));
  // El esquema rechaza límites fuera de rango (servidor).
  assert.throws(() => spec({ avatar_total_seconds: -1 }));
  assert.throws(() => spec({ avatar_total_seconds: 99999 }));
});

test("asistente: los minutos de avatar viajan al episodio, acotados por la duración; borradores viejos toman el valor por defecto", () => {
  const d = { ...defaultDraft(), mode: "dialogo" as const, modality: "dialogo" as const, minutes: 35, avatarMinutes: 5 };
  assert.equal((draftToSpec(d).visual as { avatar_total_seconds?: number }).avatar_total_seconds, 300);
  assert.equal(avatarCapSeconds({ avatarMinutes: 10, minutes: 2 }), 120);
  assert.equal(avatarCapSeconds({ avatarMinutes: 25, minutes: 60 }), 600);
  const narr = { ...defaultDraft(), mode: "narracion" as const, modality: "visual" as const };
  assert.equal((draftToSpec(narr).visual as { avatar_total_seconds?: number }).avatar_total_seconds, undefined);
  assert.equal(loadDraft(JSON.stringify({ step: 0, minutes: 30 })).avatarMinutes, DEFAULT_AVATAR_MINUTES);
  const v = avatarPreview({ avatarMinutes: 5, minutes: 35, avatarMaxSeconds: 20, avatarFrequency: 0.5, script: "", count: 2, mode: "dialogo" });
  assert.deepEqual([v.capSeconds, v.clips, v.perPresenter], [300, 15, 150]);
  assert.ok(v.imagesPct >= 85 && v.imagesPct <= 86, String(v.imagesPct));
});

const USER = "d2064950-7a95-4208-8dfb-d93b470d141d", EP = "21dbd6ce-558a-41dd-a4ad-26fe28f7c4ee";
function deps(over: Partial<DeleteDeps> & { status?: string; owner?: string; opsRows?: { state: string }[] | null } = {}) {
  const calls: string[] = [];
  const d: DeleteDeps = {
    load: async () => ({ id: EP, user_id: over.owner ?? USER, status: over.status ?? "failed", title: "El pasillo del horror", spec: { script: "…" }, estimate: {}, updated_at: "2026-12-04T14:45:23.492Z" }),
    ops: async () => (over.opsRows === undefined ? [] : over.opsRows),
    backup: async (p) => { calls.push(`backup:${p}`); return true; },
    remove: async (_id, updatedAt) => { calls.push(`remove:${updatedAt}`); return true; },
    archive: async () => { calls.push("archive"); return true; },
    ...over,
  };
  return { d, calls };
}

test("eliminar fallido: respaldo verificado primero y después se borra; solo el dueño y solo «failed»", async () => {
  const ok = deps();
  const r = await deleteFailedEpisode(USER, EP, ok.d);
  assert.equal(r.status, 200); assert.equal(r.body.deleted, true);
  assert.deepEqual(ok.calls, [`backup:${backupPath(USER, EP)}`, "remove:2026-12-04T14:45:23.492Z"]);
  for (const status of ["generating", "authorized", "ready", "draft"]) {
    const x = deps({ status }); assert.equal((await deleteFailedEpisode(USER, EP, x.d)).status, 409); assert.deepEqual(x.calls, []);
  }
  const other = deps({ owner: "00000000-0000-4000-8000-000000000000" });
  assert.equal((await deleteFailedEpisode(USER, EP, other.d)).status, 404); assert.deepEqual(other.calls, []);
});

test("eliminar fallido: sin respaldo no se borra; con cargos sin conciliar no se toca; con historial se archiva (no se borra el historial)", async () => {
  const noBackup = deps({ backup: async () => false });
  assert.equal((await deleteFailedEpisode(USER, EP, noBackup.d)).status, 503); assert.ok(!noBackup.calls.some((c) => c.startsWith("remove")));
  for (const state of ["reserved", "uncertain"]) {
    const x = deps({ opsRows: [{ state }] }); assert.equal((await deleteFailedEpisode(USER, EP, x.d)).status, 409); assert.deepEqual(x.calls, []);
  }
  const hist = deps({ opsRows: [{ state: "settled" }, { state: "released" }] });
  const r = await deleteFailedEpisode(USER, EP, hist.d);
  assert.equal(r.body.deleted, false); assert.equal(r.body.archived, true); assert.ok(!hist.calls.some((c) => c.startsWith("remove")));
  const unreadable = deps({ opsRows: null });
  assert.equal((await deleteFailedEpisode(USER, EP, unreadable.d)).status, 503); assert.deepEqual(unreadable.calls, []);
  const raced = deps({ remove: async () => false });
  assert.equal((await deleteFailedEpisode(USER, EP, raced.d)).status, 409);
});

test("revisión: un recorte de menos de 0,05 s también se aplica (el plan nunca supera el límite)", () => {
  const t = [20, 20, 20, 20, 10.03].map((sec, i) => ({ id: `T${i}`, speaker: "A" as const, kind: "pregunta" as const, text: "x".repeat(200), seconds: sec }));
  const p = planEpisode({ mode: "avatar", turns: t, assets, avatarFrequency: 1, avatarMaxSeconds: 20, recreations: false, hasAvatar: { A: true, B: false }, avatarTotalSeconds: 90 });
  assert.ok((p.avatarBillableSeconds ?? 0) <= 90, String(p.avatarBillableSeconds)); assert.equal(p.issues.length, 0, p.issues.join(";"));
});

test("revisión: con el máximo de clips fijado al crear, turnos reales más cortos nunca piden más llamadas", () => {
  const est = turns(35).map((x) => ({ ...x, seconds: 20 }));
  const base: PlanInput = { mode: "dialogo", turns: est, assets, avatarFrequency: 0.5, avatarMaxSeconds: 20, recreations: false, hasAvatar: { A: true, B: true }, avatarTotalSeconds: 60 };
  const fixed = planEpisode(base).avatarClips!;
  const real = planEpisode({ ...base, turns: est.map((x) => ({ ...x, seconds: 10 })), avatarClipsMax: fixed });
  assert.ok((real.avatarClips ?? 0) <= fixed, `${real.avatarClips} > ${fixed}`);
  assert.ok((planEpisode({ ...base, turns: est.map((x) => ({ ...x, seconds: 10 })) }).avatarClips ?? 0) > fixed, "sin el máximo fijado habría más clips");
});

test("revisión: inicio del día correcto en un día de cambio de horario", () => {
  // Nueva York pasa a horario de verano el 8-mar-2026 a las 2:00; la medianoche de ese día es 05:00 UTC.
  assert.equal(startOfDayIn("America/New_York", new Date("2026-03-08T20:00:00Z")).toISOString(), "2026-03-08T05:00:00.000Z");
  assert.equal(startOfDayIn("America/New_York", new Date("2026-11-01T20:00:00Z")).toISOString(), "2026-11-01T04:00:00.000Z");
});

test("revisión: un borrador ligado a un episodio antes del límite de avatar no pierde su episodio", async () => {
  const { bindEpisode, specKey, STEP } = await import("./wizard");
  const d = { ...defaultDraft(), mode: "dialogo" as const, modality: "dialogo" as const, step: STEP.generacion, episodeId: "e1" };
  const spec = draftToSpec(d); const { avatar_total_seconds: _c, ...visual } = spec.visual as Record<string, unknown>; void _c;
  const legacy = JSON.stringify({ ...spec, visual });
  assert.equal(bindEpisode({ ...d, boundSpec: legacy }).episodeId, "e1");
  assert.equal(bindEpisode({ ...d, boundSpec: specKey(d) }).episodeId, "e1");
  assert.equal(bindEpisode({ ...d, boundSpec: specKey({ ...d, minutes: 59 }) }).episodeId, null);
});

// Escala 2026-12-13: con fusible el mensaje lo dice; el dueño exento solo depende del saldo verificado.
test("heygenShortfall: fusible de anomalía y cuenta exenta", () => {
  const t: HeygenToday = { maxDailyCalls: 400, callsUsedToday: 399, callsLeft: 1, dailyCapUsd: 100, spentTodayUsd: 99.5, usdLeft: 0.5, walletUsd: 50, timezone: "America/Cancun" };
  assert.match(heygenShortfall({ clips: 3, usd: 0.4 }, { ...t, fuse: true })!, /fusible de seguridad/);
  assert.match(heygenShortfall({ clips: 1, usd: 2 }, { ...t, fuse: true })!, /fusible de seguridad de gasto/);
  assert.equal(heygenShortfall({ clips: 30, usd: 20 }, { ...t, callsLeft: 0, usdLeft: 0, exempt: true }), null, "dueño: sin límites diarios");
  assert.match(heygenShortfall({ clips: 30, usd: 60 }, { ...t, exempt: true })!, /saldo verificado/, "dueño: el saldo sí aplica");
});
