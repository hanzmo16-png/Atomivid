import { test } from "node:test";
import assert from "node:assert/strict";
import { renderToStaticMarkup } from "react-dom/server";
import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime";
import { ResultView } from "@/components/video/ResultView";
import { RequestCard } from "@/components/video/RequestCard";
import type { VideoRequestSummary } from "@/lib/video/request-view";
import { STALE_LONG_FORM_ATTEMPT_CLOSED } from "@/lib/video/start-outcome";

const router = { push() {}, replace() {}, refresh() {}, back() {}, forward() {}, prefetch() {} } as never;
const wrap = (el: React.ReactElement) => renderToStaticMarkup(<AppRouterContext.Provider value={router}>{el}</AppRouterContext.Provider>);
const NOW = Date.parse("2026-10-09T12:00:00Z");
const base: VideoRequestSummary = {
  id: "11111111-1111-4111-8111-111111111111", mode: "long_form", topic: "Documental", style: "Documental", duration_seconds: 300, language: "es",
  status: "processing", video_path: null, error_message: null, script_json: { beats: [] }, progress_stage: "queued", render_attempts: 1,
  render_started_at: "2026-10-09T11:55:00Z", created_at: "2026-10-09T11:00:00Z", aspect_ratio: "16:9", long_form_stage: null,
  long_form_progress: null, long_form_confirmed_at: "2026-10-09T11:50:00Z",
};

test("YouTube en espera de capacidad: explica la espera y ofrece reanudar la MISMA producción (página y historial)", () => {
  const waiting = { ...base, supply_wait_started_at: "2026-10-09T11:56:00Z", error_message: "Estamos esperando disponibilidad de producción. Tu solicitud y sus avances están guardados." };
  const page = wrap(<ResultView request={waiting} nowMs={NOW} />);
  assert.match(page, /En espera de capacidad de producción/);
  assert.match(page, /Reanudar ahora/);
  assert.match(page, /se reutiliza lo que ya quedó guardado/);
  assert.match(page, /no se inicia ningún cobro nuevo/);
  assert.doesNotMatch(page, /Reintentar/, "waiting is not a failure: no new attempt is offered");
  assert.match(wrap(<RequestCard request={waiting} nowMs={NOW} />), /Reanudar/);
});

test("YouTube fallido con plan confirmado: la página del video ofrece Reintentar (antes solo el historial)", () => {
  const failed = { ...base, status: "failed", progress_stage: null, error_message: "Fallo del render (Código: abc123)" };
  const page = wrap(<ResultView request={failed} nowMs={NOW} />);
  assert.match(page, /No se pudo generar este video/);
  assert.match(page, /Reintentar/);
  // Never a promise of a free retry: reuse covers only what is already stored; the rest may cost, within the cap.
  assert.doesNotMatch(page, /no se cobra dos veces/);
  assert.match(page, /lo que falte puede tener un costo nuevo/);
  assert.match(page, /usa uno de los intentos disponibles/);
  const exhausted = wrap(<ResultView request={{ ...failed, render_attempts: 99 }} nowMs={NOW} />);
  assert.doesNotMatch(exhausted, /Reintentar/);
  assert.match(exhausted, /máximo de intentos/);
  const unconfirmed = wrap(<ResultView request={{ ...failed, long_form_confirmed_at: null }} nowMs={NOW} />);
  assert.doesNotMatch(unconfirmed, /Reintentar/, "without a confirmed plan the render route would refuse it");
});

test("YouTube en curso con latido reciente: progreso, sin reintento ni reanudar (no se duplica trabajo)", () => {
  const running = { ...base, long_form_stage: "voice", long_form_progress: { stage: "voice", done: 1, total: 5, updatedAt: "2026-10-09T11:59:00Z" } };
  const page = wrap(<ResultView request={running} nowMs={NOW} />);
  assert.doesNotMatch(page, /Reintentar|Reanudar/);
});

test("YouTube colgado: la página no muestra el porcentaje como si el trabajo siguiera", () => {
  const stalled = {
    ...base,
    render_started_at: "2026-10-09T10:00:00Z",
    long_form_stage: "rendering",
    long_form_progress: {
      stage: "rendering", unitsCompleted: 100, unitsTotal: 100, unitLabel: "fotogramas",
      updatedAt: "2026-10-09T10:30:00Z", stageStartedAt: "2026-10-09T10:00:00Z",
    },
  };
  const page = wrap(<ResultView request={stalled} nowMs={NOW} />);
  assert.match(page, /dejó de reportar avances/);
  assert.match(page, /No mostraremos un porcentaje antiguo/);
  assert.doesNotMatch(page, /progressbar/);
  assert.doesNotMatch(page, /97%|99%|100%/);
  assert.match(page, /Reintentar/);
  const fresh = {
    ...base,
    render_started_at: "2026-10-09T11:40:00Z",
    long_form_stage: "rendering",
    long_form_progress: {
      stage: "rendering", unitsCompleted: 10, unitsTotal: 100, unitLabel: "fotogramas",
      updatedAt: "2026-10-09T11:59:00Z",
    },
  };
  assert.match(wrap(<ResultView request={fresh} nowMs={NOW} />), /progressbar/);
});

test("YouTube completado: duración medida, subtítulos y descarga del historial con el mismo objeto", () => {
  const done = { ...base, status: "completed" as const, progress_stage: null, video_path: "x/output/final.mp4", duration_seconds: 300 };
  const videoUrl = "https://example.com/storage/final.mp4?token=signed";
  const page = wrap(<ResultView request={done} videoUrl={videoUrl} subtitleUrl="https://example.com/storage/subtitles.es.srt?token=s" deliveredDurationSeconds={272.085} nowMs={NOW} />);
  assert.match(page, /4 min 32 s \(pedido 5 min\)/);
  assert.match(page, /download=subtitles\.srt/);
  assert.match(page, /download=atomicvid-video\.mp4/);
  assert.doesNotMatch(page, /300s/);
  const same = wrap(<ResultView request={done} videoUrl={videoUrl} deliveredDurationSeconds={300} nowMs={NOW} />);
  assert.match(same, /5 min/);
  assert.doesNotMatch(same, /300s/);
  assert.doesNotMatch(same, /Descargar subtítulos/);
  const card = wrap(<RequestCard request={done} videoUrl={videoUrl} nowMs={NOW} />);
  assert.match(card, /download=atomicvid-video\.mp4/);
  assert.match(card, /token=signed/);
});

test("Completado sin archivo reproducible: nunca muestra reproductor ni descarga", () => {
  const page = wrap(<ResultView request={{ ...base, status: "completed", progress_stage: null, video_path: "x/output/final.mp4" }} videoUrl={null} nowMs={NOW} />);
  assert.doesNotMatch(page, /<video|Descargar video/);
  assert.match(page, /No se pudo generar el enlace de descarga/);
});

test("YouTube colgado cerrado al leer el Historial: la tarjeta ofrece «Reintentar» sin abrir el detalle", () => {
  const closed = { ...base, status: "failed", progress_stage: null, error_message: STALE_LONG_FORM_ATTEMPT_CLOSED };
  const card = wrap(<RequestCard request={closed} nowMs={NOW} />);
  assert.match(card, /Reintentar/);
  assert.doesNotMatch(card, /Requiere soporte/);
  assert.match(wrap(<ResultView request={closed} nowMs={NOW} />), /Reintentar/);
});

test("YouTube completado: Historial y detalle descargan el MISMO final.mp4 firmado que reproducen, con nombre de archivo", () => {
  const signed = "https://x.supabase.co/storage/v1/object/sign/videos/11111111-1111-4111-8111-111111111111/output/final.mp4?token=t%2Bk";
  const done = { ...base, status: "completed" as const, progress_stage: null, video_path: "11111111-1111-4111-8111-111111111111/output/final.mp4" };
  for (const html of [wrap(<RequestCard request={done} videoUrl={signed} nowMs={NOW} />), wrap(<ResultView request={done} videoUrl={signed} nowMs={NOW} />)]) {
    const hrefs = [...html.matchAll(/href="([^"]*download=[^"]*)"/g)].map((m) => new URL(m[1].replace(/&amp;/g, "&")));
    const video = hrefs.find((u) => u.searchParams.get("download") === "atomicvid-video.mp4");
    assert.ok(video, "enlace «Descargar video» con Content-Disposition");
    assert.equal(video.pathname, new URL(signed).pathname, "descarga = el objeto canónico que se reproduce");
    assert.equal(video.searchParams.get("token"), "t+k", "conserva la firma");
    assert.match(html, /Descargar video/);
  }
});
