import Link from "next/link";
import { createClient } from "@/lib/supabase/server";
import { canAccessLongFormBeta } from "@/lib/video/long-form/private-access";
import { categoriesFor } from "@/lib/commercial/categories";
import { CategoryGrid } from "@/components/commercial/CategoryGrid";

/** Paso 1 del flujo comercial: elegir qué clase de video producir. Solo navegación; nada se crea aquí. */
export default async function CrearPage() {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  const categories = categoriesFor({ longForm: canAccessLongFormBeta(user) });
  return (
    <div>
      <nav aria-label="Ruta" className="mb-6 text-sm text-ink-muted">
        <Link href="/dashboard" className="inline-flex min-h-11 items-center hover:text-ink">← Inicio</Link>
      </nav>
      <CategoryGrid categories={categories} headingLevel="h1" />
    </div>
  );
}
