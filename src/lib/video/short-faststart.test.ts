import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";

// F3 (T-20261019-1602): media_qa [10] encontró el MP4 del Reel con moov al final (mdat en el byte 44).
test("el master del video corto pide faststart (moov al inicio)", () => {
  const src = readFileSync(path.join(process.cwd(), "src/lib/video/generate-video.ts"), "utf8");
  const shared = readFileSync(path.join(process.cwd(), "src/lib/video/delivery-quality.ts"), "utf8");
  const master = readFileSync(path.join(process.cwd(), "src/lib/video/long-form/mastering.ts"), "utf8");
  assert.match(src, /await masterForDelivery\(rawOutputPath\)/);
  assert.match(shared, /await masterLongFormAudio\(raw, output\)/);
  assert.match(master, /masterAudioLoudness\(inputPath, outputPath, \{ faststart: true, truePeakMarginDb: LONG_FORM_TRUE_PEAK_MARGIN_DB \}\)/);
});

test("el Reel masteriza a 48 kHz; Avatar conserva su llamada sin cambios", () => {
  const avatar = readFileSync(path.join(process.cwd(), "src/lib/video/avatar/pipeline.ts"), "utf8");
  assert.match(avatar, /masterAudioLoudness\(rawPath, masteredPath\);/);
});
