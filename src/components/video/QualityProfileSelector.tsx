"use client";

import { useState } from "react";
import { useAppLocale } from "@/components/i18n/LocaleProvider";
import {
  QUALITY_PROFILE_IDS,
  UNIVERSAL_PROFILES,
  estimateUniversalQuote,
  type CommercialVisualProductId,
  type QualityProfileId,
} from "@/lib/video/quality-profiles";
import { getClientProfileAvailability } from "@/lib/video/engine-router";

function CheckIcon({ className }: { className?: string }) {
  return (
    <svg width="15" height="15" viewBox="0 0 20 20" fill="currentColor" aria-hidden="true" className={className}>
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
 * Selector visual premium y completamente bilingüe (ES / EN) de ATOMIVID.
 * Permite comprender la diferencia entre Motion Studio y Cinema Ultra en segundos,
 * reproducir muestras reales sin costo adicional y confirmar créditos antes de producir.
 * Nunca permite contratar una capacidad que aún no esté certificada.
 */
export function QualityProfileSelector({
  product,
  durationSeconds,
  presenterMinutes,
  initialProfile = "motion_studio",
  fieldName = "production_quality_profile",
  cinemaUltraEnabled = false,
  cinemaUltraAllProductsVerified = false,
  onProfileChange,
}: {
  product: CommercialVisualProductId;
  durationSeconds: number;
  presenterMinutes?: number;
  initialProfile?: QualityProfileId;
  fieldName?: string;
  cinemaUltraEnabled?: boolean;
  cinemaUltraAllProductsVerified?: boolean;
  onProfileChange?: (profile: QualityProfileId) => void;
}) {
  const { locale, t } = useAppLocale();
  const availability = getClientProfileAvailability(product, {
    cinemaUltraEnabled,
    cinemaUltraAllProductsVerified,
  });
  const safeInitial: QualityProfileId = availability[initialProfile].selectable
    ? initialProfile
    : "motion_studio";
  const [selected, setSelected] = useState<QualityProfileId>(safeInitial);
  const [previewId, setPreviewId] = useState<QualityProfileId | null>(null);
  const effectiveSelected: QualityProfileId = availability[selected].selectable
    ? selected
    : "motion_studio";

  const selectProfile = (id: QualityProfileId) => {
    if (!availability[id].selectable) return;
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

  const activeQuote = quotes[effectiveSelected];
  const copyFor = (id: QualityProfileId) =>
    id === "cinema_ultra" ? t.profiles.cinemaUltra : t.profiles.motionStudio;
  const brandName = (id: QualityProfileId) =>
    id === "cinema_ultra" ? "CINEMA ULTRA" : "MOTION STUDIO";

  return (
    <fieldset className="space-y-4">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <legend className="text-base font-semibold tracking-tight text-ink">
          {t.profiles.chooseTitle}
        </legend>
        <span className="text-xs text-ink-muted">
          {t.profiles.durationLabel}:{" "}
          <strong className="font-semibold text-ink">{formatDurationLabel(durationSeconds)}</strong>
        </span>
      </div>

      <input type="hidden" name={fieldName} value={effectiveSelected} />

      <div
        className="grid grid-cols-1 gap-4 lg:grid-cols-2"
        role="radiogroup"
        aria-label={t.profiles.chooseTitle}
      >
        {QUALITY_PROFILE_IDS.map((id) => {
          const ui = copyFor(id);
          const source = UNIVERSAL_PROFILES[id];
          const quote = quotes[id];
          const profAvail = availability[id];
          const active = effectiveSelected === id;
          const isUltra = id === "cinema_ultra";
          const isOpen = previewId === id;

          return (
            <div
              key={id}
              className={`group relative flex flex-col justify-between rounded-2xl border p-5 transition-all sm:p-6 ${
                !profAvail.selectable
                  ? "border-border bg-surface-raised/60 opacity-90"
                  : isUltra
                    ? active
                      ? "border-[#e6cf9f]/80 bg-gradient-to-br from-[#e6cf9f]/[0.11] via-[#0d1020] to-[#7c6aef]/[0.14] shadow-[0_0_0_1px_rgba(230,207,159,0.35),0_18px_40px_-18px_rgba(230,207,159,0.28)]"
                      : "border-border-strong bg-gradient-to-br from-[#e6cf9f]/[0.05] via-surface-raised to-[#7c6aef]/[0.07] hover:border-[#e6cf9f]/50"
                    : active
                      ? "border-accent-border bg-gradient-to-br from-accent-soft/80 via-surface-raised to-surface shadow-[0_0_0_1px_rgba(124,106,239,0.35),0_14px_32px_-16px_rgba(124,106,239,0.3)]"
                      : "border-border-strong bg-surface-raised hover:border-accent-border/60"
              }`}
            >
              <div className="space-y-4">
                <div className="flex items-start justify-between gap-3">
                  <div className="space-y-1.5">
                    <span
                      className={`inline-flex items-center rounded-full px-3 py-1 text-[11px] font-semibold tracking-wide ${
                        isUltra
                          ? "border border-[#e6cf9f]/45 bg-[#e6cf9f]/15 text-[#f1dcae]"
                          : "border border-accent-border/50 bg-accent-soft text-accent"
                      }`}
                    >
                      {profAvail.selectable
                        ? ui.badge
                        : locale === "en"
                          ? "In certification · Preview only"
                          : "En certificación · Solo vista previa"}
                    </span>
                    <h3 className="text-xl font-bold tracking-tight text-ink">{brandName(id)}</h3>
                    <p className="text-xs font-medium text-ink-muted">{ui.tagline}</p>
                  </div>

                  <button
                    type="button"
                    role="radio"
                    aria-checked={active}
                    aria-disabled={!profAvail.selectable}
                    disabled={!profAvail.selectable}
                    onClick={() => selectProfile(id)}
                    className={`inline-flex min-h-[44px] shrink-0 items-center justify-center rounded-full px-4 text-xs font-semibold transition-all ${
                      !profAvail.selectable
                        ? "cursor-not-allowed border border-border bg-surface text-ink-muted"
                        : active
                          ? isUltra
                            ? "bg-[#e6cf9f] text-[#08080c] shadow-sm hover:bg-[#f1dcae]"
                            : "bg-accent text-accent-ink shadow-sm hover:bg-accent-hover"
                          : "border border-border-strong bg-surface text-ink hover:border-ink-muted"
                    }`}
                  >
                    {!profAvail.selectable
                      ? locale === "en"
                        ? "Unavailable"
                        : "Próximamente"
                      : active
                        ? t.profiles.selected
                        : t.profiles.choose}
                  </button>
                </div>

                {!profAvail.selectable && profAvail.reason && (
                  <p className="rounded-lg border border-border bg-surface px-3 py-2 text-xs text-ink-muted">
                    {locale === "en" ? profAvail.reason.en : profAvail.reason.es}
                  </p>
                )}

                <p className="text-sm leading-relaxed text-ink-muted">{ui.summary}</p>

                <ul className="space-y-2 text-sm text-ink">
                  {ui.bullets[product].map((item) => (
                    <li key={item} className="flex items-start gap-2.5">
                      <CheckIcon
                        className={`mt-1 shrink-0 ${isUltra ? "text-[#e6cf9f]" : "text-accent"}`}
                      />
                      <span>{item}</span>
                    </li>
                  ))}
                </ul>
              </div>

              <div className="mt-5 space-y-3 border-t border-border pt-4">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <div className="text-[11px] uppercase tracking-wider text-ink-muted">
                      {t.profiles.estimatedInvestment}
                    </div>
                    <div className="flex items-baseline gap-1.5">
                      <span className={`text-2xl font-bold tabular-nums ${isUltra ? "text-[#f1dcae]" : "text-ink"}`}>
                        {quote.proposedCredits}
                      </span>
                      <span className="text-xs text-ink-muted">
                        {quote.proposedCredits === 1 ? t.profiles.creditSingular : t.profiles.creditPlural}
                      </span>
                    </div>
                  </div>

                  <button
                    type="button"
                    onClick={() => setPreviewId(isOpen ? null : id)}
                    className={`inline-flex min-h-[44px] items-center gap-2 rounded-full border px-4 text-xs font-semibold transition-colors ${
                      isUltra
                        ? "border-[#e6cf9f]/45 bg-[#e6cf9f]/10 text-[#f1dcae] hover:bg-[#e6cf9f]/20"
                        : "border-accent-border/50 bg-accent-soft/70 text-ink hover:bg-accent-soft"
                    }`}
                  >
                    <PlayIcon />
                    {isOpen ? t.profiles.hideSample : t.profiles.showSample}
                  </button>
                </div>

                {isOpen && (
                  <div className="overflow-hidden rounded-xl border border-border-strong bg-black">
                    <video
                      key={source.sampleUrl}
                      src={source.sampleUrl}
                      controls
                      playsInline
                      preload="metadata"
                      className="mx-auto aspect-[9/16] max-h-[380px] w-full bg-black object-contain"
                    >
                      {locale === "en"
                        ? "Your browser does not support HTML5 video playback."
                        : "Tu navegador no admite reproducción de video HTML5."}
                    </video>
                    <div className="flex items-center justify-between gap-2 bg-surface-raised px-3.5 py-2 text-[11px] text-ink-muted">
                      <span>{`${t.profiles.realSamplePrefix} ${brandName(id)}`}</span>
                      <span>{t.profiles.noExtraCharge}</span>
                    </div>
                  </div>
                )}
              </div>
            </div>
          );
        })}
      </div>

      <details className="rounded-xl border border-border bg-surface-raised/60 px-4 py-3 text-xs text-ink-muted">
        <summary className="cursor-pointer font-medium text-ink">
          {`${t.profiles.summarySummaryPrefix} (${brandName(effectiveSelected)})`}
        </summary>
        <p className="mt-2 leading-relaxed">
          {locale === "en"
            ? `Current estimate for ${formatDurationLabel(durationSeconds)}: ${activeQuote.proposedCredits} proposed credits (minimum reference: USD ${activeQuote.suggestedMinRetailUsd.toFixed(2)}). `
            : `Estimación actual para ${formatDurationLabel(durationSeconds)}: ${activeQuote.proposedCredits} créditos propuestos (referencia mínima sugerida: USD ${activeQuote.suggestedMinRetailUsd.toFixed(2)}). `}
          {t.profiles.summaryNote}
        </p>
      </details>
    </fieldset>
  );
}
