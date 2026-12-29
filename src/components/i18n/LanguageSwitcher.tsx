"use client";

import { useRouter } from "next/navigation";
import { LOCALE_COOKIE_NAME, type AppLocale } from "@/lib/i18n";

/**
 * Selector universal de idioma de interfaz (`ES | EN`).
 * Independiente del idioma del contenido generado (un cliente puede usar la app en español
 * y producir videos en inglés, o viceversa). Persiste vía POST /api/locale + localStorage.
 */
export function LanguageSwitcher({
  locale,
  onChange,
  compact = false,
}: {
  locale: AppLocale;
  onChange?: (next: AppLocale) => void;
  compact?: boolean;
}) {
  const router = useRouter();

  const select = async (next: AppLocale) => {
    if (next === locale) return;
    try {
      window.localStorage.setItem(LOCALE_COOKIE_NAME, next);
      await fetch("/api/locale", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ locale: next }),
      });
    } catch {
      // Ignore network/storage failures in restricted browsing contexts.
    }
    onChange?.(next);
    router.refresh();
  };

  return (
    <div
      className="inline-flex min-h-[40px] items-center rounded-full border border-border-strong bg-surface-raised/90 p-0.5 text-xs font-semibold"
      role="group"
      aria-label={locale === "en" ? "Interface language" : "Idioma de la interfaz"}
    >
      {(["es", "en"] as const).map((code) => {
        const active = locale === code;
        return (
          <button
            key={code}
            type="button"
            onClick={() => void select(code)}
            aria-pressed={active}
            className={`inline-flex min-h-[34px] items-center justify-center rounded-full uppercase transition-colors ${
              compact ? "px-2.5" : "px-3"
            } ${
              active
                ? "bg-[#e6cf9f] text-[#08080c]"
                : "text-ink-muted hover:text-ink"
            }`}
          >
            {code}
          </button>
        );
      })}
    </div>
  );
}
