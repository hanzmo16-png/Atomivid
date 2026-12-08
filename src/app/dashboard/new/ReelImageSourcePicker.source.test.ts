/**
 * Auditoría Reels 2026-12-07: los avisos de costo FLUX/Recraft usaban `border-line`, un color que no existe en el
 * sistema visual (globals.css): Tailwind no genera la clase y el borde caía al color del texto. Cada color de borde del
 * selector debe ser un token definido.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const picker = readFileSync(new URL("./ReelImageSourcePicker.tsx", import.meta.url), "utf8");
const tokens = new Set([...readFileSync(new URL("../../globals.css", import.meta.url), "utf8").matchAll(/--color-([a-z-]+)\s*:/g)].map(m => m[1]));

test("el selector de imágenes solo usa colores de borde definidos en globals.css", () => {
  const used = [...picker.matchAll(/\bborder-([a-z]+(?:-[a-z]+)*)\b/g)].map(m => m[1]).filter(c => !/^(t|b|l|r|x|y|0|2|4|8)$/.test(c));
  assert.ok(used.length > 0);
  for (const c of used) assert.ok(tokens.has(c), `border-${c} no es un token de color`);
});
