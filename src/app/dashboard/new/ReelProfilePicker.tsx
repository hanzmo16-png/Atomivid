"use client";

import { useState } from "react";
import {
  REEL_PROFILES,
  REEL_PROFILE_ORDER,
  estimateReelProfileQuote,
  type ReelProductionProfileId,
} from "@/lib/video/reel-profiles";

function CheckIcon({ className }: { className?: string }) {
  return (
    <svg width="14" height="14" viewBox="0 0 20 20" fill="currentColor" aria-hidden="true" className={className}>
      <path
        fillRule="evenodd"
        d="M16.704 5.29a1 1 0 010 1.42l-7.25 7.25a1 1 0 01-1.415 0l-3.25-3.25a1 1 0 111.414-1.42l2.543 2.544 6.543-6.544a1 1 0 011.415 0z"
        clipRule="evenodd"
      />
    </svg>
  );
}

function PlayIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 20 20" fill="currentColor" aria-hidden="true">
      <path d="M6.3 3.74A1 1 0 005 4.6v10.8a1 1 0 001.52.85l8.8-5.4a1 1 0 000-1.7l-8.8-5.4a1 1 0 00-.22-.01z" />
    </svg>
  );
}

/**
 * Selector visual premium de la oferta comercial de Reels:
 *   1. MOTION STUDIO (imágenes IA de alta calidad + dirección de cámara)
 *   2. CINEMA ULTRA (estándar máximo V7: Runway Gen-4.5 + Veo 3.1 Fast + audio nativo)
 *
 * Muestra comparativa clara, muestras reales reproducibles sin gasto adicional, y
 * cálculo dinámico de costos y créditos propuestos según la duración seleccionada.
 * No altera precios comerciales definitivos ni dispara cobros de Stripe.
 */
export function ReelProfilePicker({
  durationSeconds,
  initialProfile = "motion_studio",
  onProfileChange,
}: {
  durationSeconds: number;
  initialProfile?: ReelProductionProfileId;
  onProfileChange?: (profile: ReelProductionProfileId) => void;
}) {
  const [selected, setSelected] = useState<ReelProductionProfileId>(initialProfile);
  const [previewProfile, setPreviewProfile] = useState<ReelProductionProfileId | null>(null);

  const selectProfile = (id: ReelProductionProfileId) => {
    setSelected(id);
    onProfileChange?.(id);
  };

  const motionQuote = estimateReelProfileQuote("motion_studio", durationSeconds);
  const cinemaQuote = estimateReelProfileQuote("cinema_ultra", durationSeconds);
  const quotes: Record<ReelProductionProfileId, typeof motionQuote> = {
    motion_studio: motionQuote,
    cinema_ultra: cinemaQuote,
  };

  return (
    <fieldset className="space-y-3">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <legend className="text-sm font-semibold text-ink">Nivel de producción audiovisual</legend>
        <span className="text-xs text-ink-muted">
          Duración actual: <strong className="font-semibold text-ink">{durationSeconds}s</strong> · tarifas propuestas (pendiente de aprobación final)
        </span>
      </div>

      <input type="hidden" name="reel_production_profile" value={selected} />

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2" role="radiogroup" aria-label="Nivel de producción audiovisual">
        {REEL_PROFILE_ORDER.map((id) => {
          const profile = REEL_PROFILES[id];
          const quote = quotes[id];
          const active = selected === id;
          const isUltra = id === "cinema_ultra";
          const isPreviewOpen = previewProfile === id;

          return (
            <div
              key={id}
              className={`relative flex flex-col justify-between rounded-xl border p-5 transition-all ${
                isUltra
                  ? active
                    ? "border-amber-400/80 bg-gradient-to-br from-amber-500/10 via-surface-raised to-violet-500/10 shadow-[0_0_0_1px_rgba(251,191,36,0.35),0_12px_30px_-12px_rgba(124,58,237,0.35)]"
                    : "border-border-strong bg-gradient-to-br from-amber-500/5 via-surface-raised to-violet-500/5 hover:border-amber-400/50"
                  : active
                    ? "border-accent-border bg-accent-soft/60 shadow-[0_0_0_1px_rgba(143,127,245,0.35)]"
                    : "border-border-strong bg-surface-raised hover:border-accent-border/50"
              }`}
            >
              <div className="space-y-3">
                {/* Header row */}
                <div className="flex items-start justify-between gap-3">
                  <div className="space-y-1">
                    <span
                      className={`inline-flex items-center rounded-full px-2.5 py-0.5 text-[11px] font-semibold tracking-wide ${
                        isUltra
                          ? "border border-amber-400/40 bg-amber-500/15 text-amber-200"
                          : "border border-accent-border/50 bg-accent-soft text-accent"
                      }`}
                    >
                      {profile.badge}
                    </span>
                    <h3 className="text-lg font-bold tracking-tight text-ink">{profile.name}</h3>
                    <p className="text-xs font-medium text-ink-muted">{profile.tagline}</p>
                  </div>

                  <button
                    type="button"
                    role="radio"
                    aria-checked={active}
                    onClick={() => selectProfile(id)}
                    className={`shrink-0 rounded-full px-3.5 py-1.5 text-xs font-semibold transition-colors ${
                      active
                        ? isUltra
                          ? "bg-amber-400 text-zinc-950"
                          : "bg-accent text-accent-ink"
                        : "border border-border-strong bg-surface text-ink hover:border-accent-border"
                    }`}
                  >
                    {active ? "Seleccionado" : "Elegir"}
                  </button>
                </div>

                {/* Summary */}
                <p className="text-xs leading-relaxed text-ink-muted">{profile.summary}</p>

                {/* Feature list */}
                <ul className="space-y-1.5 pt-1 text-xs text-ink">
                  {profile.highlights.map((item) => (
                    <li key={item} className="flex items-start gap-2">
                      <CheckIcon
                        className={`mt-0.5 shrink-0 ${isUltra ? "text-amber-300" : "text-accent"}`}
                      />
                      <span>{item}</span>
                    </li>
                  ))}
                </ul>

                {/* Live duration quote */}
                <div className="mt-3 grid grid-cols-3 gap-2 rounded-lg border border-border bg-surface/60 p-3 text-center">
                  <div>
                    <div className="text-[10px] uppercase tracking-wider text-ink-muted">Producción</div>
                    <div className="mt-0.5 text-xs font-semibold text-ink">{quote.visualAssetLabel}</div>
                  </div>
                  <div>
                    <div className="text-[10px] uppercase tracking-wider text-ink-muted">Créditos prop.</div>
                    <div className={`mt-0.5 text-sm font-bold ${isUltra ? "text-amber-300" : "text-accent"}`}>
                      {quote.proposedCredits}
                    </div>
                  </div>
                  <div>
                    <div className="text-[10px] uppercase tracking-wider text-ink-muted">COGS est.</div>
                    <div className="mt-0.5 text-xs font-semibold text-ink">
                      USD {quote.estimatedSafeCostUsd.toFixed(2)}
                    </div>
                  </div>
                </div>
              </div>

              {/* Sample player toggle */}
              <div className="mt-4 space-y-2 border-t border-border pt-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-[11px] text-ink-muted">{profile.sampleMeta.label}</span>
                  <button
                    type="button"
                    onClick={() => setPreviewProfile(isPreviewOpen ? null : id)}
                    className={`inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1 text-xs font-medium transition-colors ${
                      isUltra
                        ? "border-amber-400/40 bg-amber-500/10 text-amber-200 hover:bg-amber-500/20"
                        : "border-accent-border/40 bg-accent-soft/60 text-ink hover:bg-accent-soft"
                    }`}
                  >
                    <PlayIcon />
                    {isPreviewOpen ? "Ocultar muestra" : "Ver muestra real"}
                  </button>
                </div>

                {isPreviewOpen && (
                  <div className="overflow-hidden rounded-lg border border-border-strong bg-black">
                    <video
                      key={profile.sampleUrl}
                      src={profile.sampleUrl}
                      controls
                      playsInline
                      preload="metadata"
                      className="mx-auto aspect-[9/16] max-h-[380px] w-full bg-black object-contain"
                    >
                      Tu navegador no admite reproducción de video HTML5.
                    </video>
                    <div className="flex items-center justify-between bg-surface-raised px-3 py-1.5 text-[11px] text-ink-muted">
                      <span>{profile.engineLabel}</span>
                      <span>Muestra real existente · USD 0.00</span>
                    </div>
                  </div>
                )}
              </div>
            </div>
          );
        })}
      </div>

      {/* Transparent commercial governance note */}
      <div className="rounded-lg border border-border bg-surface-raised/70 px-3.5 py-2.5 text-xs text-ink-muted">
        {selected === "cinema_ultra" ? (
          <p>
            <strong className="font-semibold text-amber-200">CINEMA ULTRA seleccionado:</strong>{" "}
            estándar máximo basado en V7 (Runway Gen-4.5 + Veo 3.1 Fast con audio nativo). Los precios comerciales definitivos y la activación del cobro diferenciado ({cinemaQuote.proposedCredits} créditos propuestos · mínimo sugerido USD {cinemaQuote.suggestedMinRetailUsd.toFixed(2)} para margen neto objetivo) siguen pendientes de aprobación final de dirección.
          </p>
        ) : (
          <p>
            <strong className="font-semibold text-ink">MOTION STUDIO seleccionado:</strong>{" "}
            calidad profesional con imágenes IA de alta definición y dirección de cámara. Referencia propuesta: {motionQuote.proposedCredits} créditos ({durationSeconds}s) · COGS seguro USD {motionQuote.estimatedSafeCostUsd.toFixed(2)} (tarifas comerciales definitivas sin modificar hasta aprobación de dirección).
          </p>
        )}
      </div>
    </fieldset>
  );
}
