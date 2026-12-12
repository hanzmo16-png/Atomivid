/**
 * Panel → Mis proyectos: archivo REVERSIBLE (columna video_requests.archived_at, ya existente en producción), filtros,
 * búsqueda y orden. Puro (cliente, servidor y pruebas) salvo setRequestsArchived, que escribe SOLO archived_at de filas
 * del dueño. Archivar no borra archivos, enlaces, costos ni el libro de gastos; restaurar deja la fila como estaba.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

export type ProjectView = "activos" | "archivados";
export type ProjectStatus = "todos" | "listos" | "en_curso" | "fallidos" | "incompletos";
export type ProjectOrder = "recientes" | "antiguos" | "titulo" | "duracion";
export type ProjectFilter = { vista: ProjectView; q: string; estado: ProjectStatus; orden: ProjectOrder };
export const MAX_BULK_ARCHIVE = 50;
const STATUSES: ProjectStatus[] = ["todos", "listos", "en_curso", "fallidos", "incompletos"];
const ORDERS: ProjectOrder[] = ["recientes", "antiguos", "titulo", "duracion"];
const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v) ?? "";

/** Lee los parámetros de la URL con valores por defecto (nada inválido llega a la consulta). */
export function parseProjectFilter(sp: { vista?: string | string[]; q?: string | string[]; estado?: string | string[]; orden?: string | string[] }): ProjectFilter {
  const estado = one(sp.estado) as ProjectStatus, orden = one(sp.orden) as ProjectOrder;
  return {
    vista: one(sp.vista) === "archivados" ? "archivados" : "activos",
    q: one(sp.q).replace(/\s+/g, " ").trim().slice(0, 80),
    estado: STATUSES.includes(estado) ? estado : "todos",
    orden: ORDERS.includes(orden) ? orden : "recientes",
  };
}

/** Grupo visible de un estado de la base. */
export function statusGroup(status: string): Exclude<ProjectStatus, "todos"> {
  if (status === "completed") return "listos";
  if (status === "failed") return "fallidos";
  if (status === "script_ready") return "incompletos";
  return "en_curso";
}

const norm = (s: string) => s.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
type Row = { id: string; topic: string | null; status: string; created_at: string; duration_seconds?: number | null; archived_at?: string | null };

/** Proyectos de la vista elegida (activos o archivados), filtrados, buscados y ordenados; más los conteos por pestaña. */
export function applyProjectFilter<T extends Row>(rows: readonly T[], f: ProjectFilter): { items: T[]; counts: { activos: number; archivados: number } } {
  const counts = { activos: rows.filter((r) => !r.archived_at).length, archivados: rows.filter((r) => !!r.archived_at).length };
  const q = norm(f.q);
  const items = rows
    .filter((r) => (f.vista === "archivados" ? !!r.archived_at : !r.archived_at))
    .filter((r) => f.estado === "todos" || statusGroup(r.status) === f.estado)
    .filter((r) => !q || norm(r.topic ?? "").includes(q))
    .slice()
    .sort((a, b) => {
      if (f.orden === "titulo") return norm(a.topic ?? "").localeCompare(norm(b.topic ?? ""), "es") || a.id.localeCompare(b.id);
      if (f.orden === "duracion") return (Number(b.duration_seconds) || 0) - (Number(a.duration_seconds) || 0) || a.id.localeCompare(b.id);
      const d = Date.parse(b.created_at) - Date.parse(a.created_at);
      return (f.orden === "antiguos" ? -d : d) || a.id.localeCompare(b.id);
    });
  return { items, counts };
}

/** Un proyecto en producción no se archiva (se perdería de vista mientras gasta). Todo lo demás sí. */
export const canArchive = (status: string) => status !== "processing";

/**
 * Archiva (o restaura) proyectos del dueño. La condición va en la propia actualización: dueño, ids válidos, estado
 * distinto de «processing» y la marca en el estado contrario. Devuelve los ids que cambiaron; el resto se informa.
 */
export async function setRequestsArchived(userId: string, ids: readonly string[], archived: boolean, service: Pick<SupabaseClient, "rpc">, now = new Date()): Promise<{ changed: string[]; skipped: number }> {
  const valid = [...new Set(ids.filter((x) => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(x)))].slice(0, MAX_BULK_ARCHIVE);
  if (!/^[0-9a-f-]{36}$/i.test(userId) || !valid.length) return { changed: [], skipped: ids.length };
  // The RPC locks the request and checks open paid operations in the same transaction as the update.
  // Missing migration/permissions fail closed: no fallback to the unsafe table update.
  void now;
  const { data, error } = await service.rpc("set_owned_requests_archived", { p_owner: userId, p_ids: valid, p_archived: archived });
  if (error || !Array.isArray(data)) return { changed: [], skipped: ids.length };
  const changed = (data as { id: string }[]).map((r) => r.id);
  return { changed, skipped: ids.length - changed.length };
}

/** Texto del aviso tras archivar o restaurar. */
export function archiveNotice(kind: string | undefined, n: string | undefined, skipped: string | undefined): string | null {
  const c = Number(n) || 0, s = Number(skipped) || 0;
  if (kind !== "archivados" && kind !== "restaurados") return null;
  const base = kind === "archivados" ? `${c} proyecto(s) archivado(s). No se borró nada: están en «Archivados» y puedes restaurarlos.` : `${c} proyecto(s) restaurado(s) a «Mis proyectos».`;
  return s ? `${base} ${s} no se cambiaron (en producción, de otra cuenta o ya estaban así).` : base;
}
