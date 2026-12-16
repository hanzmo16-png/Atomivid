import { runPageMaintenance } from "@/lib/mystery-shopper/quality-loop/readonly-inspection";
import { ScriptJobCard } from "@/components/video/ScriptJobCard";
import { scriptJobView, SCRIPT_JOB_COLUMNS, type ScriptJobSummary } from "@/lib/video/long-form/script-job-types";
import { reconcileStaleScriptJobs } from "@/lib/video/long-form/script-jobs";
import { randomUUID } from "node:crypto";
import { createClient } from "@/lib/supabase/server";
import { isSubscriptionActive } from "@/lib/billing/subscription";
import { isInternalProductionOwner } from "@/lib/billing/internal-production";
import { getSignedVideoUrl } from "@/lib/storage/signed-url";
import type { VideoRequestSummary } from "@/lib/video/request-view";
import { resolveHistoryViewState } from "@/lib/video/history-view";
import { AutoRefresh } from "./AutoRefresh";
import { createServiceClient } from "@/lib/supabase/service";
import { isExhaustedStaleAttempt, isRenderStale } from "@/lib/video/render-guard";
import { closeStaleAttempt, isExpiredSupplyWait, isStaleLongFormAttempt } from "@/lib/video/exhausted-attempt";
import { loadAvatarRecoveries } from "@/lib/video/avatar/recovery";
import { Alert } from "@/components/ui/Alert";
import { EmptyState } from "@/components/ui/EmptyState";
import { LinkButton } from "@/components/ui/Button";
import Link from "next/link";
import { DraftKeyRotation } from "./DraftKeyRotation";
import { midFlow, splitHistory } from "@/components/dashboard/simple-create/home";
import { CategoryGrid } from "@/components/commercial/CategoryGrid";
import { categoriesFor } from "@/lib/commercial/categories";
import { isPlatformOwner } from "@/lib/commercial/owner";
import { canAccessLongFormBeta } from "@/lib/video/long-form/private-access";
import { studioFlagFor } from "@/lib/podcast/v3/studio";
import { canAccessAudioStudio } from "@/lib/audio-studio/access";
import { isCommandCenterAdmin } from "@/lib/command-center/access";
import { CinematicHero } from "@/components/cinematic/CinematicHero";
import { StudioCards } from "@/components/cinematic/StudioCards";
import { Showcase } from "@/components/cinematic/Showcase";
import { studiosFor } from "@/components/cinematic/studios";
import { showcaseItems } from "@/components/cinematic/showcase";
import { VideoBackground } from "@/components/dashboard/VideoBackground";
import { deleteLibraryItems } from "./library-actions";
import { BULK_FORM_ID, ConfirmSubmit } from "@/components/library/LibraryControls";
import { LibraryVisibility, LibraryVisibilityItem } from "@/components/library/LibraryVisibility";
import { libraryNotice } from "@/lib/video/library-notice";
import { requestLibraryActions, scriptJobLibraryActions } from "@/lib/video/library-view";
import { archiveNotice, parseProjectFilter } from "@/lib/video/project-library";
import { ProjectsSection } from "@/components/video/ProjectsSection";
import { archiveLibraryItems, unarchiveLibraryItems } from "./library-actions";

export default async function DashboardPage({
  searchParams,
}: {
  searchParams: Promise<{ created?: string; draft?: string; existing?: string; script_job?: string; inspection?: string | string[];
    library?: string; deleted?: string; refused?: string; reason?: string; fresh?: string;
    vista?: string; q?: string; estado?: string; orden?: string; archivo?: string; n?: string; omitidos?: string }>;
}) {
  const sp = await searchParams;
  const { created, draft, existing, script_job, inspection, library, deleted, refused, reason, fresh } = sp;
  const projectFilter = parseProjectFilter(sp);
  const archiveMsg = archiveNotice(sp.archivo, sp.n, sp.omitidos);
  const libNotice = libraryNotice({ library, deleted, refused, reason, fresh });
  // Simple UX 1.0: la pantalla empieza por «¿Qué quieres crear hoy?»; si se vuelve aquí a mitad de un flujo (solicitud
  // recién creada, guion en preparación), el historial va primero para no esconder la acción pendiente.
  const mid = midFlow({ created, draft, existing, script_job });
  const supabase = await createClient();

  const {
    data: { user },
  } = await supabase.auth.getUser();

  const { data: requests, error: requestsError } = await supabase
    .from("video_requests")
    .select(
      "id, mode, topic, style, duration_seconds, language, status, video_path, error_message, script_json, progress_stage, render_attempts, render_started_at, created_at, aspect_ratio, long_form_stage, long_form_progress, long_form_confirmed_at, recorded_audio_path, supply_wait_started_at, avatar_provider_video_job_id, archived_at",
    )
    .eq("user_id", user?.id ?? "")
    .order("created_at", { ascending: false })
    .returns<VideoRequestSummary[]>();

  // Audited observation opts out of maintenance only; auth/RLS and normal recovery stay unchanged.
  await runPageMaintenance(inspection, async () => {
    if (user) await reconcileStaleScriptJobs(user.id).catch(() => {});
    // Intentos colgados: estado final aquí mismo (antes quedaban «processing» para siempre). Sin intentos restantes,
    // fallo terminal; Long Form con intentos, fallo recuperable con «Reintentar» (reutiliza lo ya pagado).
    for (const r of requests ?? []) {
      if (!isExhaustedStaleAttempt(r) && !isStaleLongFormAttempt(r) && !isExpiredSupplyWait(r)) continue;
      const { outcome, errorMessage } = await closeStaleAttempt(createServiceClient(), r).catch(() => ({ outcome: "changed" as const, errorMessage: null }));
      if (outcome === "closed") Object.assign(r, { status: "failed", progress_stage: null, long_form_stage: null, long_form_progress: null, error_message: errorMessage });
    }
  });
  const { data: scriptJobs, error: scriptJobsError } = await supabase.from("documentary_script_jobs")
    .select(SCRIPT_JOB_COLUMNS)
    .eq("user_id", user?.id ?? "").neq("status","completed").order("created_at",{ascending:false}).limit(30)
    .returns<ScriptJobSummary[]>();

  // QA blocker real (2026-09-25): un fallo de esta consulta (p. ej. una
  // migración aditiva todavía no aplicada en producción, como pasó con
  // aspect_ratio/long_form_stage) NUNCA debe tratarse igual que "cero
  // solicitudes" — eso le mintió a un usuario con una solicitud real recién
  // creada. resolveHistoryViewState() hace esa distinción obligatoria; ver
  // history-view.test.ts para la regresión exacta.
  const historyState = resolveHistoryViewState(requests, requestsError);
  if (requestsError) {
    const diagnosticId = randomUUID().split("-")[0];
    console.error(`[historial] [${diagnosticId}] no se pudo cargar video_requests:`, requestsError);
  }

  // Las URLs de reproducción/descarga se firman aquí, después de que la
  // consulta de arriba ya filtró por RLS a las solicitudes del usuario
  // actual — nunca se firma un objeto sin haber confirmado antes que la
  // fila pertenece a quien está viendo el historial.
  const completedRequests = (requests ?? []).filter(
    (r) => r.status === "completed" && r.video_path,
  );
  const signedUrls = await Promise.all(
    completedRequests.map((r) => getSignedVideoUrl(r.video_path!, r.mode === "long_form" ? 6 * 3600 : 3600)),
  );
  const videoUrlByPath = new Map(
    completedRequests.map((r, i) => [r.video_path!, signedUrls[i]]),
  );

  const { data: subscriptionData } = await supabase
    .from("subscriptions")
    .select("status")
    .eq("user_id", user?.id ?? "")
    .maybeSingle();

  const subscribed = isSubscriptionActive(
    (subscriptionData as { status: string } | null)?.status,
  );

  const hasProcessing = (requests ?? []).some((r) => r.status === "processing");
  const internalOwner = isInternalProductionOwner(user);
  // Rediseño comercial: cuatro categorías sobre los dos motores (Long Form y Reel). Mismo permiso de Long Form que su página.
  const categories = categoriesFor({ longForm: canAccessLongFormBeta(user) });
  // Cinematic UI 1.0: mismos permisos que la cabecera (layout.tsx) y las páginas de cada estudio; aquí solo se leen.
  // Podcast y Audio Podcast salen de la oferta pública: solo el dueño los ve (la restricción en servidor es de Codex).
  const owner = isPlatformOwner(user);
  const studios = user ? studiosFor({
    longForm: canAccessLongFormBeta(user),
    podcast: canAccessLongFormBeta(user) && studioFlagFor(user).enabled,
    audioStudio: canAccessAudioStudio(user),
    commandCenter: isCommandCenterAdmin(user),
    owner,
  }) : [];
  // Galería: solo producciones terminadas de esta cuenta, con las URLs ya firmadas arriba (nada nuevo se firma aquí).
  const showcase = showcaseItems((requests ?? []).filter((r) => !r.archived_at), (path) => videoUrlByPath.get(path));
  // Server Component: se evalúa una sola vez por request en el servidor
  // (no hay re-render en el cliente que pueda desincronizarse), así que
  // Date.now() aquí es seguro pese a la regla de pureza de React.
  /* eslint-disable-next-line react-hooks/purity -- ver comentario arriba */
  const nowMs = Date.now();
  // Avatar recovery is decided from each request's real state + its paid ledger (rows above already
  // passed the owner filter), with the same rule the render route enforces.
  const avatarRecoveries = await loadAvatarRecoveries(createServiceClient(), (requests ?? [])
    .filter((r) => r.mode === "avatar" && (r.status === "failed" || (r.status === "processing" && isRenderStale(r, nowMs))))
    .map((r) => ({ id: r.id, status: r.status, render_attempts: r.render_attempts, avatar_provider_video_job_id: r.avatar_provider_video_job_id ?? null, video_path: r.video_path })));

  return (
    <div>
      {/* Fondo en video (COSMOS 2 v4): solo visual, fijo detrás del contenido. */}
      <VideoBackground />
      <AutoRefresh active={hasProcessing || (scriptJobs ?? []).some(job => scriptJobView(job, nowMs).refresh)} />

      {!mid && (
        <>
          <CinematicHero />
          <div id="crear" className="scroll-mt-24" data-testid="crear-inicio">
            <CategoryGrid categories={categories} />
            {!subscribed && !internalOwner && (
              <p className="glass mt-4 rounded-2xl px-4 py-3 text-sm text-ink" data-testid="crear-aviso-suscripcion">
                Para producir necesitas una suscripción activa. Puedes configurar tu video y revisar el guion ahora.{" "}
                <Link href="/dashboard/billing" className="inline-flex min-h-11 items-center font-medium text-accent underline">Ver planes</Link>
              </p>
            )}
          </div>
          <div className="mt-16"><StudioCards studios={studios} /></div>
          <div className="mt-16"><Showcase items={showcase} /></div>
        </>
      )}

      <h2 id="proyectos" className={`${mid ? "" : "mt-16 "}scroll-mt-24 text-xl font-semibold text-ink`}>Mis proyectos</h2>
      {mid && <p className="mt-1 text-sm"><Link href="/dashboard#crear" className="text-accent underline">Crear algo nuevo</Link></p>}

      <div className="mt-4 space-y-3">
        {/* En la portada este aviso va junto a «Continuar»; aquí solo a mitad de un flujo. */}
        {mid && !subscribed && !internalOwner && (
          <Alert tone="info">
            Necesitas una suscripción activa para generar videos.{" "}
            <Link href="/dashboard/billing" className="font-medium underline">
              Suscribirme
            </Link>
          </Alert>
        )}

        {script_job && <Alert tone="info">La preparación está guardada. Puedes salir; el progreso aparecerá en tu historial.</Alert>}
        {created && <DraftKeyRotation draft={draft} />}
        {created && existing && (
          <Alert tone="info">
            Ya tenías una solicitud con exactamente estos datos, así que no se creó otra ni se cobró nada nuevo. Si quieres
            otro video igual, marca «Crear otro video igual» en el formulario.
          </Alert>
        )}
        {created && !existing && (
          <Alert tone="success">
            Tu solicitud se guardó correctamente. Pulsa &quot;Generar guion&quot; para
            crear el guion — podrás revisarlo y editarlo antes de generar el video final.
          </Alert>
        )}
      </div>

      <LibraryVisibility key={user?.id ?? "anonymous"} ownerId={user?.id ?? "anonymous"} items={[...(scriptJobs ?? []).map(j => ({ key: `script:${j.id}`, failed: j.status === "failed" }))]}>
      {libNotice && <div className="mt-4"><Alert tone={libNotice.tone} role="status">{libNotice.text}</Alert></div>}
      {archiveMsg && <div className="mt-4"><Alert tone="success" role="status">{archiveMsg}</Alert></div>}
      {/* Barra de selección múltiple: archivar/restaurar (reversible) y eliminar (solo lo fallido o incompleto; el servidor
          vuelve a comprobar cada fila). Las casillas de cada tarjeta se asocian a este formulario con el atributo form. */}
      <form id={BULK_FORM_ID} action={deleteLibraryItems} className="mt-4 flex flex-wrap items-center gap-2 text-sm text-ink-muted" data-testid="biblioteca-seleccion">
        <input type="hidden" name="back" value={projectFilter.vista === "archivados" ? "vista=archivados" : ""} />
        <span className="mr-1">Con los seleccionados:</span>
        {projectFilter.vista === "archivados"
          ? <button type="submit" formAction={unarchiveLibraryItems} className="min-h-11 rounded-md border border-border-strong px-3 py-2 text-ink hover:bg-surface" data-testid="restaurar-seleccionados">Restaurar</button>
          : <button type="submit" formAction={archiveLibraryItems} className="min-h-11 rounded-md border border-border-strong px-3 py-2 text-ink hover:bg-surface" data-testid="archivar-seleccionados">Archivar</button>}
        {((scriptJobs ?? []).some(j => scriptJobLibraryActions(j).deletable) || (requests ?? []).some(r => requestLibraryActions(r, nowMs).deletable)) && (
          <ConfirmSubmit form={BULK_FORM_ID} message="¿Eliminar {n} proyecto(s) seleccionado(s)? No se puede deshacer. Solo se eliminan los fallidos o incompletos; lo terminado, lo que esté en curso o tenga un cobro sin cerrar se conserva. Para ocultar sin perder nada, usa «Archivar»."
            className="min-h-11 rounded-md border border-border-strong px-3 py-2 text-sm text-danger hover:bg-surface">Eliminar</ConfirmSubmit>
        )}
      </form>
      {scriptJobsError && <Alert tone="danger">No se pudo consultar la preparación de guiones. No crees otra solicitud: vuelve a cargar el historial.</Alert>}
      {(() => {
        // Mismo criterio que el historial: las preparaciones de guion que fallaron hace más de 7 días se pliegan (no se
        // borra nada; siguen con su acción). La que se acaba de abrir (?script_job=) siempre queda a la vista.
        const jobs = splitHistory((scriptJobs ?? []).filter((j) => j.id !== script_job), nowMs);
        const visible = [...(scriptJobs ?? []).filter((j) => j.id === script_job), ...jobs.visible];
        const item = (job: ScriptJobSummary) => <LibraryVisibilityItem key={job.id} itemKey={`script:${job.id}`} failed={job.status === "failed"}><ScriptJobCard job={job} nowMs={nowMs}/></LibraryVisibilityItem>;
        return (<>
          {visible.length > 0 && <ul className="mt-6 space-y-3">{visible.map(item)}</ul>}
          {jobs.old.length > 0 && (
            <details className="mt-6 rounded-lg border border-border p-3" data-testid="guiones-antiguos">
              <summary className="cursor-pointer text-sm font-medium text-ink-muted">Guiones antiguos sin terminar ({jobs.old.length})</summary>
              <p className="mt-2 text-xs text-ink-muted">Preparaciones de guion que no terminaron hace más de 7 días. No se borró nada.</p>
              <ul className="mt-3 space-y-3">{jobs.old.map(item)}</ul>
            </details>
          )}
        </>);
      })()}
      {historyState.kind === "error" ? (
        <div className="mt-4">
          <Alert tone="danger" role="alert">
            No se pudo cargar tu historial. Si acabas de crear una solicitud, no se perdió —
            recarga la página en un momento. Si el problema sigue, contacta al soporte.
          </Alert>
        </div>
      ) : historyState.kind === "empty" ? ((scriptJobs?.length || scriptJobsError) ? null : (
        <div className="mt-10">
          <EmptyState
            icon={
              <svg width="22" height="22" viewBox="0 0 20 20" fill="currentColor" aria-hidden="true">
                <path d="M10 3a1 1 0 011 1v5h5a1 1 0 110 2h-5v5a1 1 0 11-2 0v-5H4a1 1 0 110-2h5V4a1 1 0 011-1z" />
              </svg>
            }
            title="Todavía no has creado ningún contenido"
            description="Crea tu primera solicitud y podrás seguir su progreso desde aquí."
            action={<LinkButton href="/dashboard#crear" className="min-h-11">Crear contenido</LinkButton>}
          />
        </div>
      )) : (() => {
        return <ProjectsSection requests={historyState.requests} filter={projectFilter} nowMs={nowMs} videoUrlByPath={videoUrlByPath} avatarRecoveries={avatarRecoveries} />;
      })()}
      </LibraryVisibility>
    </div>
  );
}
