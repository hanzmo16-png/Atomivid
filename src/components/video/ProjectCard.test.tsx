import { test } from "node:test";
import assert from "node:assert/strict";
import { renderToStaticMarkup } from "react-dom/server";
import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime";
import { ProjectCard } from "./ProjectCard";
const base = { id: "00000000-0000-4000-8000-000000000001", topic: "El pasillo del horror", status: "completed", created_at: "2026-12-10T00:00:00Z", duration_seconds: 1800, aspect_ratio: "16:9", mode: "long_form" } as never;
test("tarjeta compacta: miniatura, título, duración, fecha, estado, reproducir, descargar y menú", () => {
  const html = renderToStaticMarkup(<ProjectCard request={base} videoUrl="https://x.test/v.mp4?token=1" archived={false} deletable={false} deleteConfirm="" back="" />);
  for (const s of ["El pasillo del horror", "30 min", "2026", "project-play", "project-download", "project-actions", "project-archive", "/dashboard/videos/00000000-0000-4000-8000-000000000001", "<video"]) assert.ok(html.includes(s), s);
  assert.ok(!html.includes("Eliminar"), "lo terminado no ofrece eliminar");
});
test("archivado ofrece restaurar; fallido sin vídeo no ofrece reproducir/descargar pero sí eliminar", () => {
  const html = renderToStaticMarkup(<ProjectCard request={{ ...(base as object), status: "failed" } as never} videoUrl={null} archived deletable deleteConfirm="¿Eliminar?" back="vista=archivados" />);
  assert.ok(html.includes("project-unarchive")); assert.ok(!html.includes("project-play")); assert.ok(!html.includes("project-download")); assert.ok(html.includes("Eliminar"));
});
test("lo que está en curso no se puede seleccionar para archivar", () => {
  const html = renderToStaticMarkup(<ProjectCard request={{ ...(base as object), status: "processing" } as never} videoUrl={null} archived={false} deletable={false} deleteConfirm="" back="" />);
  assert.ok(/<input[^>]*disabled/.test(html)); assert.ok(!html.includes("project-archive"));
});

test("pending compact card preserves real script action; archived card cannot start generation", () => {
  const req = { ...(base as object), status: "pending", mode: "visual", script_json: null } as never;
  const props = { request: req, videoUrl: null, deletable: false, deleteConfirm: "", back: "" };
  const router = { push() {}, replace() {}, refresh() {}, back() {}, forward() {}, prefetch() {} } as never;
  assert.match(renderToStaticMarkup(<AppRouterContext.Provider value={router}><ProjectCard {...props} archived={false} /></AppRouterContext.Provider>), /Generar guion/);
  assert.doesNotMatch(renderToStaticMarkup(<ProjectCard {...props} archived />), /Generar guion/);
});
