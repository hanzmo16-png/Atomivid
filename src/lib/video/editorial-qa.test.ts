import assert from "node:assert/strict";
import test from "node:test";
import { checkScriptEditorialQuality, verifyCaptionParity } from "./editorial-qa";

test("checkScriptEditorialQuality detects 'Bolsuras' non-existent word from pilot 62ea6031", () => {
  const res = checkScriptEditorialQuality({
    segments: [
      { text: "Bolsuras globales colapsarían mientras la moneda pierda todo valor.", visualQuery: "stock exchange floor" },
    ],
  }, { language: "es" });
  assert.equal(res.ok, false);
  assert.ok(res.errors.some((e) => e.code === "NON_EXISTENT_WORD" && e.token?.toLowerCase() === "bolsuras"));
});

test("checkScriptEditorialQuality passes clean Spanish Reel narration", () => {
  const res = checkScriptEditorialQuality({
    segments: [
      { text: "Imagina que mañana decodificamos un mensaje extraterrestre definitivo.", visualQuery: "observatory control room" },
      { text: "Las bolsas globales colapsarían mientras la moneda pierde todo valor.", visualQuery: "stock trading floor" },
      { text: "Lo aterrador no es descubrir que estamos solos en el cosmos.", visualQuery: "deep space signal" },
      { text: "Sino confirmar que finalmente alguien contestó al otro lado.", visualQuery: "glowing signal waveform" },
    ],
  }, { language: "es" });
  assert.equal(res.ok, true);
  assert.equal(res.errors.length, 0);
});

test("checkScriptEditorialQuality detects duplication, incomplete sentence, agreement, encoding, and mixed-script", () => {
  const dup = checkScriptEditorialQuality({ segments: [{ text: "La la señal llegó ayer.", visualQuery: "a" }] }, { language: "es" });
  assert.ok(dup.errors.some((e) => e.code === "WORD_DUPLICATION"));

  const inc = checkScriptEditorialQuality({ segments: [{ text: "Los gobiernos suspenderían para", visualQuery: "a" }] }, { language: "es" });
  assert.ok(inc.errors.some((e) => e.code === "INCOMPLETE_SENTENCE"));

  const agr = checkScriptEditorialQuality({ segments: [{ text: "El señal cambió el mundo.", visualQuery: "a" }] }, { language: "es" });
  assert.ok(agr.errors.some((e) => e.code === "AGREEMENT_ERROR"));

  const enc = checkScriptEditorialQuality({ segments: [{ text: "Texto corrupto \uFFFD aquí.", visualQuery: "a" }] }, { language: "es" });
  assert.ok(enc.errors.some((e) => e.code === "CORRUPTED_ENCODING"));

  const mix = checkScriptEditorialQuality({ segments: [{ text: "Sеñal con letra cirílica.", visualQuery: "a" }] }, { language: "es" });
  assert.ok(mix.errors.some((e) => e.code === "MIXED_SCRIPT_WORD"));
});

test("verifyCaptionParity catches altered/dropped words and orphaned punctuation", () => {
  const script = {
    segments: [
      { text: "Las bolsas globales colapsarían hoy.", visualQuery: "stock exchange" },
    ],
  };
  const ok = verifyCaptionParity(script, [
    { text: "Las bolsas globales", startSeconds: 0, endSeconds: 1.5 },
    { text: "colapsarían hoy.", startSeconds: 1.5, endSeconds: 3.0 },
  ]);
  assert.equal(ok.ok, true);

  const altered = verifyCaptionParity(script, [
    { text: "Bolsuras globales colapsarían hoy.", startSeconds: 0, endSeconds: 3.0 },
  ]);
  assert.equal(altered.ok, false);
  assert.ok(altered.errors.some((e) => e.code === "CAPTION_PARITY_MISMATCH"));

  const dropped = verifyCaptionParity(script, [
    { text: "Las bolsas globales hoy.", startSeconds: 0, endSeconds: 3.0 },
  ]);
  assert.equal(dropped.ok, false);
  assert.ok(dropped.errors.some((e) => e.code === "CAPTION_PARITY_MISMATCH"));
});
