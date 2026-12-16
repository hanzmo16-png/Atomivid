import Link from "next/link";
import { notFound } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { createServiceClient } from "@/lib/supabase/service";
import { canAccessLongFormBeta } from "@/lib/video/long-form/private-access";
import { configuredScriptCostCeilings } from "@/lib/video/long-form/script-cost-config";
import { normalQuotaPreview, type NormalQuotaPreview } from "@/lib/billing/quota";
import { PlanQuotaNote } from "@/app/dashboard/new/PlanQuotaNote";
import { categoriesFor, initialInput, isCategoryId } from "@/lib/commercial/categories";
import { BriefBuilder } from "@/components/commercial/BriefBuilder";
import { THEME } from "@/components/commercial/CategoryGrid";

/**
 * Paso 2 del flujo comercial: formulario de la categoría. Mismos permisos que los motores (Long Form exige
 * canAccessLongFormBeta, igual que /dashboard/long-form/new). El costo mostrado sale solo de datos del servidor:
 * techo del guion Long Form configurado y cuota del plan. Nada se crea ni se cobra aquí.
 */
export default async function CategoriaPage({ params, searchParams }: {
  params: Promise<{ categoria: string }>;
  searchParams: Promise<{ idea?: string }>;
}) {
  const { categoria } = await params;
  const { idea } = await searchParams;
  if (!isCategoryId(categoria)) notFound();
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  const category = categoriesFor({ longForm: canAccessLongFormBeta(user) }).find((c) => c.id === categoria)!;
  if (!category.available) notFound();

  let ceilings: Record<number, number> = {};
  if (category.engines.includes("long_form")) {
    try { ceilings = configuredScriptCostCeilings().ceilings; } catch { ceilings = {}; }
  }
  let quota: NormalQuotaPreview | null = null;
  if (user && category.engines.includes("reel")) {
    try { quota = await normalQuotaPreview(createServiceClient(), user.id, user); } catch { quota = null; }
  }
  const t = THEME[category.theme];
  const topic = typeof idea === "string" ? idea.slice(0, 200) : "";

  return (
    <div>
      <nav aria-label="Ruta" className="mb-4 flex flex-wrap items-center gap-x-2 text-sm text-ink-muted">
        <Link href="/dashboard/crear" className="inline-flex min-h-11 items-center hover:text-ink">← Categorías</Link>
      </nav>
      <header className="mb-6">
        <p className={`text-[11px] font-semibold uppercase tracking-[0.28em] ${t.accent}`}>{category.eyebrow}</p>
        <h1 className="mt-2 text-2xl font-semibold tracking-tight text-ink sm:text-3xl">{category.title}</h1>
        <p className="mt-2 max-w-2xl text-sm leading-relaxed text-ink-muted">{category.pitch}</p>
      </header>
      <BriefBuilder ownerId={user?.id??""} category={category} initial={initialInput(category.id, topic)} scriptCeilings={ceilings}
        reelNote={<PlanQuotaNote preview={quota} />} />
    </div>
  );
}
