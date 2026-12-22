import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import {
  STATUS_LABEL,
  isKnownSubscriptionStatus,
  isSubscriptionActive,
  isSubscriptionPaused,
  isSubscriptionPaymentIssue,
  isSubscriptionPending,
  isSubscriptionTerminated,
} from "@/lib/billing/subscription";
import { PLAN_CONFIGS, PLAN_ORDER, getPlanByPriceId, isPlanPurchasable, stripeMode, type PlanConfig } from "@/lib/billing/plans";
import { createCheckoutSession, createPortalSession } from "./actions";
import { BillingSubmitButton } from "./BillingSubmitButton";
import { Card } from "@/components/ui/Card";
import { Alert } from "@/components/ui/Alert";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { isInternalProductionOwner } from "@/lib/billing/internal-production";
import Link from "next/link";

type SubscriptionRow = {
  status: string;
  price_id: string | null;
  current_period_end: string | null;
  cancel_at_period_end: boolean;
};

function VerificationUnavailableView() {
  return (
    <div className="mx-auto max-w-3xl">
      <h1 className="text-2xl font-bold text-ink">Facturación</h1>
      <div className="mt-4">
        <Alert tone="danger">
          No pudimos verificar tu suscripción en este momento. No vuelvas a pagar hasta confirmar tu estado; si ya realizaste un pago, podría estar en proceso o ya aplicado. Intenta consultar el estado de nuevo.
        </Alert>
      </div>
      <Link href="/dashboard/billing" className="mt-4 inline-flex min-h-11 items-center font-semibold text-accent underline">
        Volver a consultar
      </Link>
    </div>
  );
}

export default async function BillingPage({
  searchParams,
}: {
  searchParams: Promise<{ checkout?: string; error?: string }>;
}) {
  const { checkout, error } = await searchParams;
  const supabase = await createClient();

  const {
    data: { user },
    error: authError,
  } = await supabase.auth.getUser();

  if (authError) {
    return <VerificationUnavailableView />;
  }

  if (!user) {
    redirect("/login");
  }

  if (isInternalProductionOwner(user)) {
    return (
      <div className="mx-auto max-w-3xl">
        <h1 className="text-2xl font-bold text-ink">Tu plan de producción</h1>
        <Card className="mt-6 p-6">
          <div className="flex items-center justify-between gap-4">
            <h2 className="text-xl font-bold text-ink">Atomicvid Propietario</h2>
            <Badge tone="success">Activo</Badge>
          </div>
          <p className="mt-4 text-ink-muted">Cuenta interna con acceso de administrador. Sin mensualidad de cliente ni margen de Atomicvid: la producción utiliza tus cuentas y créditos de proveedores.</p>
          <ul className="mt-4 list-disc space-y-2 pl-5 text-ink-muted">
            <li>Reels, documentales Long Form y videos con avatar.</li>
            <li>Narración con voz IA y las opciones de audio disponibles dentro de los videos.</li>
            <li>Acceso al Command Center para revisar producción, saldos y costos.</li>
            <li>Los topes de gasto, saldos mínimos y límites de concurrencia siguen aplicándose.</li>
          </ul>
          <p className="mt-4 text-sm text-ink-muted">La generación necesita proveedores habilitados y saldo suficiente. El acceso al estudio de audio depende de los permisos de la cuenta; la publicación directa de podcasts todavía no está integrada.</p>
          <div className="mt-6 flex flex-wrap gap-4">
            <Link className="inline-flex min-h-11 items-center font-medium text-accent underline" href="/dashboard/new">Crear contenido</Link>
            <Link className="inline-flex min-h-11 items-center font-medium text-accent underline" href="/dashboard/command-center">Ver saldos y costos</Link>
          </div>
        </Card>
      </div>
    );
  }

  const { data, error: subscriptionError } = await supabase
    .from("subscriptions")
    .select("status, price_id, current_period_end, cancel_at_period_end")
    .eq("user_id", user.id)
    .maybeSingle();

  // A failed verification is not proof of an absent subscription. Never offer
  // another checkout (or claim payment success) while the read is uncertain.
  if (subscriptionError) {
    return <VerificationUnavailableView />;
  }

  const subscription = data as SubscriptionRow | null;
  const status = subscription?.status ?? "none";

  // Fail closed on any unrecognized Stripe status so a new/unexpected status never offers a duplicate purchase.
  if (!isKnownSubscriptionStatus(status)) {
    return <VerificationUnavailableView />;
  }

  const active = isSubscriptionActive(status);
  // Pago de renovación fallido: la suscripción sigue viva en Stripe (no se puede comprar otra) y se resuelve en el portal.
  const paymentIssue = !active && isSubscriptionPaymentIssue(status);
  const paused = !active && isSubscriptionPaused(status);
  const pendingConfirmation = !active && isSubscriptionPending(status);
  const terminated = !active && isSubscriptionTerminated(status);
  const blockedFromNewCheckout = active || paymentIssue || paused || pendingConfirmation;
  const awaitingWebhookReturn = !blockedFromNewCheckout && !error && checkout === "success";
  // null cuando la suscripción es de un plan heredado o desconocido — ver
  // el mismo fallback aplicado en quota.ts (assertCanGenerate).
  const currentPlan = active ? getPlanByPriceId(subscription?.price_id) : null;

  return (
    <div className="mx-auto max-w-3xl">
      <h1 className="text-2xl font-bold text-ink">Facturación</h1>
      <p className="mt-1 text-sm text-ink-muted">
        Se necesita una suscripción activa para generar videos.
      </p>

      <div className="mt-4 space-y-3">
        {stripeMode() === "test" && (
          <Alert tone="warning">Entorno de prueba de Stripe: aquí no se cobra dinero real y las suscripciones son de prueba.</Alert>
        )}
        {active && !error && checkout === "success" && (
          <Alert tone="success">Tu suscripción está activa.</Alert>
        )}
        {awaitingWebhookReturn && (
          <Alert tone="info">
            Regresaste del proceso de pago, pero aún no recibimos la confirmación final de Stripe. Si completaste el pago, actualiza el estado en unos segundos; no vuelvas a pagar.
          </Alert>
        )}
        {checkout === "canceled" && (
          <Alert tone="warning">El pago fue cancelado. Puedes intentarlo de nuevo cuando quieras.</Alert>
        )}
        {terminated && !error && !awaitingWebhookReturn && (
          <Alert tone="info">
            {status === "incomplete_expired"
              ? "Tu intento de pago anterior expiró sin activarse. Puedes elegir un plan para intentar de nuevo."
              : "Tu suscripción anterior fue cancelada. Puedes elegir un plan cuando quieras volver a activar tu cuenta."}
          </Alert>
        )}
        {error && <Alert tone="danger">{error}</Alert>}
      </div>

      {active && (
        <Card className="mt-6 overflow-hidden p-0">
          <div className="bg-atomivid-glow border-b border-border px-6 py-5">
            <div className="flex items-center justify-between">
              <div>
                <p className="text-xs font-semibold uppercase tracking-wide text-ink-faint">Plan actual</p>
                <p className="text-xl font-bold text-ink">
                  {currentPlan ? `Atomicvid ${currentPlan.name}` : "Atomicvid"}
                </p>
              </div>
              <Badge tone="success">{STATUS_LABEL[status] ?? status}</Badge>
            </div>

            {subscription?.current_period_end && (
              <p className="mt-3 flex items-center gap-1.5 text-sm text-ink-muted">
                <CalendarIcon />
                {subscription.cancel_at_period_end ? "Se cancela el " : "Se renueva el "}
                {new Date(subscription.current_period_end).toLocaleDateString("es-MX")}
              </p>
            )}
          </div>

          <div className="px-6 py-5">
            {currentPlan && (
              <ul className="space-y-2.5">
                {currentPlan.includes.map((item) => (
                  <li key={item} className="flex items-start gap-2.5 text-sm text-ink-muted">
                    <CheckIcon />
                    {item}
                  </li>
                ))}
              </ul>
            )}

            <div className="mt-6">
              <form action={createPortalSession}>
                <BillingSubmitButton
                  variant="secondary"
                  className="min-h-11"
                  idleLabel="Administrar suscripción"
                  pendingLabel="Abriendo portal..."
                />
              </form>
            </div>
          </div>
        </Card>
      )}

      {paymentIssue && (
        <Card className="mt-6 p-6">
          <p className="text-sm text-ink">
            Tu suscripción tiene un pago pendiente. Actualiza tu método de pago para seguir generando videos.
          </p>
          <form action={createPortalSession} className="mt-4">
            <BillingSubmitButton
              variant="secondary"
              className="min-h-11"
              idleLabel="Administrar suscripción"
              pendingLabel="Abriendo portal..."
            />
          </form>
        </Card>
      )}

      {paused && (
        <Card className="mt-6 p-6">
          <p className="text-sm text-ink">
            Tu suscripción está pausada. Para reactivarla o cambiar de plan, gestiónala desde el portal de Stripe sin iniciar otra compra.
          </p>
          <form action={createPortalSession} className="mt-4">
            <BillingSubmitButton
              variant="secondary"
              className="min-h-11"
              idleLabel="Administrar suscripción"
              pendingLabel="Abriendo portal..."
            />
          </form>
        </Card>
      )}

      {pendingConfirmation && (
        <Card className="mt-6 p-6">
          <p className="text-sm text-ink">
            Tienes un pago pendiente de confirmación en Stripe. No vuelvas a pagar; actualiza el estado en unos momentos para verificar si quedó activo o expiró.
          </p>
          <Link href="/dashboard/billing" className="mt-3 inline-flex min-h-11 items-center text-sm font-semibold text-accent underline">
            Actualizar estado
          </Link>
        </Card>
      )}

      {awaitingWebhookReturn && (
        <Card className="mt-6 p-6">
          <p className="text-sm text-ink">
            Aún esperamos la confirmación oficial de Stripe. Suele tardar unos segundos; no vuelvas a pagar antes de actualizar el estado.
          </p>
          <Link href="/dashboard/billing" className="mt-3 inline-flex min-h-11 items-center text-sm font-semibold text-accent underline">
            Actualizar estado
          </Link>
        </Card>
      )}

      {!blockedFromNewCheckout && !awaitingWebhookReturn && (
        <div className="mt-6 grid gap-4 sm:grid-cols-3">
          {PLAN_ORDER.map((id) => (
            <PlanCard key={id} plan={PLAN_CONFIGS[id]} />
          ))}
        </div>
      )}
    </div>
  );
}

function PlanCard({ plan }: { plan: PlanConfig }) {
  const createCheckoutSessionForPlan = createCheckoutSession.bind(null, plan.id);

  return (
    <Card className="flex flex-col overflow-hidden p-0">
      <div className="border-b border-border px-5 py-5">
        <p className="text-sm font-semibold uppercase tracking-wide text-ink-faint">{plan.name}</p>
        <p className="mt-1 text-3xl font-bold text-ink">
          ${plan.priceUsdPerMonth}
          <span className="text-sm font-normal text-ink-muted">/mes</span>
        </p>
      </div>

      <div className="flex flex-1 flex-col px-5 py-5">
        <ul className="flex-1 space-y-2.5">
          {plan.includes.map((item) => (
            <li key={item} className="flex items-start gap-2.5 text-sm text-ink-muted">
              <CheckIcon />
              {item}
            </li>
          ))}
        </ul>

        {isPlanPurchasable(plan.id) ? (
          <form action={createCheckoutSessionForPlan} className="mt-6">
            <BillingSubmitButton
              className="min-h-11 w-full"
              idleLabel={`Elegir ${plan.name}`}
              pendingLabel="Abriendo pago..."
            />
          </form>
        ) : (
          <div className="mt-6">
            <Button type="button" className="min-h-11 w-full" disabled>
              Pagos aún no habilitados
            </Button>
            <p className="mt-2 text-xs text-ink-faint">Todavía no aceptamos pagos para este plan. No se te cobrará nada.</p>
          </div>
        )}
      </div>
    </Card>
  );
}

function CheckIcon() {
  return (
    <svg className="mt-0.5 size-4 shrink-0 text-accent" viewBox="0 0 20 20" fill="currentColor" aria-hidden="true">
      <path
        fillRule="evenodd"
        d="M16.7 5.3a1 1 0 010 1.4l-7.4 7.4a1 1 0 01-1.4 0L3.3 9.5a1 1 0 111.4-1.4l3.9 3.9 6.7-6.7a1 1 0 011.4 0z"
        clipRule="evenodd"
      />
    </svg>
  );
}

function CalendarIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true" className="shrink-0">
      <rect x="2" y="3" width="12" height="11" rx="1.5" stroke="currentColor" strokeWidth="1.3" />
      <path d="M2 6.5h12M5 1.5v2M11 1.5v2" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" />
    </svg>
  );
}
