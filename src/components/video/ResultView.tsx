import { renderFailureMessage } from "@/lib/video/job-error";
import { isMaterialUnavailableFailure } from "@/lib/video/long-form/material-failure";
import { ProductionReadinessNotice } from "./ProductionReadinessNotice";
import { asDownloadUrl } from "@/lib/storage/download-url";
import { Card } from "@/components/ui/Card";
import { Badge } from "@/components/ui/Badge";
import { Alert } from "@/components/ui/Alert";
import { LinkButton } from "@/components/ui/Button";
import { GenerateButton } from "@/app/dashboard/GenerateButton";
import type { AvatarRecovery } from "@/lib/video/avatar/recovery";
import { ModeBadge } from "./ModeBadge";
import { LongFormResult } from "./LongFormResult";
import { ProductionProgressCard } from "./ProductionProgressCard";
import { CancelReelButton } from "./CancelReelButton";
import { canCancelReel, isCancelledFailure } from "@/lib/video/reel-cancel";
import { canReviewReelRetry } from "@/lib/video/reel-retry";
import { RENDER_STAGE_LABEL, approximateRenderProgress, type RenderStage } from "@/lib/video/stages";
import { LONG_FORM_STAGE_LABEL, type LongFormStage } from "@/lib/video/long-form/stages";
import { isRenderStale } from "@/lib/video/render-guard";
import { MAX_RENDER_ATTEMPTS } from "@/lib/video/limits";
import { describeStoredFailure } from "@/lib/video/job-error";
import { StartActionGate, SUPPORT_HOLD_TEXT } from "./StartErrorNotice";
import {
  LANGUAGE_LABEL,
  STATUS_LABEL,
  STATUS_TONE,
  type VideoRequestSummary,
} from "@/lib/video/request-view";
import { longFormDurationLabel, measuredDurationNote } from "@/lib/video/long-form/delivered-duration";

/**
 * Contenido de la pantalla dedicada /dashboard/videos/[id] — puramente
 * presentacional (sin fetch de datos), para poder reutilizarla igual en
 * /dev/states con datos simulados. No inventa porcentajes: mientras
 * procesa muestra la etapa real (o un indicador indeterminado si no hay
 * etapa todavía) en vez de un número inexistente.
 */
export function ResultView({
  request,
  videoUrl,
  thumbnailUrl,
  thumbnailRequested = false,
  nowMs,
  avatarRecovery,
  deliveredDurationSeconds = null,
  subtitleUrl = null,
}: {
  request: VideoRequestSummary;
  /** null si status=completed pero no se pudo firmar la URL (reportar el error, no ocultarlo). */
  videoUrl?: string | null;
  /** Miniatura de YouTube (solo Long Form, solo si se pidió). Ausente/null: no se muestra nada. */
  thumbnailUrl?: string | null;
  thumbnailRequested?: boolean;
  /** Reloj inyectado por el caller (solo lo usa el ETA de Long Form). */
  nowMs: number;
  /** Duración medida del MP4 (output.json). Null: la ficha sigue mostrando la duración pedida. */
  deliveredDurationSeconds?: number | null;
  /** SRT sidecar ya firmado, solo si el objeto existe. Null: no se ofrece la descarga. */
  subtitleUrl?: string | null;
  /** Failed avatar only: decided server-side (decideAvatarRecovery). Absent = no recovery offered. */
  avatarRecovery?: AvatarRecovery;
}) {
  const isLongForm = request.mode === "long_form";
  const meta = [
    request.language && LANGUAGE_LABEL[request.language],
    longFormDurationLabel(request.duration_seconds, isLongForm && request.status === "completed" ? deliveredDurationSeconds : null),
    new Date(request.created_at).toLocaleString("es-MX"),
  ].filter(Boolean);
  // Long Form recovery, same rule as the history card (RequestCard) and the render route: a confirmed
  // plan, attempts left, and a failed or stalled attempt. Already paid results are reused by the ledger.
  const waitingForSupply = request.status === "processing" && Boolean(request.supply_wait_started_at);
  const stalled = isRenderStale(request, nowMs);
  // A $0 material stop is resolved by «Volver a configurar la producción» (the same plan would stop again); the render
  // route refuses that retry too, so the two actions never compete for the same request.
  const longFormRetry = isLongForm && Boolean(request.long_form_confirmed_at) && request.render_attempts < MAX_RENDER_ATTEMPTS
    && (request.status === "failed" || stalled) && !(request.status === "failed" && isMaterialUnavailableFailure(request.error_message));
  // A failure only an operator can fix (configuration, credentials, dispatch target): no immediate retry invitation.
  // Typed action stored by the server with the failure (failure-action.ts), never read from the wording.
  const needsSupport = request.status === "failed" && Boolean(request.error_message)
    && describeStoredFailure(request.error_message!).action === "support";
  const isLandscape = request.aspect_ratio === "16:9";
  const measuredNote = isLongForm && request.status === "completed"
    ? measuredDurationNote(request.duration_seconds, deliveredDurationSeconds)
    : null;
  const reelPercent = isLongForm ? null : approximateRenderProgress(request.progress_stage);
  const stageLabel = isLongForm
    ? request.long_form_stage &&
      (LONG_FORM_STAGE_LABEL[request.long_form_stage as LongFormStage] ?? request.long_form_stage)
    : request.progress_stage &&
      (RENDER_STAGE_LABEL[request.progress_stage as RenderStage] ?? request.progress_stage);

  return (
    <div>
      <div className="flex flex-wrap items-center gap-3">
        <h1 className="text-2xl font-bold text-ink">{request.topic}</h1>
        <Badge tone={STATUS_TONE[request.status] ?? "neutral"}>
          {STATUS_LABEL[request.status] ?? request.status}
        </Badge>
        {(request.mode === "avatar" || isLongForm) && <ModeBadge mode={request.mode as "avatar" | "long_form"} />}
      </div>
      <p className="mt-1 text-sm text-ink-muted">{meta.join(" · ")}</p>

      <div className="mt-6 [&_a[href*=review]]:min-h-11">
        {(request.status === "pending" || request.status === "script_ready") && (
          <EmptyStage
            title="Todavía no se generó el video"
            body="Esta solicitud está esperando el guion o tu revisión antes de producir el video final."
          />
        )}
        {(request.status === "pending" || request.status === "script_ready") && !isLongForm && (
          <ProductionReadinessNotice requestId={request.id} />
        )}
        {/* Same next step the history card offers (RequestCard). Navigation only:
            configuring never starts production; confirmation is explicit there. */}
        {request.status === "script_ready" && (isLongForm ? (!request.long_form_confirmed_at ? (
          <div className="mt-4 flex justify-center">
            <LinkButton href={`/dashboard/long-form/configure/${request.id}`} className="min-h-11">Revisar y configurar producción</LinkButton>
          </div>
        ) : (
          // Confirmed plan: the same explicit start the history card offers.
          // Nothing starts until the owner presses it (render route re-checks).
          <div className="mt-4 flex flex-col items-center gap-2 text-center">
            <StartActionGate>
              <p className="text-sm text-ink-muted">Producción confirmada. El video se genera solo cuando pulses «Iniciar producción».</p>
              <GenerateButton endpoint={`/api/generate/${request.id}/render`} label="Iniciar producción" />
            </StartActionGate>
          </div>
        )) : (
          <div className="mt-4 flex justify-center">
            <LinkButton href={`/dashboard/review/${request.id}`} className="min-h-11">{request.recorded_audio_path ? "Revisar grabación" : "Revisar guion"}</LinkButton>
          </div>
        ))}

        {waitingForSupply && (
          <Card className="flex flex-col items-center gap-3 p-8 text-center">
            <p className="font-medium text-ink">En espera de capacidad de producción</p>
            <p className="text-sm text-ink-muted">
              {request.error_message ? renderFailureMessage(request.error_message) : "Tu solicitud y sus avances están guardados."}{" "}
              Mientras espera no se inicia ningún cobro nuevo. Al reanudar la misma producción se reutiliza lo que ya quedó guardado;
              lo que falte se genera dentro del plan confirmado.
            </p>
            <GenerateButton endpoint={`/api/generate/${request.id}/resume`} label="Reanudar ahora" />
            {canCancelReel(request) && <CancelReelButton requestId={request.id} />}
          </Card>
        )}

        {request.status === "processing" && isLongForm && !waitingForSupply && !stalled && (
          <ProductionProgressCard
            longFormStage={request.long_form_stage ?? null}
            longFormProgress={request.long_form_progress}
            nowMs={nowMs}
          />
        )}

        {request.status === "processing" && !isLongForm && !waitingForSupply && !stalled && (
          <Card className="p-6 sm:p-8">
            <div role="status" aria-live="polite">
              <p className="font-medium text-ink">
                {stageLabel ? stageLabel + "…" : "Preparando tu video…"}
              </p>
              <div className="mt-4 flex items-center justify-between gap-2 text-xs text-ink-muted">
                <span>Avance de producción</span>
                <span className="tabular-nums">{reelPercent === null ? "En curso" : "≈ " + reelPercent + "%"}</span>
              </div>
              <div
                className="mt-2 h-2 w-full overflow-hidden rounded-full bg-surface-raised"
                role="progressbar"
                aria-label="Avance de la producción"
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={reelPercent ?? undefined}
                aria-valuetext={reelPercent === null ? "Operación en curso, porcentaje no disponible" : "Aproximadamente " + reelPercent + "% según etapa"}
              >
                <div
                  className={reelPercent === null
                    ? "h-full w-2/5 animate-pulse rounded-full bg-accent motion-reduce:animate-none"
                    : "h-full rounded-full bg-accent transition-[width] duration-500"}
                  style={reelPercent === null ? undefined : { width: reelPercent + "%" }}
                />
              </div>
              <p className="mt-2 text-xs text-ink-faint">
                {reelPercent === null
                  ? "Esperando la primera actualización del worker. Aún no hay porcentaje medible."
                  : "Porcentaje orientativo por etapas, no tiempo exacto ni fotogramas terminados."}
              </p>
              <p className="mt-3 text-sm text-ink-muted">
                Esto puede tardar unos minutos. Puedes cerrar esta página — el progreso se
                guarda y lo verás reflejado aquí al volver.
              </p>
            </div>
            {canCancelReel(request) && (
              <div className="mt-4 flex justify-center"><CancelReelButton requestId={request.id} /></div>
            )}
          </Card>
        )}

        {request.status === "processing" && !waitingForSupply && stalled && (
          <Alert tone="warning" role="status">
            <p className="font-medium">Esta producción dejó de reportar avances.</p>
            {isLongForm && (
              <p className="mt-1" data-testid="long-form-stage-stalled">Última etapa: {stageLabel || "En cola"}.</p>
            )}
            <p className="mt-1">No mostraremos un porcentaje antiguo como si siguiera avanzando.
              Revisa su estado antes de reintentar para evitar operaciones o costos duplicados.</p>
          </Alert>
        )}

        {request.status === "failed" && (
          <Alert tone="danger" role="alert">
            <p className="font-medium">{isCancelledFailure(request.error_message) ? "Producción cancelada." : "No se pudo generar este video."}</p>
            {request.error_message && <p className="mt-1">{renderFailureMessage(request.error_message)}</p>}
          </Alert>
        )}
        {/* Control de costos (2026-10-18): the script of a failed attempt is kept and reviewable. Navigation only:
            opening the review generates nothing and calls no provider. */}
        {/* A recoverable Reel says what the review offers (the same «Reintentar» the history card links to). */}
        {request.status === "failed" && Boolean(request.script_json) && !isLongForm && (
          <div className="mt-4 flex justify-center">
            <LinkButton href={`/dashboard/review/${request.id}`}>{request.recorded_audio_path ? "Revisar grabación"
              : canReviewReelRetry(request, nowMs) ? "Revisar y reintentar" : "Revisar guion"}</LinkButton>
          </div>
        )}
        {/* A stalled Reel with attempts left gets the same review-and-retry path as the history card (never a dead end). */}
        {request.status !== "failed" && stalled && !isLongForm && canReviewReelRetry(request, nowMs) && (
          <div className="mt-4 flex justify-center">
            <LinkButton href={`/dashboard/review/${request.id}`}>{request.recorded_audio_path ? "Revisar grabación" : "Revisar y reintentar"}</LinkButton>
          </div>
        )}
        {longFormRetry && (needsSupport ? (
          // Only an operator can fix this cause: no retry is offered until support resolves it.
          <p role="status" className="mt-4 text-center text-sm text-ink-muted">{SUPPORT_HOLD_TEXT}</p>
        ) : (
          <div className="mt-4 flex flex-col items-center gap-2 text-center">
            <StartActionGate>
              <p className="text-sm text-ink-muted">
                {request.status === "failed" ? "Puedes reintentar la misma producción." : "La producción dejó de dar señales de avance."}{" "}
                Se reutiliza lo que ya quedó guardado de este plan; lo que falte puede tener un costo nuevo, siempre dentro
                del límite confirmado. Cada reintento usa uno de los intentos disponibles.
              </p>
              <GenerateButton endpoint={`/api/generate/${request.id}/render`} label="Reintentar" />
            </StartActionGate>
          </div>
        ))}
        {isLongForm && request.status === "failed" && request.render_attempts >= MAX_RENDER_ATTEMPTS && (
          <p role="status" className="mt-3 text-center text-sm text-ink-muted">Se alcanzó el máximo de intentos. Crea un documental nuevo.</p>
        )}
        {/* Avatar recovery decided server-side from the request + paid ledger (same rule as the render route). */}
        {request.status === "failed" && request.mode === "avatar" && avatarRecovery && (avatarRecovery.action === "none" ? (
          avatarRecovery.reason !== "completed" && <p role="status" className="mt-3 text-sm text-ink-muted">{avatarRecovery.message}</p>
        ) : (
          <div className="mt-4 flex flex-col items-center gap-2 text-center">
            <p className="text-sm text-ink-muted">{avatarRecovery.note}</p>
            <GenerateButton endpoint={`/api/generate/${request.id}/render`} label={avatarRecovery.label} />
          </div>
        ))}

        {/* Finished documentary: player continuity across link renewals lives in a client component,
            remounted per request so nothing carries over to another video or account. */}
        {request.status === "completed" && isLongForm && (
          <div className="flex flex-col items-center gap-3">
            {measuredNote && <p className="text-center text-sm font-medium text-ink" data-testid="measured-duration">{measuredNote}</p>}
            <LongFormResult key={request.id} requestId={request.id} videoUrl={videoUrl ?? null} thumbnailUrl={thumbnailUrl ?? null}
              subtitleUrl={subtitleUrl} thumbnailRequested={thumbnailRequested} isLandscape={isLandscape} />
          </div>
        )}
        {request.status === "completed" && !isLongForm && videoUrl && (
          <div className="flex flex-col items-center gap-4">
            <video
              src={videoUrl}
              controls
              preload="metadata"
              className={
                isLandscape
                  ? "aspect-16/9 w-full max-w-md rounded-lg border border-border-strong bg-black shadow-lg"
                  : "aspect-9/16 w-full max-w-72 rounded-lg border border-border-strong bg-black shadow-lg"
              }
            >
              Tu navegador no puede reproducir este video.
            </video>
            <a
              href={asDownloadUrl(videoUrl, "atomicvid-video.mp4")}
              download
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex min-h-11 items-center gap-1.5 rounded-md bg-accent px-4 py-2.5 text-sm font-medium text-accent-ink hover:bg-accent-hover"
            >
              Descargar video
            </a>
            {subtitleUrl && (
              <a
                href={asDownloadUrl(subtitleUrl, "atomicvid-subtitulos.srt")}
                download
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex min-h-10 items-center gap-1.5 rounded-md border border-border px-4 py-2 text-sm font-medium text-ink hover:bg-surface-raised"
              >
                Descargar subtítulos (SRT)
              </a>
            )}
            {thumbnailUrl && (
              <div className="flex w-full max-w-md flex-col items-center gap-2">
                {/* eslint-disable-next-line @next/next/no-img-element -- URL firmada y temporal de Storage */}
                <img src={thumbnailUrl} alt="Miniatura de YouTube" className="aspect-16/9 w-full rounded-lg border border-border-strong object-cover" />
                <a
                  href={asDownloadUrl(thumbnailUrl, "atomicvid-miniatura.jpg")}
                  download
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1.5 rounded-md border border-border px-4 py-2 text-sm font-medium text-ink hover:bg-surface-raised"
                >
                  Descargar miniatura
                </a>
              </div>
            )}
            {thumbnailRequested && !thumbnailUrl && (
              <Alert tone="warning" role="status">
                Tu video está listo, pero la miniatura solicitada no está disponible. Recarga la página para comprobarlo; si sigue faltando, contacta al soporte. No necesitas volver a generar el video.
              </Alert>
            )}
          </div>
        )}
        {request.status === "completed" && !isLongForm && !videoUrl && (
          <Alert tone="danger" role="alert">
            No se pudo generar el enlace de descarga. Recarga la página para intentarlo de
            nuevo.
          </Alert>
        )}
      </div>

      <div className="mt-8 flex flex-wrap gap-3 border-t border-border pt-6">
        <LinkButton href="/dashboard" variant="secondary" className="min-h-11">
          Volver al historial
        </LinkButton>
        <LinkButton href={isLongForm ? "/dashboard/long-form/new" : "/dashboard/new"} className="min-h-11">Crear otro video</LinkButton>
      </div>
    </div>
  );
}

function EmptyStage({ title, body }: { title: string; body: string }) {
  return (
    <Card className="p-10 text-center">
      <p className="font-medium text-ink">{title}</p>
      <p className="mx-auto mt-1.5 max-w-sm text-sm text-ink-muted">{body}</p>
    </Card>
  );
}
