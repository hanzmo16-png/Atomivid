import test from "node:test";
import assert from "node:assert/strict";
import { detectLocaleFromHeader, resolveLocale } from "./index";
import { MESSAGES } from "./messages";

function collectKeys(obj: unknown, prefix = ""): string[] {
  if (!obj || typeof obj !== "object" || Array.isArray(obj)) return [prefix];
  const out: string[] = [];
  for (const [k, v] of Object.entries(obj)) {
    const next = prefix ? `${prefix}.${k}` : k;
    out.push(...collectKeys(v, next));
  }
  return out.sort();
}

test("diccionarios ES y EN mantienen paridad exacta de claves (cero traducciones faltantes)", () => {
  const esKeys = collectKeys(MESSAGES.es);
  const enKeys = collectKeys(MESSAGES.en);
  assert.deepEqual(enKeys, esKeys);
});

test("resolución de idioma respeta precedencia: explícito > cookie > navegador > español por defecto", () => {
  assert.equal(detectLocaleFromHeader("en-US,en;q=0.9,es;q=0.8"), "en");
  assert.equal(detectLocaleFromHeader("es-MX,es;q=0.9,en;q=0.5"), "es");
  assert.equal(detectLocaleFromHeader("fr-FR,de;q=0.8"), null);

  assert.equal(resolveLocale({ explicit: "en", cookie: "es", acceptLanguage: "es-MX" }), "en");
  assert.equal(resolveLocale({ cookie: "en", acceptLanguage: "es-MX" }), "en");
  assert.equal(resolveLocale({ acceptLanguage: "en-GB" }), "en");
  assert.equal(resolveLocale({ acceptLanguage: "fr-FR" }), "es");
  assert.equal(resolveLocale({}), "es");
});
