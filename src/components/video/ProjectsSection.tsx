import Link from "next/link";
import type { ComponentProps } from "react";
import { RequestCard } from "@/components/video/RequestCard";
import { ProjectCard } from "@/components/video/ProjectCard";
import { splitHistory } from "@/components/dashboard/simple-create/home";
import { requestLibraryActions } from "@/lib/video/library-view";
import { applyProjectFilter, type ProjectFilter } from "@/lib/video/project-library";
import type { VideoRequestSummary } from "@/lib/video/request-view";

/** «Mis proyectos» / «Archivados»: pestañas, búsqueda, filtro por estado, orden y tarjetas compactas. */
export function ProjectsSection({ requests, filter, nowMs, videoUrlByPath, avatarRecoveries }: {
  requests: readonly (VideoRequestSummary & { archived_at?: string | null })[];
  filter: ProjectFilter; nowMs: number;
  videoUrlByPath: { get(path: string): string | null | undefined };
  avatarRecoveries: { get(id: string): ComponentProps<typeof RequestCard>["avatarRecovery"] };
}) {
  const f = filter;
  const { items, counts } = applyProjectFilter(requests, f);
  const back = f.vista === "archivados" ? "vista=archivados" : "";
  const tab = (v: "activos" | "archivados", label: string, n: number) => (
    <Link href={v === "archivados" ? "/dashboard?vista=archivados#proyectos" : "/dashboard#proyectos"} aria-current={f.vista === v ? "page" : undefined}
      className={`min-h-11 rounded-md px-3 py-2 ${f.vista === v ? "bg-accent text-accent-ink" : "border border-border text-ink"}`} data-testid={`proyectos-${v}`}>{label} ({n})</Link>
  );
  // En curso: la tarjeta completa (progreso en vivo). Todo lo demás: tarjeta compacta con menú de acciones.
  const card = (req: (typeof items)[number]) => (
    <li key={req.id}>
      {req.status === "processing"
        ? <RequestCard request={req} videoUrl={req.video_path ? videoUrlByPath.get(req.video_path) : null} nowMs={nowMs} avatarRecovery={avatarRecoveries.get(req.id)} />
        : <ProjectCard request={req} videoUrl={req.video_path ? videoUrlByPath.get(req.video_path) : null} archived={!!req.archived_at} back={back}
            deletable={requestLibraryActions(req, nowMs).deletable} deleteConfirm={requestLibraryActions(req, nowMs).deleteConfirm(req.topic ?? "este proyecto")} />}
    </li>
  );
  const { visible, old } = f.vista === "activos" && f.estado === "todos" && !f.q ? splitHistory(items, nowMs) : { visible: items, old: [] as typeof items };
  return (<>
    <nav className="mt-6 flex flex-wrap gap-2 text-sm" aria-label="Vista de proyectos">{tab("activos", "Mis proyectos", counts.activos)}{tab("archivados", "Archivados", counts.archivados)}</nav>
    <form method="get" action="/dashboard#proyectos" className="mt-3 grid gap-2 text-sm sm:grid-cols-[1fr_auto_auto_auto]" role="search" data-testid="proyectos-filtros">
      {f.vista === "archivados" && <input type="hidden" name="vista" value="archivados" />}
      <input type="search" name="q" defaultValue={f.q} placeholder="Buscar por título" aria-label="Buscar proyectos" className="min-h-11 rounded-md border border-border-strong bg-surface-raised px-3" />
      <select name="estado" defaultValue={f.estado} aria-label="Filtrar por estado" className="min-h-11 rounded-md border border-border-strong bg-surface-raised px-2">
        <option value="todos">Todos</option><option value="listos">Listos</option><option value="en_curso">En curso</option><option value="incompletos">Guion listo sin producir</option><option value="fallidos">Con error</option>
      </select>
      <select name="orden" defaultValue={f.orden} aria-label="Ordenar" className="min-h-11 rounded-md border border-border-strong bg-surface-raised px-2">
        <option value="recientes">Más recientes</option><option value="antiguos">Más antiguos</option><option value="titulo">Título (A–Z)</option><option value="duracion">Más largos</option>
      </select>
      <button type="submit" className="min-h-11 rounded-md border border-border-strong px-3 text-ink">Aplicar</button>
    </form>
    {items.length === 0 && <p className="mt-4 text-sm text-ink-muted" data-testid="proyectos-vacio">{f.vista === "archivados" ? "No tienes proyectos archivados" : "No hay proyectos"}{f.q || f.estado !== "todos" ? " con estos filtros" : ""}.</p>}
    {visible.length > 0 && <ul className="mt-4 space-y-3">{visible.map(card)}</ul>}
    {old.length > 0 && (
      <details className="mt-6 rounded-lg border border-border p-3" data-testid="proyectos-antiguos">
        <summary className="cursor-pointer text-sm font-medium text-ink-muted">Proyectos antiguos sin terminar ({old.length})</summary>
        <p className="mt-2 text-xs text-ink-muted">Pruebas y producciones que no terminaron hace más de 7 días. No se borró nada.</p>
        <ul className="mt-3 space-y-3">{old.map(card)}</ul>
      </details>
    )}
  </>);
}
