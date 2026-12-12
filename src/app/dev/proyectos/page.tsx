import { notFound } from "next/navigation";
import { ProjectsSection } from "@/components/video/ProjectsSection";
import { LibraryVisibility } from "@/components/library/LibraryVisibility";
import { parseProjectFilter } from "@/lib/video/project-library";
import type { VideoRequestSummary } from "@/lib/video/request-view";

/** Arnés visual de «Mis proyectos» (capturas antes/después): solo `next dev`, datos simulados, sin Supabase. */
const NOW = Date.parse("2026-12-12T20:00:00Z");
const r = (n: number, status: string, topic: string, daysAgo: number, dur: number, extra: Record<string, unknown> = {}) => ({
  id: `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`, status, topic, duration_seconds: dur, aspect_ratio: "16:9", mode: "long_form",
  created_at: new Date(NOW - daysAgo * 86400000).toISOString(), updated_at: new Date(NOW - daysAgo * 86400000).toISOString(),
  video_path: status === "completed" ? `demo/${n}.mp4` : null, error_message: status === "failed" ? "La producción no terminó" : null, archived_at: null, ...extra,
}) as unknown as VideoRequestSummary & { archived_at: string | null };
const ROWS = [
  r(1, "completed", "El pasillo del horror en la base Dulce", 2, 1800),
  r(2, "completed", "Área 51: lo que nadie te contó", 9, 600),
  r(3, "script_ready", "Razas alienígenas: los secretos de la 3ª, 4ª y 5ª dimensión", 1, 1800),
  r(4, "failed", "Luces sobre Phoenix (prueba)", 3, 300),
  r(5, "script_ready", "El caso Roswell", 20, 900, { archived_at: new Date(NOW).toISOString() }),
  r(6, "failed", "Prueba de voz", 30, 60, { archived_at: new Date(NOW).toISOString() }),
];
export default async function ProyectosHarness({ searchParams }: { searchParams: Promise<Record<string, string>> }) {
  if (process.env.NODE_ENV === "production") notFound();
  const filter = parseProjectFilter(await searchParams);
  return (
    <main className="mx-auto w-full min-w-0 max-w-3xl p-3 sm:p-6">
      <h2 id="proyectos" className="text-xl font-semibold text-ink">Mis proyectos</h2>
      <LibraryVisibility ownerId="harness" items={[]}>
        <ProjectsSection requests={ROWS} filter={filter} nowMs={NOW} videoUrlByPath={{ get: (path) => `http://localhost:3123/${path}` }} avatarRecoveries={{ get: () => undefined }} />
      </LibraryVisibility>
    </main>
  );
}
