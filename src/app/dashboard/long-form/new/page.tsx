import { notFound } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { canAccessLongFormBeta } from "@/lib/video/long-form/private-access";
import { Card } from "@/components/ui/Card";
import { Alert } from "@/components/ui/Alert";
import { Field, INPUT_CLASS } from "@/components/ui/Field";
import { createLongFormVideoRequest } from "./actions";
import { SubmitButton } from "./SubmitButton";
import { ScriptCostNote } from "./ScriptCostNote";
import { configuredScriptCostCeilings } from "@/lib/video/long-form/script-cost-config";
import { DOCUMENTARY_NICHES, isDocumentaryNiche, NICHE_PROFILES } from "@/lib/video/long-form/niche-profiles";

// QA real (2026-09-25, "GENERAR GUION NO HACE NADA EN PRODUCTION"): sin
// esto, el Server Action de este formulario quedaba al límite por defecto
// de la plataforma — exactamente la misma causa raíz, con el mismo
// comentario, que ya se documentó y corrigió para el guion de Reel (ver
// export const maxDuration en src/app/api/generate/[id]/script/route.ts).
// generateDocumentaryScript() pide hasta 8000 tokens de salida (4x el
// guion de Reel) en una sola llamada real a Claude — sin este límite
// explícito, Vercel cortaba la función a medias antes de que
// createLongFormVideoRequest llegara a insertar la fila o a su propio
// catch/redirect de error, así que Hans no veía ni éxito ni error: el
// submit se veía como si "no hiciera nada" (confirmado leyendo
// producción: cero filas mode='long_form' existen). Los Server Actions
// heredan el maxDuration de la página que los invoca (ver docs de Next.js
// para "Server Actions" bajo maxDuration), no el de actions.ts.
// Sonnet 5 shares output tokens with reasoning; allow the bounded response and
// the existing single duration correction to finish before Vercel interrupts.
export const maxDuration = 300;

/** Self-service documentary: retrieved evidence → narrative plan → writer → critic. */
export default async function NewLongFormVideoPage({
  searchParams,
}: {
  searchParams: Promise<{
    error?: string;
    topic?: string;
    duration_minutes?: string;
    sources?: string;
    open_questions?: string;
    language?: string;
    niche?: string;
    style_mode?: string;
  }>;
}) {
  // QA real (2026-09-25, "FORM STATE LOST ON ERROR"): tras un error
  // recuperable (validación, proveedor o DB), actions.ts reenvía los
  // mismos valores que el usuario ya escribió como query params — se usan
  // aquí como defaultValue para que nunca tenga que volver a escribir
  // tema/fuentes/preguntas. Sin submit previo, estos params no existen y
  // los campos quedan vacíos/con su default de siempre (7 minutos).
  const { error, topic, duration_minutes: durationMinutes, sources, open_questions: openQuestions, language, niche, style_mode: styleMode } = await searchParams;
  const initialNiche = isDocumentaryNiche(niche) ? niche : "general";
  const initialStyleMode = styleMode === "entertainment" ? "entertainment" : "documentary";
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!canAccessLongFormBeta(user)) {
    notFound();
  }

  return (
    <div className="mx-auto max-w-2xl">
      <h1 className="text-2xl font-bold text-ink">Nuevo video de YouTube</h1>
      <p className="mt-1 text-sm text-ink-muted">
        Escribe la idea. ATOMICVID investiga, escribe el guion y te lo muestra antes de producir nada.
      </p>

      {error && (
        <div className="mt-4">
          <Alert tone="danger" role="alert">
            <span className="[&::first-letter]:uppercase">{error.replaceAll("+", " ")}</span>
          </Alert>
        </div>
      )}

      <Card className="mt-6 p-6">
        <form action={createLongFormVideoRequest} className="space-y-4">
          <Field id="topic" label="¿De qué trata tu video?">
            <input
              id="topic"
              name="topic"
              type="text"
              required
              maxLength={200}
              defaultValue={topic ?? ""}
              className={INPUT_CLASS}
              placeholder="Ej. Los grandes misterios del universo que la ciencia todavía no puede explicar"
            />
          </Field>

          <Field
            id="niche"
            label="Enfoque documental (opcional)"
            hint="Adapta la estructura narrativa, fotografía, ritmo y música al género del documental."
          >
            <select id="niche" name="niche" defaultValue={initialNiche} className={INPUT_CLASS}>
              <option value="general">{NICHE_PROFILES.general.labelEs}</option>
              {DOCUMENTARY_NICHES.filter((n) => n !== "general").map((id) => (
                <option key={id} value={id}>
                  {NICHE_PROFILES[id].labelEs}
                </option>
              ))}
            </select>
          </Field>

          <Field
            id="style_mode"
            label="Estilo narrativo (opcional)"
            hint="Entretenimiento cinematográfico usa Gemini para el guion, gancho de 5 s, bucles de curiosidad, voz Brian y mezcla con ducking dinámico."
          >
            <select id="style_mode" name="style_mode" defaultValue={initialStyleMode} className={INPUT_CLASS}>
              <option value="documentary">Documental clásico</option>
              <option value="entertainment">Entretenimiento cinematográfico (V6 · Gemini · Brian)</option>
            </select>
          </Field>

          <Field id="language" label="Idioma de la narración">
            <select id="language" name="language" required defaultValue={language === "en" ? "en" : "es"} className={INPUT_CLASS}>
              <option value="es">Español</option>
              <option value="en">Inglés</option>
            </select>
          </Field>

          {/* Sin valor por defecto (incidente Anunnaki, 2026-11-07): un «7» ya escrito se enviaba sin que el cliente lo
              eligiera y el documental de 30 min salía de 7. La duración se escribe siempre a propósito. */}
          <Field id="duration_minutes" label="Duración (minutos)" hint="Escribe entre 3 y 30 (formatos habituales: 5, 10, 20 o 30 min). Más minutos tardan más y cuestan más.">
            <input
              id="duration_minutes"
              name="duration_minutes"
              type="number"
              inputMode="numeric"
              required
              min={3}
              max={30}
              step={1}
              placeholder="Ej.: 10"
              defaultValue={durationMinutes ?? ""}
              className={INPUT_CLASS}
            />
          </Field>

          <Field
            id="voice_id"
            label="Voz de narración (calibración de duración)"
            hint="Determina el ritmo real de palabras por minuto para ajustar la extensión exacta del guion."
          >
            <select
              id="voice_id"
              name="voice_id"
              defaultValue="nPczCjzI2devNBz1zQrb"
              className={INPUT_CLASS}
            >
              <option value="nPczCjzI2devNBz1zQrb">Brian — documental (140 palabras/min en ES)</option>
              <option value="">Elegir más adelante (ritmo conservador)</option>
            </select>
          </Field>

          {/* Opciones avanzadas (T-LF100, interfaz sencilla): plegadas por defecto; abiertas si ya traen valores (reenvío tras un error). */}
          <details className="rounded-md border border-border px-3 py-2" open={Boolean(sources || openQuestions) || undefined}>
            <summary className="cursor-pointer text-sm font-medium text-ink">Opciones avanzadas (opcional)</summary>
            <div className="mt-3 space-y-4">
          <Field
            id="sources"
            label="Referencias para investigar (opcional)"
            hint='La aplicación busca fuentes automáticamente. Puedes orientar la búsqueda con una referencia por línea: "Título | URL | nota".'
          >
            <textarea
              id="sources"
              name="sources"
              maxLength={12000}
              rows={6}
              defaultValue={sources ?? ""}
              className={`${INPUT_CLASS} font-mono text-base sm:text-xs`}
              placeholder={
                "Göbekli Tepe UNESCO World Heritage listing | https://whc.unesco.org/en/list/1572\n" +
                "Schmidt, K. — excavation reports | | resumen de hallazgos 1995-2014"
              }
            />
          </Field>

          <Field id="open_questions" label="Preguntas abiertas o debatidas (opcional)" hint="Una por línea — se presentan como abiertas, nunca como hecho.">
            <textarea
              id="open_questions"
              name="open_questions"
              maxLength={4000}
              rows={3}
              defaultValue={openQuestions ?? ""}
              className={`${INPUT_CLASS} font-mono text-base sm:text-xs`}
            />
          </Field>
            </div>
          </details>

          <ScriptCostNote
            ceilings={configuredScriptCostCeilings().ceilings}
            initialMinutes={Number(durationMinutes) || 0}
          />
          <SubmitButton />
          <p className="text-xs text-ink-faint">
            Escribir el guion tarda unos minutos y usa créditos del proveedor. La voz y las imágenes solo se producen después de
            que revises el guion y confirmes el costo.
          </p>
        </form>
      </Card>
    </div>
  );
}
