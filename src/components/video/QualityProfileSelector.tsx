"use client";

import { useState } from "react";
import {
  QUALITY_PROFILE_IDS,
  UNIVERSAL_PROFILES,
  estimateUniversalQuote,
  type CommercialVisualProductId,
  type QualityProfileId,
} from "@/lib/video/quality-profiles";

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

function formatDurationLabel(seconds: number): string {
  if (seconds < 120) return `${seconds}s`;
  const m = Math.floor(seconds / 60);
  const s = seconds % 60;
  return s === 0 ? `${m} min` : `${m}m ${s}s`;
}

/**
 * Selector universal de calidad de ATOMIVID reutilizado en:
 *   - Reels / Shorts
 *   - YouTube Long Form
 *   - Video Podcast (preservando avatares y minutos de presentador)
 *
 * Audio Podcast conserva su flujo exclusivamente sonoro y no usa este selector.
 * No altera precios definitivos de Stripe ni genera cobros antes de aprobación de dirección.
 */
export function QualityProfileSelector({
  product,
  durationSeconds,
  presenterMinutes,
  initialProfile = "motion_studio",
  fieldName = "production_quality_profile",
  onProfileChange,
}: {
  product: CommercialVisualProductId;
  durationSeconds: number;
  presenterMinutes?: number;
  initialProfile?: QualityProfileId;
  fieldName?: string;
  onProfileChange?: (profile: QualityProfileId) => void;
}) {
  const [selected, setSelected] = useState<QualityProfileId>(initialProfile);
  const [previewId, setPreviewId] = useState<QualityProfileId | null>(null);

  const selectProfile = (id: QualityProfileId) => {
    setSelected(id);
    onProfileChange?.(id);
  };

  const quotes = {
    motion_studio: estimateUniversalQuote({
      product,
      profileId: "motion_studio",
      durationSeconds,
      presenterMinutes,
    }),
    cinema_ultra: estimateUniversalQuote({
      product,
      profileId: "cinema_ultra",
      durationSeconds,
      presenterMinutes,
    }),
  };

  const activeQuote = quotes[selected];

  return (
    <fieldset className="space-y-3">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <legend className="text-sm font-semibold text-ink">Calidad de producción</legend>
        <span className="text-xs text-ink-muted">
          Duración: <strong className="font-semibold text-ink">{formatDurationLabel(durationSeconds)}</strong>
          {" · "}tarifas propuestas (pendiente de aprobación de Hans)
        </span>
      </div>

      <input type="hidden" name={fieldName} value={selected} />

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2" role="radiogroup" aria-label="Calidad de producción">
        {QUALITY_PROFILE_IDS.map((id) => {
          const copy = UNIVERSAL_PROFILES[id];
          const quote = quotes[id];
          const active = selected === id;
          const isUltra = id === "cinema_ultra";
          const isOpen = previewId === id;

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
                <div className="flex items-start justify-between gap-3">
                  <div className="space-y-1">
                    <span
                      className={`inline-flex items-center rounded-full px-2.5 py-0.5 text-[11px] font-semibold tracking-wide ${
                        isUltra
                          ? "border border-amber-400/40 bg-amber-500/15 text-amber-200"
                          : "border border-accent-border/50 bg-accent-soft text-accent"
                      }`}
                    >
                      {copy.badge}
                    </span>
                    <h3 className="text-lg font-bold tracking-tight text-ink">{copy.name}</h3>
                    <p className="text-xs font-medium text-ink-muted">{copy.tagline}</p>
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

                <p className="text-xs leading-relaxed text-ink-muted">{copy.description[product]}</p>

                <ul className="space-y-1.5 pt-1 text-xs text-ink">
                  {copy.highlights[product].map((item) => (
                    <li key={item} className="flex items-start gap-2">
                      <CheckIcon className={`mt-0.5 shrink-0 ${isUltra ? "text-amber-300" : "text-accent"}`} />
                      <span>{item}</span>
                    </li>
                  ))}
                </ul>

                <div className="mt-3 grid grid-cols-3 gap-2 rounded-lg border border-border bg-surface/60 p-3 text-center">
                  <div>
                    <div className="text-[10px] uppercase tracking-wider text-ink-muted">Alcance</div>
                    <div className="mt-0.5 text-xs font-semibold text-ink">{quote.assetSummary}</div>
                  </div>
                  <div>
                    <div className="text-[10px] uppercase tracking-wider text-ink-muted">Créditos prop.</div>
                    <div className={`mt-0.5 text-sm font-bold ${isUltra ? "text-amber-300" : "text-accent"}`}>
                      {quote.proposedCredits}
                    </div>
                  </div>
                  <div>
                    <div className="text-[10px] uppercase tracking-wider text-ink-muted">COGS seguro</div>
                    <div className="mt-0.5 text-xs font-semibold text-ink">
                      USD {quote.safeCostUsd.toFixed(2)}
                    </div>
                  </div>
                </div>
              </div>

              <div className="mt-4 space-y-2 border-t border-border pt-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-[11px] text-ink-muted">{copy.sampleCaption}</span>
                  <button
                    type="button"
                    onClick={() => setPreviewId(isOpen ? null : id)}
                    className={`inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1 text-xs font-medium transition-colors ${
                      isUltra
                        ? "border-amber-400/40 bg-amber-500/10 text-amber-200 hover:bg-amber-500/20"
                        : "border-accent-border/40 bg-accent-soft/60 text-ink hover:bg-accent-soft"
                    }`}
                  >
                    <PlayIcon />
                    {isOpen ? "Ocultar muestra" : "Ver muestra real"}
                  </button>
                </div>

                {isOpen && (
                  <div className="overflow-hidden rounded-lg border border-border-strong bg-black">
                    <video
                      key={copy.sampleUrl}
                      src={copy.sampleUrl}
                      controls
                      playsInline
                      preload="metadata"
                      className="mx-auto aspect-[9/16] max-h-[360px] w-full bg-black object-contain"
                    >
                      Tu navegador no admite reproducción de video HTML5.
                    </video>
                    <div className="flex items-center justify-between gap-2 bg-surface-raised px-3 py-1.5 text-[11px] text-ink-muted">
                      <span>{copy.engineLabel[product]}</span>
                      <span>Activo existente · USD 0.00</span>
                    </div>
                  </div>
                )}
              </div>
            </div>
          );
        })}
      </div>

      <div className="rounded-lg border border-border bg-surface-raised/70 px-3.5 py-2.5 text-xs text-ink-muted">
        <p>
          <strong className={`font-semibold ${selected === "cinema_ultra" ? "text-amber-200" : "text-ink"}`}>
            {UNIVERSAL_PROFILES[selected].name}:
          </strong>{" "}
          {activeQuote.proposedCredits} créditos propuestos · COGS integral estimado USD {activeQuote.safeCostUsd.toFixed(2)}{" "}
          (incl. 10% contingencia, voz, renderizado e infraestructura) · precio mínimo sugerido USD {activeQuote.suggestedMinRetailUsd.toFixed(2)}{" "}
          para margen neto objetivo del {activeQuote.projectedNetMarginPct.toFixed(0)}%.{" "}
          <span>Las tarifas comerciales vigentes no cambian hasta la aprobación de Hans.</span>
        </p>
      </div>
    </fieldset>
  );
}
