import { GenerateButton } from "@/app/dashboard/GenerateButton";
import Link from "next/link";
import { Card } from "@/components/ui/Card";
import { Badge } from "@/components/ui/Badge";
import { ModeBadge } from "./ModeBadge";
import { STATUS_LABEL, STATUS_TONE, pendingRequestCta, type VideoRequestSummary } from "@/lib/video/request-view";
import { asDownloadUrl } from "@/lib/storage/download-url";
import { BULK_FORM_ID, ConfirmSubmit } from "@/components/library/LibraryControls";
import { archiveLibraryItems, deleteLibraryItems, unarchiveLibraryItems } from "@/app/dashboard/library-actions";
import { canArchive } from "@/lib/video/project-library";

const duration = (s: number) => (s >= 120 ? `${Math.round(s / 60)} min` : `${s} s`);
const date = (iso: string) => new Date(iso).toLocaleDateString("es-MX", { day: "numeric", month: "short", year: "numeric", timeZone: "America/Cancun" });

/**
 * Tarjeta compacta de «Mis proyectos»: miniatura, título, duración, fecha, estado, reproducir, descargar y un menú de
 * acciones (abrir/continuar, archivar o restaurar, eliminar si procede). Lo demás vive en el detalle del proyecto.
 */
export function ProjectCard({ request, videoUrl, archived, deletable, deleteConfirm, back }: {
  request: VideoRequestSummary; videoUrl?: string | null; archived: boolean; deletable: boolean; deleteConfirm: string; back: string;
}) {
  const href = `/dashboard/videos/${request.id}`;
  const title = request.topic || "Proyecto sin título";
  const vertical = request.aspect_ratio !== "16:9";
  const longFormConfirmed = request.mode === "long_form" && Boolean(request.long_form_confirmed_at);
  return (
    <Card
      className="p-3 sm:p-4"
      data-testid="project-card"
      data-status={request.status}
      data-archived={archived ? "1" : "0"}
      data-product={request.mode === "long_form" ? "youtube" : request.mode === "avatar" ? "avatar" : "reels"}
      data-mode={request.mode}
      data-aspect-ratio={vertical ? "9:16" : "16:9"}
      data-delivery-state={videoUrl ? "delivered" : request.status}
    >
      <div className="flex min-w-0 gap-3">
        <Link href={href} className={`relative shrink-0 overflow-hidden rounded-lg bg-surface ${vertical ? "h-24 w-14" : "h-16 w-28"}`} aria-label={`Abrir «${title}»`}>
          {videoUrl ? <video src={`${videoUrl}#t=1`} preload="metadata" muted playsInline className="h-full w-full object-cover" aria-hidden />
            : <span className="flex h-full w-full items-center justify-center text-xs text-ink-muted" aria-hidden>{request.status === "failed" ? "✕" : "…"}</span>}
          {videoUrl && <span className="absolute inset-0 flex items-center justify-center text-lg text-white drop-shadow" aria-hidden>▶</span>}
        </Link>
        <div className="min-w-0 flex-1">
          <div className="flex min-w-0 items-start justify-between gap-2">
            <Link href={href} className="line-clamp-2 min-w-0 font-medium text-ink hover:text-accent">{title}</Link>
            <label className="inline-flex min-h-11 min-w-11 shrink-0 items-center justify-center">
              <input type="checkbox" name="request_id" value={request.id} form={BULK_FORM_ID} disabled={!canArchive(request.status)} className="h-4 w-4 accent-[var(--color-accent)]" aria-label={`Seleccionar «${title}»`} />
            </label>
          </div>
          <p className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-ink-muted">
            <span>{duration(request.duration_seconds)}</span><span aria-hidden>·</span><span>{date(request.created_at)}</span>
            <Badge tone={STATUS_TONE[request.status] ?? "neutral"}>{STATUS_LABEL[request.status] ?? request.status}</Badge>
            {(request.mode === "avatar" || request.mode === "long_form") && <ModeBadge mode={request.mode} />}
          </p>
          <div className="mt-2 flex flex-wrap items-center gap-2 text-sm">
            {!archived && request.status === "pending" && <GenerateButton {...pendingRequestCta(request.id, request.script_json)} />}
            {!archived && request.status === "script_ready" && (
              <Link
                href={request.mode === "long_form" ? (longFormConfirmed ? href : `/dashboard/long-form/configure/${request.id}`) : `/dashboard/review/${request.id}`}
                className="min-h-11 rounded-md border border-border-strong px-3 py-2"
              >
                {request.mode === "long_form" ? (longFormConfirmed ? "Iniciar producción" : "Configurar producción") : "Revisar guion"}
              </Link>
            )}
            {videoUrl && <Link href={href} className="min-h-11 rounded-md bg-accent px-3 py-2 text-accent-ink" data-testid="project-play">Reproducir</Link>}
            {videoUrl && <a href={asDownloadUrl(videoUrl, "atomicvid-video.mp4")} className="min-h-11 rounded-md border border-border-strong px-3 py-2 text-ink" data-testid="project-download">Descargar</a>}
            <details className="relative" data-testid="project-actions">
              <summary className="min-h-11 cursor-pointer list-none rounded-md border border-border px-3 py-2 text-ink-muted" aria-label="Más acciones">⋯ Acciones</summary>
              <div className="absolute right-0 z-10 mt-1 grid min-w-48 gap-1 rounded-lg border border-border bg-canvas p-2 shadow-lg">
                <Link href={href} className="rounded px-2 py-2 hover:bg-surface">{request.status === "completed" ? "Ver detalle" : "Abrir y continuar"}</Link>
                {canArchive(request.status) && (
                  <form action={archived ? unarchiveLibraryItems : archiveLibraryItems}>
                    <input type="hidden" name="request_id" value={request.id} /><input type="hidden" name="back" value={back} />
                    <button type="submit" className="w-full rounded px-2 py-2 text-left hover:bg-surface" data-testid={archived ? "project-unarchive" : "project-archive"}>{archived ? "Restaurar a Mis proyectos" : "Archivar (reversible)"}</button>
                  </form>
                )}
                {deletable && (
                  <form action={deleteLibraryItems}><input type="hidden" name="request_id" value={request.id} />
                    <ConfirmSubmit message={deleteConfirm} className="w-full rounded px-2 py-2 text-left text-danger hover:bg-surface">Eliminar…</ConfirmSubmit>
                  </form>
                )}
              </div>
            </details>
          </div>
        </div>
      </div>
    </Card>
  );
}
