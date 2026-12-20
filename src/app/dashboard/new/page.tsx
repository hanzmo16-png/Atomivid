import { createVideoRequest } from "./actions";
import { Card } from "@/components/ui/Card";
import { Alert } from "@/components/ui/Alert";
import { ContentTypeStep } from "./ContentTypeStep";
import { getFeatureFlags } from "@/lib/video/feature-flags";
import { recraftAllowedFor } from "@/lib/video/recraft-access";
import { fluxAllowedFor } from "@/lib/video/flux-images";
import { createClient } from "@/lib/supabase/server";
import { canPrepareAvatar } from "@/lib/video/avatar/private-access";
import { canAccessLongFormBeta } from "@/lib/video/long-form/private-access";
import { createServiceClient } from "@/lib/supabase/service";
import { normalQuotaPreview, type NormalQuotaPreview } from "@/lib/billing/quota";
import { PlanQuotaNote } from "./PlanQuotaNote";
import { categoriesFor, isCategoryId, parseReelPrefill } from "@/lib/commercial/categories";

const INCLUDES = [
  // The script source is chosen in the form; this static list must hold for both (T46 E).
  "Guion escrito por IA a partir de tu tema, o tu propio guion narrado tal cual",
  "Narración con voz natural en el idioma que elijas",
  "Clips e imágenes reales por escena",
  "Música de fondo con licencia comercial",
  "Subtítulos incrustados automáticamente",
  "Video vertical 1080×1920, listo para descargar",
];

export default async function NewVideoPage({
  searchParams,
}: {
  searchParams: Promise<{ error?: string; blocked?: string; formato?: string; idea?: string; modo?: string; estilo?: string; duracion?: string; idioma?: string; categoria?: string; reel_recovery_ref?: string; production_profile_ref?: string }>;
}) {
  const { error, blocked, formato, idea, modo, estilo, duracion, idioma, categoria, production_profile_ref, reel_recovery_ref } = await searchParams;
  // Categoría comercial (/dashboard/crear/<id>): precarga estilo, duración e idioma. Solo valores que el formulario ofrece.
  const prefill = formato === "reel" ? parseReelPrefill({ estilo, duracion, idioma }) : { style: null, seconds: null, language: null };
  const fromCategory = isCategoryId(categoria) ? categoriesFor({ longForm: false }).find((c) => c.id === categoria) ?? null : null;
  const flags = getFeatureFlags();
  const auth = await createClient();
  const { data: { user } } = await auth.auth.getUser();
  const privateAvatarAccess = canPrepareAvatar(user);
  const longFormBetaAccess = canAccessLongFormBeta(user);
  // AVATAR_MODE_ENABLED es el interruptor GLOBAL de rollout (apagado en
  // producción a la fecha de este comentario — QA blocker real 2026-09-25:
  // la tarjeta "Video con avatar" desapareció del selector porque este
  // valor dependía de ESE flag Y del acceso privado a la vez). La cuenta
  // beta (canPrepareAvatar) debe poder ver y usar el modo avatar aunque el
  // flag global siga apagado — igual que la prueba D-ID legacy nunca
  // dependió de ese flag. Cuando AVATAR_MODE_ENABLED se encienda para
  // todos, esta misma expresión sigue siendo true para cualquier cuenta.
  const avatarModeUiEnabled = flags.avatarModeEnabled || privateAvatarAccess;

  let existingAvatars: { id: string; name: string }[] = [];
  if (privateAvatarAccess) {
    const supabase = await createClient();
    const { data } = await supabase
      .from("avatars")
      .select("id, name")
      // QA real (2026-09-25): sin este filtro, la lista mezclaba avatares
      // creados por proveedores distintos al configurado hoy (p. ej. "did",
      // de cuando esa era la prueba privada) — reusar uno de esos hacía
      // fallar la generación en pipeline.ts mucho más tarde (proveedor no
      // coincide), después de ya haber creado la solicitud. Solo se
      // ofrecen avatares del proveedor real y actual.
      .eq("provider", flags.avatarProvider)
      .eq("status", "ready")
      .order("created_at", { ascending: false });
    existingAvatars = data ?? [];
  }

  // Solo informativo (cuántos videos quedan del plan): si la lectura falla, la página sigue igual y el servidor
  // sigue aplicando el límite real al iniciar la producción.
  let quota: NormalQuotaPreview | null = null;
  if (user) {
    try {
      quota = await normalQuotaPreview(createServiceClient(), user.id, user);
    } catch {
      quota = null;
    }
  }

  return (
    <div className="mx-auto max-w-3xl">
      <h1 className="text-2xl font-bold text-ink">Generar nuevo video</h1>
      <p className="mt-1 text-sm text-ink-muted">
        Describe el tema y revisa el guion antes de que se produzca el video final.
      </p>

      {fromCategory && !error && (
        <div className="mt-4" data-testid="desde-categoria">
          <Alert tone="info">
            Configuración traída de «{fromCategory.title}». Revisa el tema, el estilo y la duración; la solicitud se crea solo cuando pulses el botón final.
          </Alert>
        </div>
      )}

      {error && (
        <Alert tone="danger" role="alert">
          <span className="[&::first-letter]:uppercase">{error.replaceAll("+", " ")}</span>
        </Alert>
      )}

      <div className="mt-6 grid gap-6 lg:grid-cols-[1.4fr_1fr]">
        <Card className="p-6">
          <ContentTypeStep
            createVideoRequestAction={createVideoRequest}
            avatarModeEnabled={avatarModeUiEnabled}
            maxAvatarDurationSeconds={flags.maxAvatarDurationSeconds}
            reelVoiceSelectionEnabled={flags.reelVoiceSelectionEnabled}
            recraftReelEnabled={recraftAllowedFor(user)}
            fluxReelEnabled={fluxAllowedFor(user)}
            existingAvatars={existingAvatars}
            // La tarjeta "Video con avatar" se ofrece a la cuenta beta
            // (privateAvatarAccess) sola — igual que siempre funcionó para
            // la prueba D-ID legacy — y avatarModeUiEnabled (arriba)
            // garantiza que, al abrirla, el toggle interno de NewVideoForm
            // SIEMPRE se renderiza para esa misma cuenta, sin depender del
            // flag global AVATAR_MODE_ENABLED.
            avatarAccess={privateAvatarAccess}
            longFormAccess={longFormBetaAccess}
            blockAvatarReconciliation={blocked === "avatar-reconciliation"}
            initialType={formato === "reel" ? "reel" : null}
            initialTopic={typeof idea === "string" ? idea.slice(0, 500) : ""}
            initialAutoStyle={formato === "reel" && modo !== "personalizado"}
            initialStyle={prefill.style}
            initialDuration={prefill.seconds}
            initialLanguage={prefill.language}
            productionProfileRef={production_profile_ref}
            reelRecoveryRef={reel_recovery_ref}
            commercialCategory={isCategoryId(categoria)?categoria:undefined}
            profileOwnerId={user?.id??""}
          />
        </Card>

        <Card className="h-fit p-6">
          <p className="text-sm font-semibold text-ink">Tu video incluirá</p>
          <ul className="mt-4 space-y-2.5">
            {INCLUDES.map((item) => (
              <li key={item} className="flex items-start gap-2.5 text-sm text-ink-muted">
                <svg
                  className="mt-0.5 size-4 shrink-0 text-accent"
                  viewBox="0 0 20 20"
                  fill="currentColor"
                  aria-hidden="true"
                >
                  <path
                    fillRule="evenodd"
                    d="M16.7 5.3a1 1 0 010 1.4l-7.4 7.4a1 1 0 01-1.4 0L3.3 9.5a1 1 0 111.4-1.4l3.9 3.9 6.7-6.7a1 1 0 011.4 0z"
                    clipRule="evenodd"
                  />
                </svg>
                {item}
              </li>
            ))}
          </ul>
          <p className="mt-5 text-xs text-ink-faint">
            Al enviar, primero preparamos el guion (el de IA o el tuyo): podrás revisarlo
            antes de producir el video final.
          </p>
          <PlanQuotaNote preview={quota} />
        </Card>
      </div>
    </div>
  );
}
