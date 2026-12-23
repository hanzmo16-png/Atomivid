import { notFound, redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { canAccessLongFormBeta } from "@/lib/video/long-form/private-access";
import { lookupConfigurableRequest } from "@/lib/video/long-form/configure-lookup";
import { narrativeTiming } from "@/lib/video/long-form/creative-direction";
import { editorialApprovalError } from "@/lib/video/long-form/editorial";
import {
  VISUAL_STRATEGIES,
  type ProductionPlan,
  type VisualStrategy,
} from "@/lib/video/long-form/production-plan";
import { ConfigureProduction } from "./ConfigureProduction";
import { DurationNotice } from "./DurationNotice";
import { defaultPackaging, isOwnChannelAccount } from "@/lib/video/long-form/packaging";
import { PRODUCT_DEFAULT_PLAN_VERSION, usesAnchoredVisuals } from "@/lib/video/long-form/production-plan-types";
import { configurePlansWithMaterial, createMaterialSearchCache, materialCheckProviderWithDeadline, type MaterialPlanCheck } from "@/lib/video/long-form/material-plan";
import { cinematicV6Enabled } from "@/lib/video/long-form/cinematic-v6-access";
import { recraftAllowedFor } from "@/lib/video/recraft-access";
import { fluxAllowedFor } from "@/lib/video/flux-images";
import { createServiceClient } from "@/lib/supabase/service";
import { canCurateAssets } from "@/lib/video/long-form/asset-curation";
import type { ProductionPlanBeatInput } from "@/lib/video/long-form/production-plan";
import { strategyPreflight, visualBlockMessage, visualCheck, VISUAL_CHECK_UNAVAILABLE, type StrategyPreflight, type VisualCheck } from "@/lib/video/long-form/production-preflight";
import { budgetsForPlans, loadScriptSpentUsd } from "@/lib/video/long-form/worker-budget-preview";

/** Las búsquedas gratuitas de material (material-plan.ts) tienen su propio plazo, por debajo de este. */
export const maxDuration = 120;


/**
 * Pasos 3-9 del contrato de Long Form: revisar el guion, elegir estrategia
 * visual, ver el plan (conteos + costo estimado) y confirmar. Los 3 planes
 * se calculan aquí, en el servidor, con el MISMO motor que después ejecuta
 * el worker — sin red y sin gasto. El cliente solo elige cuál mostrar;
 * confirm-production recalcula el elegido server-side al confirmar.
 */
export default async function ConfigureLongFormProductionPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) redirect("/login");
  const lookup = await lookupConfigurableRequest(supabase, user, id, canAccessLongFormBeta(user));
  if (lookup.kind === "not_found") notFound();
  if (lookup.kind === "redirect") redirect(lookup.to);
  const data = lookup.data;

  const script = data.script_json;
  const editorialError = editorialApprovalError(script);
  if (editorialError) return <div className="mx-auto max-w-2xl"><h1 className="text-2xl font-bold">Revisión editorial pendiente</h1><p role="alert" className="mt-4">{editorialError}</p></div>;
  const direction = script.editorial?.version === "editorial-v2" ? script.editorial.creativeDirection : undefined;
  // Portada y miniatura: activadas por defecto solo en los canales propios de Hans (ver packaging.ts).
  const ownChannel = isOwnChannelAccount(user);
  const beats = script.beats.map((b) => ({ id: b.id, type: b.type, purpose: b.purpose, narration: b.narration, visuals: b.visuals }));
  // Misma decisión de versión que confirm-production: v3 por defecto, v6 solo para cuentas habilitadas.
  const cinematicV6 = cinematicV6Enabled(user);
  // Material de archivo (incidente 2026-10-28): las MISMAS búsquedas gratuitas que el inicio, antes de confirmar. Una
  // caché para todas las estrategias (y para Recraft); Equilibrado/Cinemático cubren las carencias con imágenes IA
  // ya preciadas en su plan, Económico las muestra como impedimento.
  const footageProvider = materialCheckProviderWithDeadline();
  const searchCache = createMaterialSearchCache();
  const planInput = { script, topic: data.topic, durationSeconds: data.duration_seconds, cinematicV6, footageProvider, searchCache };
  const recraftAllowed = recraftAllowedFor(user);
  const fluxAllowed = fluxAllowedFor(user);
  const [withMaterial, recraftWithMaterial, fluxWithMaterial] = await Promise.all([
    configurePlansWithMaterial(planInput),
    recraftAllowed ? configurePlansWithMaterial({ ...planInput, imageProvider: "recraft" }) : Promise.resolve(undefined),
    fluxAllowed ? configurePlansWithMaterial({ ...planInput, imageProvider: "flux" }) : Promise.resolve(undefined),
  ]);
  const results = withMaterial.results;
  const plans = Object.fromEntries(VISUAL_STRATEGIES.map((s) => [s, results[s].plan])) as Record<VisualStrategy, ProductionPlan>;
  const engine = results.balanced;
  // Pre-flight (read-only, server-side): same capacity rule as the start click and same visual gate as the worker.
  const service = createServiceClient();
  // «Imágenes IA con Recraft» (pilot account or general release): the same plans priced/pinned for Recraft, and their
  // own pre-flight (Recraft supply) — shown only when the creator picks it; confirm-production recomputes server-side.
  const recraftPlans = recraftWithMaterial ? Object.fromEntries(Object.entries(recraftWithMaterial.results)
    .map(([s, r]) => [s, r.plan])) as Record<VisualStrategy, ProductionPlan> : undefined;
  // «Imágenes IA con FLUX» (second selectable provider): same plans priced/pinned for FLUX, with their own pre-flight.
  const fluxPlans = fluxWithMaterial ? Object.fromEntries(Object.entries(fluxWithMaterial.results)
    .map(([s, r]) => [s, r.plan])) as Record<VisualStrategy, ProductionPlan> : undefined;
  let scriptSpent: number | { error: string };
  try {
    scriptSpent = await loadScriptSpentUsd(service, id);
  } catch (error) {
    scriptSpent = { error: error instanceof Error ? error.message : "gasto del guion" };
  }
  const check = async (set: Record<VisualStrategy, ProductionPlan>, material: Record<VisualStrategy, MaterialPlanCheck>) => {
    const budgets = await budgetsForPlans(service, set, scriptSpent, id);
    return Object.fromEntries(await Promise.all(VISUAL_STRATEGIES.map(async (strategy) =>
      [strategy, await strategyPreflight(service, { strategy, plan: set[strategy], scriptJson: script, requestId: id, workerBudget: budgets[strategy], material: material[strategy] })]))) as Record<VisualStrategy, StrategyPreflight>;
  };
  const [preflight, recraftPreflight, fluxPreflight] = await Promise.all([check(plans, withMaterial.material),
    recraftPlans && recraftWithMaterial ? check(recraftPlans, recraftWithMaterial.material) : Promise.resolve(undefined),
    fluxPlans && fluxWithMaterial ? check(fluxPlans, fluxWithMaterial.material) : Promise.resolve(undefined)]);
  const visual = await visualCheck(service, { requestId: id, plan: plans.balanced, beats: beats as ProductionPlanBeatInput[], topic: script.topic || data.topic })
    .catch((): VisualCheck => ({ applies: true, ready: false, codes: [VISUAL_CHECK_UNAVAILABLE], missingHeroIdentities: 0, missingHeroEvidence: 0, textCardRatio: null, maxTextCardRatio: 0.25, verifiedAssets: 0 }));
  // Datos originales del formulario (lectura del propio dueño, RLS) para «Cambiar duración»; sin ellos, solo el tema.
  const { data: sourceJob } = await supabase.from("documentary_script_jobs").select("input").eq("request_id", id).eq("user_id", user.id).maybeSingle();
  const formFields = (sourceJob?.input as { fields?: Record<string, unknown> } | null)?.fields ?? null;
  const summary = {
    modality: "Documental largo (Long Form, 16:9)",
    engine: engine.engine === "cinematic-v6" ? "Cinematic V6 (plan v6)" : `Plan estándar (v${plans.balanced.version})`,
    requestedSeconds: data.duration_seconds ?? null,
    voice: plans.balanced.providers.voice === "elevenlabs" ? "ElevenLabs · la voz que elijas abajo (predeterminada del producto si no eliges)" : plans.balanced.providers.voice,
    curationPath: visual.applies && canCurateAssets(user) ? `/dashboard/admin/curation/${id}` : null,
  };

  return (
    <div className="mx-auto w-full max-w-2xl">
      <h1 className="text-2xl font-bold text-ink">Configurar producción</h1>
      <p className="mt-1 break-words text-sm text-ink-muted">{data.topic}</p>
      <DurationNotice requestedSeconds={data.duration_seconds ?? null} estimatedSeconds={plans.balanced.durationSeconds} fields={formFields} topic={data.topic} />
      {script.editorial && <section aria-label="Revisión del guion" className="mt-4 rounded-lg border border-border p-4 text-sm">
        <p className="font-medium">Revisión editorial completada{script.editorial.corrected ? " después de una corrección" : ""}</p>
        <p className="mt-2 text-ink-muted">Se revisaron la progresión, las repeticiones y la resolución de la promesa. Es una revisión automática; no garantiza la retención de audiencia ni sustituye la verificación de fuentes.</p>
        <details className="mt-2"><summary className="cursor-pointer">Ver estructura narrativa</summary>
          <p className="mt-2">Pregunta: {script.editorial.storyPlan.centralQuestion}</p>
          <p>Primera respuesta: {script.editorial.storyPlan.firstAnswer}</p>
          <p>Resolución: {script.editorial.storyPlan.endingAnswer}</p>
        </details>
        {direction && <details className="mt-2">
          <summary className="cursor-pointer">Ver dirección creativa</summary>
          <p className="mt-2">Título propuesto: {script.editorial.publicationTitle}</p>
          <p>Ángulo elegido: {direction.angles[direction.chosenAngle].premise}</p>
          <p>Por qué: {direction.selectionReason}</p>
          <p>Detalle propio: {direction.signatureDetail.quote}</p>
          <p>Frase compartible: {direction.shareableLine.quote}</p>
          <p>Memoria consultada: {script.editorial.historyCount ?? 0} guiones recientes de esta cuenta.</p>
          <p>Prueba del cambio de tema: {direction.cloneTest.whyThisStoryBreaks}</p>
          <p className="mt-2 font-medium">Ángulos considerados</p>
          <ol className="list-inside list-decimal">{direction.angles.map((a, i) => <li key={i}>
            {a.premise}{i === direction.chosenAngle ? " — elegido" : direction.finalists.includes(i) ? " — finalista" : " — descartado"}
          </li>)}</ol>
          <p className="mt-2">Debilidad: {direction.weakness}</p>
          <p>Evidencia útil: {direction.evidenceThatWouldHelp}</p>
          <p className="mt-2 font-medium">Tres pasajes que conviene preservar</p>
          <ul className="list-inside list-disc">{direction.protectInEdit.map((p, i) => <li key={i}>{p.quote}</li>)}</ul>
        </details>}
        {Array.isArray(script.sources) && script.sources.length > 0 && <details className="mt-2">
          <summary className="cursor-pointer">Ver referencias recuperadas</summary>
          <p className="mt-2 text-ink-muted">El guion utiliza fragmentos citados recuperados en la búsqueda. No se afirma haber leído las publicaciones completas.</p>
          <ul className="mt-2 list-inside list-disc">{script.sources.map(source => <li key={source.id}>
            {source.locator && /^https?:\/\//i.test(source.locator)
              ? <a className="underline" href={source.locator} target="_blank" rel="noopener noreferrer">{source.title}</a>
              : source.title}
          </li>)}</ul>
        </details>}
      </section>}

      {script.editorial?.version === "editorial-v2" && <details className="mt-4 rounded-lg border border-border p-4 text-sm">
        <summary className="cursor-pointer">Ver ritmo estimado del borrador</summary>
        <p className="mt-2 text-ink-muted">Estimaciones por palabras; los tiempos definitivos de capítulos dependen del audio y el montaje.</p>
        <ol className="mt-2 list-inside list-decimal">{narrativeTiming(script.beats).map(t => <li key={t.beatIndex}>
          {t.estimatedStartSeconds}–{t.estimatedEndSeconds} s: {script.editorial!.storyPlan.sections.find(s => s.beatIndex === t.beatIndex)?.newInformation}
        </li>)}</ol>
      </details>}

      <details className="mt-5 rounded-lg border border-border bg-surface p-4">
        <summary className="cursor-pointer text-sm font-medium text-ink">Revisar el guion ({script.beats.length} bloques)</summary>
        <ol className="mt-3 flex flex-col gap-3 text-sm text-ink-muted">
          {script.beats.map((beat, i) => (
            <li key={beat.id} className="break-words">
              <span className="font-medium text-ink">{i + 1}.</span> {beat.narration}
            </li>
          ))}
        </ol>
      </details>

      {cinematicV6 && <p role="status" className="mt-4 rounded-lg border border-border p-4 text-sm">
        {engine.engine === "cinematic-v6"
          ? "Cinematic V6 activo para este guion (plan v6). Requiere material verificado y curado para las escenas de identidad y prueba; si falta, la producción se detiene antes de cualquier gasto."
          : `Este guion se producirá con el plan estándar (v${PRODUCT_DEFAULT_PLAN_VERSION}): ${engine.reason}.`}
      </p>}

      <ConfigureProduction
        requestId={id}
        plans={plans}
        preflight={preflight}
        recraftPlans={recraftPlans}
        recraftPreflight={recraftPreflight}
        fluxPlans={fluxPlans}
        fluxPreflight={fluxPreflight}
        visual={visual}
        summary={summary}
        visualBlockText={visual.ready ? null : visualBlockMessage(visual)}
        ownChannel={ownChannel}
        language={data.language === "en" ? "en" : "es"}
        topic={data.topic}
        publicationTitle={script.editorial?.version === "editorial-v2" && typeof script.editorial.publicationTitle === "string" ? script.editorial.publicationTitle : null}
        defaultPackaging={usesAnchoredVisuals(plans.balanced) ? defaultPackaging({ topic: script.topic || data.topic, ownChannel }) : undefined}
      />
    </div>
  );
}
