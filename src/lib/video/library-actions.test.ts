/**
 * Biblioteca P0 2026-12-09: empezar desde cero, eliminar uno, eliminar varios y limpieza segura del almacenamiento.
 * Supabase en memoria (sin red, sin proveedores, USD 0). Las reglas se comprueban contra el código real.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import type { SupabaseClient } from "@supabase/supabase-js";
import { deleteScriptJobs, deleteVideoRequests, freshStartSalt, isProtectedPath, LIBRARY_MESSAGES, startFreshScriptJob } from "./library-actions";
import { libraryNotice, libraryResultQuery } from "./library-notice";
import { requestLibraryActions, scriptJobLibraryActions } from "./library-view";
import { documentaryLedgerScopeFor, documentaryScopeInput } from "./long-form/script-jobs";
import { documentarySupplyScope } from "@/lib/supply/anthropic";

type Row = Record<string, unknown>;
const U = "11111111-1111-4111-8111-111111111111", OTHER = "22222222-2222-4222-8222-222222222222";
const OLD = "2026-12-01T00:00:00Z"; // more than WRITER_QUIET_HOURS before any test clock
const uuid = (n: number) => `${String(n).padStart(8, "0")}-0000-4000-8000-000000000000`;

function fakeDb(seed: { jobs?: Row[]; requests?: Row[]; ops?: Row[]; files?: string[]; budgets?: string[]; costs?: Row[]; listFails?: boolean }) {
  const tables: Record<string, Row[]> = { documentary_script_jobs: seed.jobs ?? [], video_requests: seed.requests ?? [], pi_paid_operations: seed.ops ?? [], generation_costs: seed.costs ?? [] };
  const files = new Set(seed.files ?? []);
  const budgets = new Set(seed.budgets ?? []);   // job ids bound by a recovery budget (FK on delete restrict)
  const removedPaths: string[] = [];
  const hooks: { afterUpdate?: (table: string) => void; afterDelete?: (table: string) => void } = {};
  let seq = 100;
  function query(table: string) {
    const filters: ((r: Row) => boolean)[] = [];
    let op: "select" | "delete" | "upsert" | "update" | "insert" = "select", payload: Row | null = null, limit = Infinity;
    let orderBy: { k: string; asc: boolean } | null = null;
    const run = () => {
      const rows = tables[table];
      if (op === "insert") { rows.push({ ...payload }); return { data: null, error: null }; }
      if (op === "update") {
        const hit = rows.filter(r => filters.every(f => f(r)));
        for (const r of hit) Object.assign(r, payload);
        hooks.afterUpdate?.(table);
        return { data: hit.map(r => ({ id: r.id })), error: null };
      }
      if (op === "upsert") {
        const dup = rows.find(r => r.user_id === payload!.user_id && r.input_hash === payload!.input_hash);
        if (!dup) rows.push({ id: uuid(seq++), status: "queued", stage: "En cola", updated_at: "2026-12-09T20:00:00Z", ...payload });
        return { data: null, error: null };
      }
      const matched = rows.filter(r => filters.every(f => f(r)));
      if (orderBy) { const { k, asc } = orderBy; matched.sort((a, b) => String(a[k] ?? "").localeCompare(String(b[k] ?? "")) * (asc ? 1 : -1)); }
      const hit = matched.slice(0, limit);
      if (op === "delete") {
        if (table === "documentary_script_jobs" && hit.some(r => budgets.has(r.id as string))) return { data: null, error: { code: "23503" } };
        tables[table] = rows.filter(r => !hit.includes(r));
        // Same as the real FK: generation_costs.request_id references video_requests ON DELETE CASCADE.
        if (table === "video_requests") tables.generation_costs = tables.generation_costs.filter(c => !hit.some(r => r.id === c.request_id));
        hooks.afterDelete?.(table);
      }
      return { data: hit.map(r => ({ ...r })), error: null };
    };
    const q = {
      select: () => q, eq: (k: string, v: unknown) => (filters.push(r => {
        if (!k.includes("->>")) return r[k] === v;
        const [col, key] = k.split("->>"); return String(((r[col] ?? {}) as Row)[key] ?? "") === v;
      }), q),
      update: (p: Row) => (op = "update", payload = p, q), insert: (p: Row) => (op = "insert", payload = p, q), is: (k: string, v: unknown) => (filters.push(r => (r[k] ?? null) === v), q),
      in: (k: string, vs: unknown[]) => (filters.push(r => vs.includes(r[k])), q), limit: (n: number) => (limit = n, q),
      order: (k: string, o?: { ascending?: boolean }) => (orderBy = { k, asc: o?.ascending !== false }, q),
      delete: () => (op = "delete", q), upsert: (p: Row) => (op = "upsert", payload = p, q),
      maybeSingle: async () => { const r = run(); return { data: (r.data as Row[] | null)?.[0] ?? null, error: r.error }; },
      single: async () => { const r = run(); return { data: (r.data as Row[] | null)?.[0] ?? null, error: r.error }; },
      then: (res: (v: unknown) => unknown, rej?: (e: unknown) => unknown) => Promise.resolve(run()).then(res, rej),
    };
    return q;
  }
  const storage = { from: () => ({
    list: async (dir: string, opts?: { offset?: number }) => {
      if (seed.listFails) return { data: null, error: { message: "storage down" } };
      if ((opts?.offset ?? 0) > 0) return { data: [], error: null };
      const names = new Map<string, boolean>();
      for (const f of files) if (f.startsWith(`${dir}/`)) { const rest = f.slice(dir.length + 1); const [head, ...tail] = rest.split("/"); names.set(head, tail.length > 0 || names.get(head) === true); }
      return { data: [...names].map(([name, folder]) => ({ name, id: folder ? null : `id-${name}` })), error: null };
    },
    remove: async (paths: string[]) => { for (const p of paths) { files.delete(p); removedPaths.push(p); } return { data: null, error: null }; },
  }) };
  return { service: { from: query, storage } as unknown as SupabaseClient, tables, files, removedPaths, hooks };
}

const fields = { topic: "El pozo de Nazca", durationMinutes: "30", sources: "", openQuestions: "", language: "es" as const };
const input = { fields, creativeHistory: [], recoverLegacyOperator: false, referenceContract: "catalog-v1" as const, writerContract: "fragments-v1" as const };
const job = (id: string, status: string, extra: Row = {}): Row => ({ id, user_id: U, status, updated_at: "2026-12-09T17:16:00Z", input, topic: fields.topic, input_hash: `h-${id}`, ...extra });
const scope = documentaryLedgerScopeFor({ user_id: U, input })!;

test("eliminar un guion fallido: se borra la fila y nada más (ni registro de gasto ni respuestas pagadas)", async () => {
  const db = fakeDb({ jobs: [job(uuid(1), "failed")], ops: [{ project_id: scope, status: "COMMITTED", idempotency_key: "k" }], files: [`${scope}/paid/k.json`] });
  const [r] = await deleteScriptJobs(U, [uuid(1)], db.service);
  assert.equal(r.outcome, "deleted");
  assert.equal(db.tables.documentary_script_jobs.length, 0);
  assert.equal(db.tables.pi_paid_operations.length, 1, "el registro de gasto no se toca");
  assert.equal(db.files.size, 1, "las respuestas pagadas guardadas no se tocan");
});

test("no se elimina: en curso, terminado, de otra cuenta, con cobro sin cerrar o con presupuesto de recuperación", async () => {
  const db = fakeDb({
    jobs: [job(uuid(1), "running"), job(uuid(2), "completed"), { ...job(uuid(3), "failed"), user_id: OTHER }, job(uuid(4), "failed"), job(uuid(5), "failed", { input: { ...input, fields: { ...fields, topic: "Otro tema" } } })],
    ops: [{ project_id: scope, status: "SUBMITTED", idempotency_key: "k1" }],
    budgets: [uuid(5)],
  });
  const res = await deleteScriptJobs(U, [uuid(1), uuid(2), uuid(3), uuid(4), uuid(5)], db.service);
  assert.deepEqual(res.map(r => r.reason), [LIBRARY_MESSAGES.running, LIBRARY_MESSAGES.completed, LIBRARY_MESSAGES.notFound, LIBRARY_MESSAGES.openCharge, LIBRARY_MESSAGES.budgetBound]);
  assert.equal(db.tables.documentary_script_jobs.length, 5, "nada se borró");
});

test("compare-and-set: si la fila cambió entre la lectura y el borrado (otra pestaña, un trabajador), no se borra", async () => {
  const db = fakeDb({ jobs: [job(uuid(1), "failed")] });
  const realFrom = db.service.from.bind(db.service);
  let reads = 0;
  (db.service as unknown as { from: (t: string) => unknown }).from = (t: string) => {
    const q = realFrom(t) as unknown as { maybeSingle: () => Promise<{ data: Row | null }> };
    const orig = q.maybeSingle;
    q.maybeSingle = async () => { const r = await orig(); if (t === "documentary_script_jobs" && reads++ === 0) db.tables.documentary_script_jobs[0].updated_at = "2026-12-09T21:00:00Z"; return r; };
    return q;
  };
  const [r] = await deleteScriptJobs(U, [uuid(1)], db.service);
  assert.equal(r.reason, LIBRARY_MESSAGES.changed);
  assert.equal(db.tables.documentary_script_jobs.length, 1);
});

test("eliminar varios: cada uno se decide por separado; límite de 50 por envío; duplicados una sola vez", async () => {
  const db = fakeDb({ jobs: [job(uuid(1), "failed"), job(uuid(2), "queued"), job(uuid(3), "running")] });
  const res = await deleteScriptJobs(U, [uuid(1), uuid(1), uuid(2), uuid(3)], db.service);
  assert.deepEqual(res.map(r => r.outcome), ["deleted", "deleted", "refused"]);
  assert.deepEqual(db.tables.documentary_script_jobs.map(r => r.id), [uuid(3)]);
  const many = Array.from({ length: 80 }, (_, i) => uuid(1000 + i));
  assert.equal((await deleteScriptJobs(U, many, fakeDb({}).service)).length, 50);
});

test("solicitud fallida: se borra la fila y SOLO su prefijo propio; nunca paid/, nunca recursos compartidos", async () => {
  const id = uuid(7);
  const db = fakeDb({
    requests: [{ id, user_id: U, status: "failed", video_path: null, render_attempts: 2, created_at: OLD }],
    files: [`${id}/state/output.json`, `${id}/assets/s1.image.png`, `${id}/attempt-2/x.json`, `${id}/paid/k.json`, `long-form/${id}/ai-video/s1.mp4`, `${uuid(8)}/assets/s1.png`, "tts-cache/abc.mp3"],
  });
  const [r] = await deleteVideoRequests(U, [id], db.service);
  assert.equal(r.outcome, "deleted");
  assert.equal(r.removedFiles, 3);
  assert.deepEqual([...db.files].sort(), [`${id}/paid/k.json`, `${uuid(8)}/assets/s1.png`, `long-form/${id}/ai-video/s1.mp4`, "tts-cache/abc.mp3"].sort());
  assert.equal(db.tables.video_requests.length, 0);
});

test("solicitudes que nunca se eliminan: terminadas, en proceso, con video, con final.mp4 o con cobro abierto", async () => {
  const ids = [uuid(1), uuid(2), uuid(3), uuid(4), uuid(5)];
  const db = fakeDb({
    requests: [
      { id: ids[0], user_id: U, status: "completed", video_path: `${ids[0]}/output/final.mp4`, render_attempts: 1, created_at: OLD },
      { id: ids[1], user_id: U, status: "processing", video_path: null, render_attempts: 1, created_at: OLD },
      { id: ids[2], user_id: U, status: "failed", video_path: `${ids[2]}/final.mp4`, render_attempts: 1, created_at: OLD },
      { id: ids[3], user_id: U, status: "failed", video_path: null, render_attempts: 1, created_at: OLD },
      { id: ids[4], user_id: U, status: "failed", video_path: null, render_attempts: 1, created_at: OLD },
    ],
    files: [`${ids[3]}/output/final.mp4`],
    ops: [{ project_id: ids[4], status: "RECONCILIATION_REQUIRED", idempotency_key: "k" }],
  });
  const res = await deleteVideoRequests(U, ids, db.service);
  assert.deepEqual(res.map(r => r.reason), [LIBRARY_MESSAGES.completed, LIBRARY_MESSAGES.running, LIBRARY_MESSAGES.completed, LIBRARY_MESSAGES.hasVideo, LIBRARY_MESSAGES.openCharge]);
  assert.equal(db.tables.video_requests.length, 5);
  assert.equal(db.removedPaths.length, 0);
});

test("rutas protegidas: fuera del prefijo, paid/ y cualquier final.mp4", () => {
  const id = uuid(9);
  for (const p of [`${uuid(8)}/x.json`, `${id}/paid/k.json`, `${id}/output/final.mp4`, `${id}/final.mp4`, `long-form/${id}/a.mp4`, `${id}`]) assert.equal(isProtectedPath(id, p), true, p);
  for (const p of [`${id}/state/output.json`, `${id}/assets/a.png`]) assert.equal(isProtectedPath(id, p), false, p);
});

test("empezar desde cero: trabajo nuevo con proyecto de gasto NUEVO, sin heredar reintentos ni estado; el fallido se quita", async () => {
  const old = job(uuid(1), "failed", { retry_count: 3, editorial_rounds: 2, resubmit_allowance: 2, failure_kind: "technical", stage: "Revisando el guion", error_message: "x" });
  const db = fakeDb({ jobs: [old], ops: [{ project_id: scope, status: "COMMITTED", idempotency_key: "k" }] });
  const r = await startFreshScriptJob(U, uuid(1), db.service);
  assert.equal(r.outcome, "created");
  if (r.outcome !== "created") return;
  assert.equal(r.previous.outcome, "deleted");
  const [created] = db.tables.documentary_script_jobs;
  assert.equal(created.id, r.id);
  assert.equal(created.status, "queued");
  for (const k of ["retry_count", "editorial_rounds", "resubmit_allowance", "failure_kind", "error_message"]) assert.equal(created[k], undefined, `${k} no se hereda`);
  const newScope = documentaryLedgerScopeFor(created as { user_id: string; input: unknown })!;
  assert.notEqual(newScope, scope, "ninguna respuesta guardada del intento fallido se puede reutilizar");
  assert.deepEqual((created.input as { fields: unknown }).fields, fields, "los mismos datos del pedido");
  assert.equal(db.tables.pi_paid_operations.length, 1, "el registro de gasto del intento fallido se conserva");
});

test("empezar desde cero dos veces sobre la misma versión (doble clic) crea UN solo trabajo", async () => {
  const db = fakeDb({ jobs: [job(uuid(1), "failed")], budgets: [uuid(1)] }); // the old one cannot be deleted (recovery budget)
  const a = await startFreshScriptJob(U, uuid(1), db.service), b = await startFreshScriptJob(U, uuid(1), db.service);
  assert.ok(a.outcome === "created" && b.outcome === "created");
  if (a.outcome === "created" && b.outcome === "created") {
    assert.equal(a.id, b.id);
    assert.equal(a.previous.reason, LIBRARY_MESSAGES.budgetBound, "el fallido que no se puede borrar se conserva y se dice por qué");
  }
  assert.equal(db.tables.documentary_script_jobs.length, 2);
  assert.equal(freshStartSalt({ id: "a", updated_at: "1" }), freshStartSalt({ id: "a", updated_at: "1" }));
  assert.notEqual(freshStartSalt({ id: "a", updated_at: "1" }), freshStartSalt({ id: "a", updated_at: "2" }));
});

test("revisión independiente: empezar desde cero con un cobro abierto del intento fallido se rechaza (no pagar dos veces)", async () => {
  const db = fakeDb({ jobs: [job(uuid(1), "failed")], ops: [{ project_id: scope, status: "SUBMITTED", idempotency_key: "k" }] });
  assert.deepEqual(await startFreshScriptJob(U, uuid(1), db.service), { outcome: "refused", reason: LIBRARY_MESSAGES.openCharge });
  assert.equal(db.tables.documentary_script_jobs.length, 1, "ningún trabajo nuevo");
});

test("revisión independiente: empezar desde cero no reutiliza el fondo heredado del operador", async () => {
  const db = fakeDb({ jobs: [job(uuid(1), "failed", { input: { ...input, recoverLegacyOperator: true } })] });
  const r = await startFreshScriptJob(U, uuid(1), db.service);
  assert.equal(r.outcome, "created");
  const created = db.tables.documentary_script_jobs.find(j => j.id !== uuid(1)) ?? db.tables.documentary_script_jobs[0];
  assert.equal((created.input as { recoverLegacyOperator: boolean }).recoverLegacyOperator, false);
});

test("revisión independiente: script_ready (guion aprobado y pagado) nunca se elimina", async () => {
  const id = uuid(7);
  const db = fakeDb({ requests: [{ id, user_id: U, status: "script_ready", video_path: null, render_attempts: 0, created_at: OLD }] });
  const [r] = await deleteVideoRequests(U, [id], db.service);
  assert.equal(r.reason, LIBRARY_MESSAGES.completed);
  assert.equal(db.tables.video_requests.length, 1);
  assert.equal(requestLibraryActions({ status: "script_ready", video_path: null }).deletable, false);
});

test("revisión independiente: con costos registrados, almacenamiento ilegible o estado no verificable no se elimina nada", async () => {
  const a = uuid(7), b = uuid(8);
  const withCost = fakeDb({ requests: [{ id: a, user_id: U, status: "failed", video_path: null, render_attempts: 1, created_at: OLD }], costs: [{ request_id: a, estimated_cost_usd: 0.42 }], files: [`${a}/state/x.json`] });
  assert.equal((await deleteVideoRequests(U, [a], withCost.service))[0].reason, LIBRARY_MESSAGES.costRecord);
  assert.equal(withCost.files.size, 1);
  const zeroCost = fakeDb({ requests: [{ id: a, user_id: U, status: "failed", video_path: null, render_attempts: 1, created_at: OLD }], costs: [{ request_id: a, estimated_cost_usd: 0 }] });
  assert.equal((await deleteVideoRequests(U, [a], zeroCost.service))[0].outcome, "deleted");
  const noList = fakeDb({ requests: [{ id: b, user_id: U, status: "failed", video_path: null, render_attempts: 1, created_at: OLD }], listFails: true });
  assert.equal((await deleteVideoRequests(U, [b], noList.service))[0].reason, LIBRARY_MESSAGES.unverifiable);
  assert.equal(noList.tables.video_requests.length, 1, "sin poder descartar un final.mp4 no se borra la fila");
  const badInput = fakeDb({ jobs: [job(uuid(3), "failed", { input: { fields: { topic: "" } } })] });
  assert.equal((await deleteScriptJobs(U, [uuid(3)], badInput.service))[0].reason, LIBRARY_MESSAGES.unverifiable);
});

test("empezar desde cero solo sobre un guion fallido y propio", async () => {
  const db = fakeDb({ jobs: [job(uuid(1), "running"), { ...job(uuid(2), "failed"), user_id: OTHER }] });
  assert.deepEqual(await startFreshScriptJob(U, uuid(1), db.service), { outcome: "refused", reason: LIBRARY_MESSAGES.freshNotFailed });
  assert.deepEqual(await startFreshScriptJob(U, uuid(2), db.service), { outcome: "refused", reason: LIBRARY_MESSAGES.notFound });
});

test("los trabajos existentes conservan EXACTAMENTE su proyecto de gasto (sin sal, nada cambia: reintentar sigue reutilizando)", () => {
  const before = documentarySupplyScope(U, documentaryScopeInput(input, fields), false).projectId;
  assert.equal(scope, before);
  assert.equal(JSON.stringify(documentaryScopeInput(input, fields)).includes("freshStart"), false);
});

test("mensajes claros: solo conteos y mensajes fijos (nunca texto libre de la URL)", () => {
  const q = new URLSearchParams(libraryResultQuery([{ id: "a", outcome: "deleted" }, { id: "b", outcome: "refused", reason: LIBRARY_MESSAGES.openCharge }]));
  const n = libraryNotice(Object.fromEntries(q));
  assert.equal(n?.tone, "warning");
  assert.match(n!.text, /Se eliminó 1 proyecto\. 1 no se eliminó: Tiene un cobro del proveedor sin cerrar/);
  assert.equal(libraryNotice({ library: "done", deleted: "0", refused: "1", reason: "<script>alert(1)</script>" })?.text, "1 no se eliminó.");
  assert.equal(libraryNotice({ library: "done", deleted: "2", refused: "0" })?.tone, "success");
  assert.match(libraryNotice({ fresh: "1" })!.text, /no reutiliza nada del intento que falló.*se eliminó/);
  const kept = libraryNotice({ fresh: "2", reason: "budgetBound" })!.text;
  assert.match(kept, /sigue en tu biblioteca.*presupuesto de recuperación/, "no afirma que se eliminó cuando no fue así");
  assert.equal(/se eliminó/.test(kept), false);
  assert.equal(libraryNotice({}), null);
});

test("la interfaz ofrece cada acción solo donde el servidor la aceptaría", () => {
  assert.deepEqual(["failed", "queued", "running", "completed"].map(s => scriptJobLibraryActions({ status: s }).deletable), [true, true, false, false]);
  assert.deepEqual(["failed", "queued", "running", "completed"].map(s => scriptJobLibraryActions({ status: s }).freshStart), [true, false, false, false]);
  assert.equal(requestLibraryActions({ status: "completed", video_path: "x/final.mp4" }).deletable, false);
  assert.equal(requestLibraryActions({ status: "failed", video_path: "x/final.mp4" }).deletable, false);
  assert.equal(requestLibraryActions({ status: "processing", video_path: null }).deletable, false);
  assert.equal(requestLibraryActions({ status: "failed", video_path: null }).deletable, true);
  assert.equal(requestLibraryActions({ status: "pending", video_path: null }).deletable, true);
});

test("cada fallo dice qué hacer: con reintentos, y cuando se agotaron", async () => {
  const { scriptJobNextStep } = await import("./library-view");
  assert.match(scriptJobNextStep({ status: "failed" }, "Reintentar (reutiliza lo ya guardado)")!, /continúa desde lo guardado sin volver a pagar.*Empezar desde cero.*Eliminar/);
  assert.match(scriptJobNextStep({ status: "failed" }, null)!, /Se agotaron los reintentos.*Empezar desde cero/);
  assert.equal(scriptJobNextStep({ status: "running" }, null), null);
});

test("auditoría Codex A1: si otra pestaña reanuda el original entre la comprobación y la creación, NO se crea un trabajo nuevo", async () => {
  const db = fakeDb({ jobs: [job(uuid(1), "failed", { retry_count: 1 })] });
  // Interleaving: right after startFresh reads the row, another tab's «Reintentar» requeues it (new updated_at).
  const realFrom = db.service.from.bind(db.service);
  let reads = 0;
  (db.service as unknown as { from: (t: string) => unknown }).from = (t: string) => {
    const q = realFrom(t) as unknown as { maybeSingle: () => Promise<{ data: Row | null }> };
    const orig = q.maybeSingle;
    q.maybeSingle = async () => { const r = await orig(); if (t === "documentary_script_jobs" && r.data?.id === uuid(1) && reads++ === 0) Object.assign(db.tables.documentary_script_jobs[0], { status: "queued", updated_at: "2026-12-09T21:00:00Z" }); return r; };
    return q;
  };
  const r = await startFreshScriptJob(U, uuid(1), db.service);
  assert.deepEqual(r, { outcome: "refused", reason: LIBRARY_MESSAGES.changed });
  assert.equal(db.tables.documentary_script_jobs.length, 1, "un solo trabajo: el reanudado");
  assert.equal(db.tables.documentary_script_jobs[0].status, "queued");
});

test("auditoría Codex A1: con la cerca puesta, el original ya no admite «Reintentar» ni otra ronda", async () => {
  const { retryPatch } = await import("./long-form/script-jobs");
  const db = fakeDb({ jobs: [job(uuid(1), "failed", { retry_count: 0, editorial_rounds: 0, resubmit_allowance: 0, failure_kind: "technical" })], budgets: [uuid(1)] });
  const r = await startFreshScriptJob(U, uuid(1), db.service);
  assert.equal(r.outcome, "created");
  const original = db.tables.documentary_script_jobs.find(j => j.id === uuid(1))!;
  assert.match(String(original.error_code), /^fresh-/);
  for (const kind of ["technical", "editorial", "interrupted"]) assert.equal(retryPatch({ retry_count: Number(original.retry_count), editorial_rounds: Number(original.editorial_rounds), resubmit_allowance: Number(original.resubmit_allowance), status: "failed", failure_kind: kind }), null, kind);
});

test("auditoría Codex A1: un cobro que aparece justo antes de la cerca retira la cerca y no crea nada", async () => {
  const db = fakeDb({ jobs: [job(uuid(1), "failed", { retry_count: 1, error_code: "abc12345" })] });
  db.hooks.afterUpdate = (t) => { if (t === "documentary_script_jobs" && !db.tables.pi_paid_operations.length) db.tables.pi_paid_operations.push({ project_id: scope, status: "SUBMITTED", idempotency_key: "late" }); };
  const r = await startFreshScriptJob(U, uuid(1), db.service);
  assert.deepEqual(r, { outcome: "refused", reason: LIBRARY_MESSAGES.openCharge });
  assert.equal(db.tables.documentary_script_jobs.length, 1);
  const original = db.tables.documentary_script_jobs[0];
  assert.equal(original.retry_count, 1, "cerca retirada: contadores originales");
  assert.equal(original.error_code, "abc12345");
});

test("empezar desde cero repetido después de completarse devuelve el MISMO trabajo nuevo e informa que el original ya se quitó", async () => {
  const db = fakeDb({ jobs: [job(uuid(1), "failed")] });
  const a = await startFreshScriptJob(U, uuid(1), db.service);
  const b = await startFreshScriptJob(U, uuid(1), db.service);
  assert.ok(a.outcome === "created" && b.outcome === "created");
  if (a.outcome === "created" && b.outcome === "created") { assert.equal(a.id, b.id); assert.equal(b.previous.outcome, "deleted"); }
  assert.equal(db.tables.documentary_script_jobs.length, 1);
  assert.equal((db.tables.documentary_script_jobs[0].input as { freshStartOf?: string }).freshStartOf, uuid(1));
  assert.equal(JSON.stringify(documentaryScopeInput(db.tables.documentary_script_jobs[0].input as never, fields)).includes(uuid(1)), false, "freshStartOf no entra en el proyecto de gasto");
});

test("auditoría Codex A2: un cobro que aparece entre la comprobación y el borrado restaura la fila exacta y no toca archivos", async () => {
  const id = uuid(7);
  const original = { id, user_id: U, status: "failed", video_path: null, render_attempts: 2, created_at: OLD, topic: "t" };
  const db = fakeDb({ requests: [{ ...original }], costs: [{ request_id: id, estimated_cost_usd: 0, script_calls: 1 }], files: [`${id}/state/output.json`, `${id}/assets/a.png`] });
  db.hooks.afterDelete = (t) => { if (t === "video_requests") db.tables.pi_paid_operations.push({ project_id: id, status: "SUBMITTED", idempotency_key: "zombie" }); };
  const [r] = await deleteVideoRequests(U, [id], db.service);
  assert.equal(r.outcome, "refused"); assert.equal(r.reason, LIBRARY_MESSAGES.openCharge);
  assert.deepEqual(db.tables.video_requests, [original], "fila restaurada idéntica");
  assert.equal(db.tables.generation_costs.length, 1, "su fila de costos también");
  assert.equal(db.files.size, 2); assert.equal(db.removedPaths.length, 0, "ningún archivo borrado");
});

test("auditoría Codex A2 (todos los escritores): con actividad reciente de la fila o del registro de gasto, no se borra nada", async () => {
  const { WRITER_QUIET_HOURS } = await import("./library-actions");
  const NOW = Date.parse("2026-12-09T23:00:00Z"), h = (n: number) => new Date(NOW - n * 3600_000).toISOString();
  const ids = [uuid(1), uuid(2), uuid(3), uuid(4), uuid(5)];
  const db = fakeDb({
    requests: [
      { id: ids[0], user_id: U, status: "failed", video_path: null, render_attempts: 1, created_at: h(2) },                    // recién creada
      { id: ids[1], user_id: U, status: "failed", video_path: null, render_attempts: 1, created_at: h(100), render_started_at: h(30) }, // render hace 30 h
      { id: ids[2], user_id: U, status: "failed", video_path: null, render_attempts: 1, created_at: h(100) },                  // cobro cerrado hace 10 h
      { id: ids[3], user_id: U, status: "failed", video_path: null, render_attempts: 1 },                                      // sin fecha: no verificable
      { id: ids[4], user_id: U, status: "failed", video_path: null, render_attempts: 1, created_at: h(100), render_started_at: h(WRITER_QUIET_HOURS + 1) },
    ],
    ops: [{ project_id: ids[2], status: "COMMITTED", idempotency_key: "k", created_at: h(10), updated_at: h(10) }],
  });
  const res = await deleteVideoRequests(U, ids, db.service, NOW);
  assert.deepEqual(res.map(r => r.reason ?? r.outcome), [LIBRARY_MESSAGES.recentActivity, LIBRARY_MESSAGES.recentActivity, LIBRARY_MESSAGES.recentActivity, LIBRARY_MESSAGES.unverifiable, "deleted"]);
  assert.equal(requestLibraryActions({ status: "failed", video_path: null, created_at: h(2) }, NOW).deletable, false, "la interfaz tampoco lo ofrece");
  assert.equal(requestLibraryActions({ status: "failed", video_path: null, created_at: h(100), render_started_at: h(WRITER_QUIET_HOURS + 1) }, NOW).deletable, true);
});

test("auditoría Codex A2: el plazo cubre la vida máxima de TODO escritor (workflows y funciones reales del repositorio)", async () => {
  const { WRITER_QUIET_HOURS } = await import("./library-actions");
  const { readdirSync, readFileSync } = await import("node:fs");
  // GitHub-hosted runners: a job runs at most 360 min and a queued job is cancelled after 24 h.
  const GITHUB_JOB_MAX_MIN = 360, GITHUB_QUEUE_MAX_MIN = 24 * 60;
  for (const f of readdirSync(".github/workflows").filter(n => n.endsWith(".yml"))) {
    const y = readFileSync(`.github/workflows/${f}`, "utf8");
    if (!/repository_dispatch/.test(y)) continue;
    for (const m of y.matchAll(/timeout-minutes:\s*(\d+)/g)) assert.ok(Number(m[1]) <= GITHUB_JOB_MAX_MIN, `${f}: ${m[1]} min`);
    for (const m of y.matchAll(/timeout-minutes:\s*\$\{\{([^}]*)\}\}/g)) for (const n of m[1].match(/\b\d{2,}\b/g) ?? []) assert.ok(Number(n) <= GITHUB_JOB_MAX_MIN, `${f}: ${n} min`);
  }
  assert.ok(WRITER_QUIET_HOURS * 60 >= GITHUB_QUEUE_MAX_MIN + GITHUB_JOB_MAX_MIN, "cola máxima + ejecución máxima");
  const walk = (d: string): string[] => readdirSync(d, { withFileTypes: true }).flatMap(e => e.isDirectory() ? walk(`${d}/${e.name}`) : [`${d}/${e.name}`]);
  for (const f of walk("src/app").filter(n => /route\.ts$|page\.tsx$/.test(n))) {
    const m = readFileSync(f, "utf8").match(/export const maxDuration\s*=\s*(\d+)/);
    if (m) assert.ok(Number(m[1]) <= 800, `${f}: maxDuration ${m[1]} s (Vercel ≤ 800 s)`);
  }
});
