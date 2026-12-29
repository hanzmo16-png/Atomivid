/**
 * Arquitectura centralizada de internacionalización (i18n) de ATOMIVID.
 *
 * - Idiomas actuales: `es` (Español) y `en` (English).
 * - Extensible: agregar un idioma nuevo requiere solo añadir su código a `SUPPORTED_LOCALES`
 *   y su diccionario tipado en `messages.ts`.
 * - Independiente del idioma del contenido generado: un cliente puede usar la interfaz
 *   en español y producir videos en inglés, o viceversa.
 * - Precedencia de resolución:
 *     1. Preferencia explícita del usuario (cookie `atomivid_locale` / cuenta).
 *     2. Idioma del navegador (`Accept-Language` o `navigator.language`).
 *     3. Español (`es`) por defecto.
 */

export const SUPPORTED_LOCALES = ["es", "en"] as const;
export type AppLocale = (typeof SUPPORTED_LOCALES)[number];
export const DEFAULT_LOCALE: AppLocale = "es";
export const LOCALE_COOKIE_NAME = "atomivid_locale";
export const LOCALE_COOKIE_MAX_AGE = 60 * 60 * 24 * 365; // 1 año

export function isAppLocale(value: unknown): value is AppLocale {
  return typeof value === "string" && (SUPPORTED_LOCALES as readonly string[]).includes(value);
}

/** Detecta el idioma preferido desde un header `Accept-Language` o `navigator.language`. */
export function detectLocaleFromHeader(acceptLanguage: string | null | undefined): AppLocale | null {
  if (!acceptLanguage) return null;
  const parts = acceptLanguage
    .split(",")
    .map((p) => {
      const [lang, qPart] = p.trim().split(";");
      const q = qPart?.startsWith("q=") ? Number(qPart.slice(2)) : 1;
      return { tag: (lang ?? "").trim().toLowerCase(), q: Number.isFinite(q) ? q : 0 };
    })
    .sort((a, b) => b.q - a.q);

  for (const { tag } of parts) {
    if (tag === "en" || tag.startsWith("en-")) return "en";
    if (tag === "es" || tag.startsWith("es-")) return "es";
  }
  return null;
}

/** Resuelve el idioma efectivo respetando: preferencia explícita > navegador > default. */
export function resolveLocale(opts: {
  explicit?: string | null;
  cookie?: string | null;
  acceptLanguage?: string | null;
}): AppLocale {
  const fromExplicit = opts.explicit?.trim().toLowerCase();
  if (isAppLocale(fromExplicit)) return fromExplicit;
  const fromCookie = opts.cookie?.trim().toLowerCase();
  if (isAppLocale(fromCookie)) return fromCookie;
  return detectLocaleFromHeader(opts.acceptLanguage) ?? DEFAULT_LOCALE;
}
