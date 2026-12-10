import Link from "next/link";
import { Card } from "@/components/ui/Card";
import { Badge } from "@/components/ui/Badge";
import { resumeQueuedScriptJob, retryFailedScriptJob } from "@/app/dashboard/long-form/new/actions";
import { scriptJobView, type ScriptJobSummary } from "@/lib/video/long-form/script-job-types";
import { deleteLibraryItems, startFreshScriptJobAction } from "@/app/dashboard/library-actions";
import { ConfirmSubmit, SelectForDelete } from "@/components/library/LibraryControls";
import { scriptJobLibraryActions, scriptJobNextStep } from "@/lib/video/library-view";
export function ScriptJobCard({job,nowMs}:{job:ScriptJobSummary;nowMs:number}) {
 const view=scriptJobView(job,nowMs);
 const lib=scriptJobLibraryActions(job), nextStep=scriptJobNextStep(job,view.action);
 return <Card className="p-4 sm:p-5">
  <div className="flex flex-wrap items-center justify-between gap-3">
   <Link href={`/dashboard/long-form/jobs/${job.id}`} className="font-medium text-ink hover:text-accent">{job.topic}</Link>
   <Badge tone={view.kind==="technical"?"danger":view.kind?"warning":view.refresh?"info":"warning"}>{view.label}</Badge>
  </div>
  {/* La duración pedida, a la vista desde el primer momento (incidente Anunnaki: 7 min en lugar de 30, visto tarde). */}
 <p className="mt-2 text-sm text-ink-muted">{job.duration_minutes != null && job.duration_minutes !== "" ? <><strong className="text-ink">{job.duration_minutes} min</strong> · </> : null}{job.stage} · {new Date(job.created_at).toLocaleString("es-MX")}</p>
  {view.message ? <p className="mt-2 text-sm text-warning" role="status">{view.message}</p> :
   <p className="mt-2 text-sm text-ink-muted">Tu trabajo está guardado. Puedes salir y volver a consultar el progreso aquí.</p>}
  {nextStep ? <p className="mt-2 text-sm text-ink-muted" data-testid="siguiente-paso">{nextStep}</p> : null}
  {job.status==="queued" && (job.error_message || nowMs-Date.parse(job.updated_at)>90000) ?
   <form action={resumeQueuedScriptJob} className="mt-3"><input type="hidden" name="job_id" value={job.id}/>
    <button type="submit" className="rounded-md bg-accent px-3 py-2 text-sm text-accent-ink">Reactivar trabajo guardado</button>
   </form>:null}
  {view.action ?
   <form action={retryFailedScriptJob} className="mt-3"><input type="hidden" name="job_id" value={job.id}/>
    <button type="submit" className="rounded-md bg-accent px-3 py-2 text-sm text-accent-ink">{view.action}</button>
   </form>:null}
  {lib.deletable || lib.freshStart ? <div className="mt-3 flex flex-wrap items-center gap-3 border-t border-border pt-3">
   {lib.deletable ? <SelectForDelete name="script_job_id" value={job.id} label={job.topic}/> : null}
   {lib.freshStart ? <form action={startFreshScriptJobAction}><input type="hidden" name="job_id" value={job.id}/>
    <ConfirmSubmit message={lib.freshStartConfirm} className="min-h-11 rounded-md border border-border-strong px-3 py-2 text-sm text-ink hover:border-accent-border">Empezar desde cero</ConfirmSubmit>
   </form> : null}
   {lib.deletable ? <form action={deleteLibraryItems}><input type="hidden" name="script_job_id" value={job.id}/>
    <ConfirmSubmit message={lib.deleteConfirm(job.topic)} className="min-h-11 rounded-md px-3 py-2 text-sm text-danger hover:bg-surface">Eliminar</ConfirmSubmit>
   </form> : null}
  </div> : null}
  {job.status==="completed" ? <Link href={`/dashboard/long-form/configure/${job.request_id}`} className="mt-3 inline-block text-accent underline">Revisar y configurar producción</Link>:null}
 </Card>;
}
