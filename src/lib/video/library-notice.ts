import { LIBRARY_MESSAGES, type ItemOutcome } from "./library-actions";

/** Query string for the result of a library action: counts and at most one KNOWN reason (never free text). */
export function libraryResultQuery(results: ItemOutcome[], special?: "empty"): string {
  const p = new URLSearchParams();
  if (special) { p.set("library", special); return p.toString(); }
  const deleted = results.filter(r => r.outcome === "deleted").length, refused = results.filter(r => r.outcome === "refused");
  p.set("library", "done"); p.set("deleted", String(deleted)); p.set("refused", String(refused.length));
  const reason = refused[0]?.reason ?? results.find(r => r.reason)?.reason;
  const code = (Object.keys(LIBRARY_MESSAGES) as (keyof typeof LIBRARY_MESSAGES)[]).find(k => LIBRARY_MESSAGES[k] === reason);
  if (code) p.set("reason", code);
  return p.toString();
}

export type LibraryNotice = { tone: "success" | "warning" | "info"; text: string } | null;
/** Visible message for /dashboard?library=… Only counts and fixed messages are ever shown. */
export function libraryNotice(params: { library?: string; deleted?: string; refused?: string; reason?: string; fresh?: string }): LibraryNotice {
  if (params.fresh === "2") {
    const reason = params.reason && params.reason in LIBRARY_MESSAGES ? ` Motivo: ${LIBRARY_MESSAGES[params.reason as keyof typeof LIBRARY_MESSAGES]}` : "";
    return { tone: "info", text: `Se empezó un guion nuevo desde cero: no reutiliza nada del intento que falló. El intento anterior sigue en tu biblioteca.${reason}` };
  }
  if (params.fresh === "1") return { tone: "info", text: "Se empezó un guion nuevo desde cero: no reutiliza nada del intento que falló. El intento anterior se eliminó de tu biblioteca (el registro de gasto se conserva)." };
  if (params.library === "empty") return { tone: "info", text: "No seleccionaste ningún proyecto." };
  if (params.library !== "done") return null;
  const deleted = Math.max(0, Number(params.deleted) || 0), refused = Math.max(0, Number(params.refused) || 0);
  const reason = params.reason && params.reason in LIBRARY_MESSAGES ? LIBRARY_MESSAGES[params.reason as keyof typeof LIBRARY_MESSAGES] : null;
  const parts = [
    deleted ? `${deleted === 1 ? "Se eliminó 1 proyecto" : `Se eliminaron ${deleted} proyectos`}.` : "",
    refused ? `${refused === 1 ? "1 no se eliminó" : `${refused} no se eliminaron`}${reason ? `: ${reason}` : "."}` : reason && deleted ? reason : "",
  ].filter(Boolean);
  if (!parts.length) return { tone: "info", text: "No se eliminó nada." };
  return { tone: refused ? "warning" : "success", text: parts.join(" ") };
}
