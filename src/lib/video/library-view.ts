/** Which library actions a card offers. Display only: the server actions re-check everything. */
import type { ScriptJobSummary } from "./long-form/script-job-types";
import type { VideoRequestSummary } from "./request-view";

const deleteConfirm = (topic: string) =>
  `¿Eliminar «${topic.slice(0, 80)}» de tu biblioteca? No se puede deshacer. No se borra ningún video terminado ni el registro de gasto.`;

export function scriptJobLibraryActions(job: Pick<ScriptJobSummary, "status">) {
  return {
    deletable: job.status === "failed" || job.status === "queued",
    freshStart: job.status === "failed",
    freshStartConfirm: "Se creará un guion nuevo desde el principio, sin reutilizar nada del intento fallido (ni su plan ni sus respuestas guardadas). " +
      "Esto vuelve a usar el proveedor de IA desde cero. El intento fallido se quitará de tu biblioteca. ¿Continuar?",
    deleteConfirm,
  };
}

export function requestLibraryActions(req: Pick<VideoRequestSummary, "status" | "video_path">) {
  return { deletable: ["failed", "pending", "script_ready"].includes(req.status) && !req.video_path, deleteConfirm };
}

/** One clear next step under a failed or stuck preparation (P0: «el error no decía qué hacer»). */
export function scriptJobNextStep(job: Pick<ScriptJobSummary, "status">, retryAction: string | null): string | null {
  if (job.status !== "failed") return null;
  return retryAction
    ? `Qué puedes hacer: «${retryAction}» continúa desde lo guardado sin volver a pagar lo que ya se generó; «Empezar desde cero» crea un guion nuevo sin reutilizar nada; «Eliminar» lo quita de tu biblioteca.`
    : "Se agotaron los reintentos de este intento. Qué puedes hacer: «Empezar desde cero» crea un guion nuevo sin reutilizar nada del intento fallido, o «Eliminar» lo quita de tu biblioteca.";
}
