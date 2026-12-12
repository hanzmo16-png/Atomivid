"use server";

import { after } from "next/server";
import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { createServiceClient } from "@/lib/supabase/service";
import { canAccessLongFormBeta } from "@/lib/video/long-form/private-access";
import { dispatchScriptJob } from "@/lib/video/long-form/script-job-dispatch";
import { deleteScriptJobs, deleteVideoRequests, startFreshScriptJob, MAX_BULK_DELETE } from "@/lib/video/library-actions";
import { libraryResultQuery } from "@/lib/video/library-notice";
import { MAX_BULK_ARCHIVE, setRequestsArchived } from "@/lib/video/project-library";

const ids = (formData: FormData, name: string) =>
  formData.getAll(name).map(v => String(v).trim()).filter(v => /^[0-9a-f-]{36}$/i.test(v)).slice(0, MAX_BULK_DELETE);

/** Eliminar uno o varios proyectos fallidos o incompletos (guiones y solicitudes). Todo se vuelve a comprobar en el
 * servidor con el dueño de cada fila; la confirmación de la interfaz no es una autorización. */
export async function deleteLibraryItems(formData: FormData) {
  const client = await createClient();
  const { data: { user } } = await client.auth.getUser();
  if (!user) redirect("/login");
  const service = createServiceClient();
  const jobIds = ids(formData, "script_job_id"), requestIds = ids(formData, "request_id");
  if (!jobIds.length && !requestIds.length) redirect(`/dashboard?${libraryResultQuery([], "empty")}#proyectos`);
  const results = [
    ...(jobIds.length ? await deleteScriptJobs(user.id, jobIds, service) : []),
    ...(requestIds.length ? await deleteVideoRequests(user.id, requestIds, service) : []),
  ];
  redirect(`/dashboard?${libraryResultQuery(results)}#proyectos`);
}

/** Empezar desde cero: trabajo nuevo, sin heredar el estado ni las respuestas guardadas del intento fallido. */
export async function startFreshScriptJobAction(formData: FormData) {
  const client = await createClient();
  const { data: { user } } = await client.auth.getUser();
  if (!user) redirect("/login");
  if (!canAccessLongFormBeta(user)) redirect("/dashboard");
  const id = ids(formData, "job_id")[0] ?? "";
  const result = await startFreshScriptJob(user.id, id, createServiceClient());
  if (result.outcome === "refused") redirect(`/dashboard?${libraryResultQuery([{ id, outcome: "refused", reason: result.reason }])}#proyectos`);
  if (result.status === "queued") after(() => dispatchScriptJob(result.id));
  // fresh=1: the failed attempt was removed; fresh=2: it stays visible (open charge, recovery budget, concurrent change).
  const kept = result.previous.outcome !== "deleted" ? `&fresh=2&${libraryResultQuery([result.previous])}` : "&fresh=1";
  redirect(`/dashboard?script_job=${encodeURIComponent(result.id)}${kept}`);
}

/** Archivar / restaurar (reversible): solo cambia archived_at de las solicitudes del dueño; nada se borra. */
async function setArchived(formData: FormData, archived: boolean) {
  const client = await createClient();
  const { data: { user } } = await client.auth.getUser();
  if (!user) redirect("/login");
  const requestIds = formData.getAll("request_id").map(v => String(v).trim()).slice(0, MAX_BULK_ARCHIVE);
  const back = String(formData.get("back") ?? "").startsWith("vista=archivados") ? "vista=archivados&" : "";
  const r = await setRequestsArchived(user.id, requestIds, archived, createServiceClient());
  redirect(`/dashboard?${back}archivo=${archived ? "archivados" : "restaurados"}&n=${r.changed.length}&omitidos=${r.skipped}#proyectos`);
}
export async function archiveLibraryItems(formData: FormData) { await setArchived(formData, true); }
export async function unarchiveLibraryItems(formData: FormData) { await setArchived(formData, false); }
