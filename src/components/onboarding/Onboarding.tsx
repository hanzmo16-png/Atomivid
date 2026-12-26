"use client";

import { forwardRef, useEffect, useRef, useState } from "react";
import { usePathname } from "next/navigation";
import { ONBOARDING_STEPS, clampStep, shouldAutoOpenOnboarding } from "@/lib/onboarding/steps";

const STORAGE_KEY = "atomivid_onboarding_completed_v1";

function readCompleted(): boolean {
  try {
    return window.localStorage.getItem(STORAGE_KEY) === "1";
  } catch {
    // localStorage puede fallar (modo privado, storage bloqueado) — no es
    // información sensible, así que si falla simplemente se vuelve a
    // mostrar el onboarding en la próxima visita, sin romper la página.
    return false;
  }
}

function writeCompleted() {
  try {
    window.localStorage.setItem(STORAGE_KEY, "1");
  } catch {
    // Ignorar: el peor caso es que el onboarding reaparezca — no hay nada
    // sensible que proteger aquí.
  }
}

/**
 * Onboarding de primera visita + botón de ayuda flotante para reabrirlo.
 * No bloquea el dashboard de forma permanente (siempre se puede omitir) y
 * no depende de ninguna tabla ni migración nueva — solo localStorage, sin
 * datos sensibles.
 */
export function Onboarding() {
  const [open, setOpen] = useState(false);
  const [step, setStep] = useState(0);
  const dialogRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const pathname = usePathname();

  useEffect(() => {
    // localStorage no existe durante el render en servidor, así que la
    // primera visita solo puede detectarse aquí, en un efecto de montaje —
    // no hay forma de evitar este setState síncrono sin romper el SSR.
    // En Audio Studio no se abre solo (ver shouldAutoOpenOnboarding); si el
    // usuario navega después a otra sección del dashboard, se abre allí.
    if (!shouldAutoOpenOnboarding(pathname)) {
      // eslint-disable-next-line react-hooks/set-state-in-effect -- cierra el recorrido si venía abierto desde otra ruta
      setOpen(false);
    } else if (!readCompleted()) {
      // eslint-disable-next-line react-hooks/set-state-in-effect -- ver comentario arriba
      setOpen(true);
    }
  }, [pathname]);

  useEffect(() => {
    if (!open) return;
    const previouslyFocused = document.activeElement as HTMLElement | null;
    dialogRef.current?.focus();

    // El recorrido NO es modal (Mystery Shopper 26-nov: tapaba el menú y «Salir» hasta omitirlo): no atrapa el foco
    // con Tab, para que el resto de la página siga siendo utilizable; Escape lo cierra.
    function onKeyDown(e: KeyboardEvent) {
      if (e.key === "Escape") close();
    }

    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("keydown", onKeyDown);
      previouslyFocused?.focus();
    };
  }, [open]);

  function close() {
    writeCompleted();
    setOpen(false);
    setStep(0);
  }

  function openFresh() {
    setStep(0);
    setOpen(true);
  }

  const isLast = step === ONBOARDING_STEPS.length - 1;

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        onClick={openFresh}
        // Hasta md (768 px) va al final de la página (en el flujo): flotando tapaba el borde derecho de las barras de
        // acción fijas inferiores («Generar video final», «Siguiente» del Podcast), también en horizontal y en tabletas
        // pequeñas (640–765 px, donde la barra max-w-2xl llega a su esquina). Desde md vuelve a flotar.
        className="mb-6 ml-auto mr-4 flex size-11 md:fixed md:bottom-5 md:right-5 md:z-30 md:m-0 items-center justify-center rounded-full border border-border-strong bg-surface-raised text-ink-muted shadow-lg transition-colors hover:text-ink focus-visible:outline-2 focus-visible:outline-accent"
        aria-label="Ver cómo funciona Atomicvid"
        title="Ayuda: cómo funciona"
      >
        <svg width="18" height="18" viewBox="0 0 20 20" fill="currentColor" aria-hidden="true">
          <path
            fillRule="evenodd"
            d="M10 2a8 8 0 100 16 8 8 0 000-16zm.75 12h-1.5v-1.5h1.5V14zm.02-3.34a1 1 0 00-.52.9V12h-1.5v-.44a2.5 2.5 0 011.3-2.24c.55-.3.9-.62.9-1.12a1 1 0 00-1-1 1 1 0 00-1 1H6.5a2.5 2.5 0 015 0c0 1.1-.65 1.7-1.23 2.06z"
            clipRule="evenodd"
          />
        </svg>
      </button>

      {open && (
        <OnboardingTour
          ref={dialogRef}
          step={step}
          onSkip={close}
          onBack={() => setStep((s) => clampStep(s - 1, ONBOARDING_STEPS.length))}
          onNext={() => (isLast ? close() : setStep((s) => clampStep(s + 1, ONBOARDING_STEPS.length)))}
        />
      )}
    </>
  );
}

/**
 * Tarjeta del recorrido de bienvenida. Es un aviso NO modal: sin fondo que cubra la pantalla, por encima del dock
 * móvil (bottom-28; desde sm no hay dock) y con `pointer-events-none` en el contenedor, de modo que la cabecera
 * (menú, «Mi plan», «Salir»), el dock y el contenido siguen respondiendo mientras está abierto. Botones de 44 px.
 */
export const OnboardingTour = forwardRef<
  HTMLDivElement,
  { step: number; onSkip: () => void; onBack: () => void; onNext: () => void }
>(function OnboardingTour({ step: rawStep, onSkip, onBack, onNext }, ref) {
  const step = clampStep(rawStep, ONBOARDING_STEPS.length);
  const current = ONBOARDING_STEPS[step];
  const isLast = step === ONBOARDING_STEPS.length - 1;
  return (
    <div
      data-testid="onboarding-tour"
      className="pointer-events-none fixed inset-x-0 bottom-28 z-40 flex justify-center px-4 sm:bottom-6"
    >
      <div
        ref={ref}
        role="dialog"
        aria-modal="false"
        aria-labelledby="onboarding-title"
        tabIndex={-1}
        className="pointer-events-auto w-full max-w-sm rounded-lg border border-border-strong bg-surface-raised p-5 shadow-[0_20px_50px_-12px_rgba(0,0,0,0.85)] outline-none"
      >
        <div className="flex items-center gap-1.5" aria-hidden="true">
          {ONBOARDING_STEPS.map((s, i) => (
            <span key={s.title} className={`h-1 flex-1 rounded-full ${i <= step ? "bg-accent" : "bg-border-strong"}`} />
          ))}
        </div>

        <p className="mt-4 text-xs font-medium text-accent">
          Paso {step + 1} de {ONBOARDING_STEPS.length}
        </p>
        <h2 id="onboarding-title" className="mt-1 text-lg font-semibold text-ink">
          {current.title}
        </h2>
        <p className="mt-2 text-sm text-ink-muted">{current.body}</p>

        <div className="mt-5 flex items-center justify-between gap-3">
          <button
            type="button"
            onClick={onSkip}
            className="-ml-2 min-h-11 rounded-md px-2 text-sm font-medium text-ink-faint hover:text-ink-muted"
          >
            Omitir
          </button>
          <div className="flex gap-2">
            {step > 0 && (
              <button
                type="button"
                onClick={onBack}
                className="min-h-11 rounded-md border border-border-strong px-3.5 text-sm font-medium text-ink hover:bg-surface"
              >
                Atrás
              </button>
            )}
            <button
              type="button"
              onClick={onNext}
              className="min-h-11 rounded-md bg-accent px-3.5 text-sm font-medium text-accent-ink hover:bg-accent-hover"
            >
              {isLast ? "Empezar" : "Siguiente"}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
});
