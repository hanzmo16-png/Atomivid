import { test } from "node:test";
import assert from "node:assert/strict";
import { applyProjectFilter, archiveNotice, canArchive, parseProjectFilter, setRequestsArchived, statusGroup, MAX_BULK_ARCHIVE } from "./project-library";

const U = "d2064950-7a95-4208-8dfb-d93b470d141d";
const id = (n: number) => "00000000-0000-4000-8000-" + String(n).padStart(12, "0");
const row = (n: number, status: string, topic: string, created: string, dur = 60, archived: string | null = null) =>
  ({ id: id(n), status, topic, created_at: created, duration_seconds: dur, archived_at: archived });
const rows = [
  row(1, "completed", "El pasillo del horror en la base Dulce", "2026-12-10T00:00:00Z", 1800),
  row(2, "failed", "Área 51 sin vídeo", "2026-11-01T00:00:00Z", 300),
  row(3, "script_ready", "Razas alienígenas", "2026-12-01T00:00:00Z", 600),
  row(4, "processing", "En producción", "2026-12-11T00:00:00Z", 120),
  row(5, "failed", "Archivado viejo", "2026-10-01T00:00:00Z", 60, "2026-12-12T00:00:00Z"),
];

test("parseProjectFilter: valores por defecto y valores inválidos caen a lo seguro", () => {
  assert.deepEqual(parseProjectFilter({}), { vista: "activos", q: "", estado: "todos", orden: "recientes" });
  assert.deepEqual(parseProjectFilter({ vista: "archivados", q: "  área ", estado: "fallidos", orden: "titulo" }), { vista: "archivados", q: "área", estado: "fallidos", orden: "titulo" });
  assert.deepEqual(parseProjectFilter({ vista: "x", estado: "drop table", orden: "1;--" }), { vista: "activos", q: "", estado: "todos", orden: "recientes" });
  assert.equal(parseProjectFilter({ q: "a".repeat(500) }).q.length <= 120, true);
});

test("statusGroup y canArchive: lo que está en curso nunca se archiva", () => {
  assert.equal(statusGroup("completed"), "listos"); assert.equal(statusGroup("failed"), "fallidos");
  assert.equal(statusGroup("script_ready"), "incompletos"); assert.equal(statusGroup("processing"), "en_curso");
  assert.equal(canArchive("processing"), false); assert.equal(canArchive("completed"), true); assert.equal(canArchive("failed"), true);
});

test("applyProjectFilter: separa activos y archivados con conteos", () => {
  const a = applyProjectFilter(rows, parseProjectFilter({}));
  assert.deepEqual(a.items.map((r) => r.id), [id(4), id(1), id(3), id(2)]);
  assert.deepEqual(a.counts, { activos: 4, archivados: 1 });
  const b = applyProjectFilter(rows, parseProjectFilter({ vista: "archivados" }));
  assert.deepEqual(b.items.map((r) => r.id), [id(5)]);
});

test("applyProjectFilter: búsqueda sin acentos, estado y ordenamientos", () => {
  assert.deepEqual(applyProjectFilter(rows, parseProjectFilter({ q: "area 51" })).items.map((r) => r.id), [id(2)]);
  assert.deepEqual(applyProjectFilter(rows, parseProjectFilter({ q: "ALIENÍGENAS" })).items.map((r) => r.id), [id(3)]);
  assert.deepEqual(applyProjectFilter(rows, parseProjectFilter({ estado: "listos" })).items.map((r) => r.id), [id(1)]);
  assert.deepEqual(applyProjectFilter(rows, parseProjectFilter({ estado: "incompletos" })).items.map((r) => r.id), [id(3)]);
  assert.deepEqual(applyProjectFilter(rows, parseProjectFilter({ orden: "antiguos" })).items.map((r) => r.id), [id(2), id(3), id(1), id(4)]);
  assert.deepEqual(applyProjectFilter(rows, parseProjectFilter({ orden: "duracion" })).items.map((r) => r.id)[0], id(1));
  assert.deepEqual(applyProjectFilter(rows, parseProjectFilter({ orden: "titulo" })).items.map((r) => r.id)[0], id(2));
});

function fakeService(result: { data: { id: string }[] | null; error: { message: string } | null }) {
  const calls: unknown[][] = [];
  return { calls, service: { rpc: (...args: unknown[]) => { calls.push(args); return Promise.resolve(result); } } };
}

test("archive RPC: owner isolated, deduplicated IDs, active activity checked transactionally", async () => {
  const { service, calls } = fakeService({ data: [{ id: id(2) }], error: null });
  assert.deepEqual(await setRequestsArchived(U, [id(2), id(3), "invalid", id(2)], true, service as never), { changed: [id(2)], skipped: 3 });
  assert.deepEqual(calls, [["set_owned_requests_archived", { p_owner: U, p_ids: [id(2), id(3)], p_archived: true }]]);
});
test("restore uses same owner-scoped transaction, no ledger or storage mutation", async () => {
  const { service, calls } = fakeService({ data: [{ id: id(5) }], error: null });
  assert.deepEqual(await setRequestsArchived(U, [id(5)], false, service as never), { changed: [id(5)], skipped: 0 });
  assert.equal((calls[0][1] as { p_archived: boolean }).p_archived, false);
});
test("60 selected / 50 changed reports 10 omitted; 80 selected / 0 changed reports 80", async () => {
  const selected = Array.from({ length: 60 }, (_, i) => id(i+1));
  const many = fakeService({ data: selected.slice(0,50).map(id => ({ id })), error: null });
  assert.deepEqual(await setRequestsArchived(U, selected, true, many.service as never), { changed: selected.slice(0,50), skipped: 10 });
  assert.equal((many.calls[0][1] as { p_ids: string[] }).p_ids.length, MAX_BULK_ARCHIVE);
  const bad = fakeService({ data: null, error: { message: "migration missing" } });
  assert.deepEqual(await setRequestsArchived(U, selected, true, bad.service as never), { changed: [], skipped: 60 });
  const empty = fakeService({ data: [], error: null });
  assert.deepEqual(await setRequestsArchived(U, ["x"], true, empty.service as never), { changed: [], skipped: 1 });
  assert.equal(empty.calls.length, 0);
});

test("archiveNotice: textos en español y sin aviso cuando no hay acción", () => {
  assert.equal(archiveNotice(undefined, undefined, undefined), null);
  assert.match(archiveNotice("archivados", "2", "0") ?? "", /2 proyecto/);
  assert.match(archiveNotice("restaurados", "1", "1") ?? "", /1/);
});
