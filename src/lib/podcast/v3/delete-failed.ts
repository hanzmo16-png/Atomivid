/**
 * Eliminar un episodio de Podcast Video CON ERROR (orden del propietario, 4-dic-2026). Reglas:
 *  - Solo el dueño y solo episodios en estado «failed» (nunca en producción, autorizado, listo ni borrador).
 *  - Antes de borrar se guarda un respaldo recuperable (guion y configuración completos) en Storage privado y se
 *    comprueba que quedó escrito; sin respaldo no se borra nada.
 *  - El historial financiero nunca se borra: si el episodio tiene operaciones en su libro, NO se elimina la fila (la
 *    tabla de operaciones se borraría en cascada); se archiva y se conserva todo. Con operaciones reservadas o inciertas
 *    (cargos sin conciliar) no se toca nada.
 *  - El borrado es condicional (sigue «failed» en el momento de borrar): si alguien lo reintentó a la vez, no se borra.
 */
export type DeletableRow = { id: string; user_id: string; status: string; title: string; spec: unknown; estimate: unknown; [k: string]: unknown };
export type DeleteDeps = {
  load: (id: string) => Promise<DeletableRow | null>;
  /** Operaciones del libro del episodio (estado de cada una). null = no se pudo leer (falla cerrado). */
  ops: (id: string) => Promise<{ state: string }[] | null>;
  /** Escribe el respaldo y lo vuelve a leer; true solo si quedó íntegro. */
  backup: (path: string, json: string) => Promise<boolean>;
  /** Borra la fila solo si sigue «failed», es del dueño y no cambió desde que se leyó (misma `updated_at`: un reintento
   *  entre la lectura del libro y el borrado la cambia, y entonces no se borra nada). true si borró exactamente una. */
  remove: (id: string, updatedAt: unknown) => Promise<boolean>;
  archive: (id: string) => Promise<boolean>;
  now?: () => string;
};
export const backupPath = (userId: string, id: string) => `${userId}/podcast-studio/respaldos/${id}.json`;

export async function deleteFailedEpisode(userId: string, id: string, d: DeleteDeps): Promise<{ status: number; body: Record<string, unknown> }> {
  if (!/^[0-9a-f-]{36}$/i.test(id)) return { status: 400, body: { error: "Solicitud no válida." } };
  const row = await d.load(id);
  if (!row || row.user_id !== userId) return { status: 404, body: { error: "No encontramos ese episodio en tu cuenta." } };
  if (row.status !== "failed") return { status: 409, body: { error: "Solo se pueden eliminar episodios con error. Este no se tocó." } };
  const ops = await d.ops(id);
  if (ops === null) return { status: 503, body: { error: "No se pudo comprobar el historial de costos del episodio; no se eliminó nada. Inténtalo de nuevo." } };
  if (ops.some((o) => o.state === "reserved" || o.state === "uncertain")) return { status: 409, body: { error: "El episodio tiene cargos pendientes de conciliar; no se elimina hasta revisarlos. No se tocó nada." } };
  const path = backupPath(userId, id);
  const at = (d.now ?? (() => new Date().toISOString()))();
  if (!(await d.backup(path, JSON.stringify({ kind: "podcast-studio-episode-backup", deletedAt: at, episode: row }, null, 2)))) return { status: 503, body: { error: "No se pudo guardar el respaldo del guion y la configuración; no se eliminó nada." } };
  if (ops.length > 0) {
    // Hay historial de costos: se conserva (no se borra la fila); el episodio sale de la lista principal.
    if (!(await d.archive(id))) return { status: 409, body: { error: "No se pudo archivar (¿cambió de estado o ya estaba archivado?). No se borró nada.", backup: path } };
    return { status: 200, body: { ok: true, deleted: false, archived: true, backup: path, note: "Tenía historial de costos: se archivó y se conserva todo (no se borra el historial financiero)." } };
  }
  if (!(await d.remove(id, row.updated_at))) return { status: 409, body: { error: "El episodio cambió de estado mientras se eliminaba (¿se reintentó?). No se borró." } };
  return { status: 200, body: { ok: true, deleted: true, backup: path } };
}
