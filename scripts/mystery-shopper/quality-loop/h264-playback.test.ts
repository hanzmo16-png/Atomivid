/**
 * Punto A (t988u): reproducción REAL de H.264/AAC en Google Chrome con una muestra acotada de 256 KiB
 * de un MP4 faststart local (sin red, sin producción, sin egreso). Control: el Chromium de Playwright
 * no tiene el códec (causa raíz del BLOCKED de playback-sample en MP4).
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, writeFileSync, appendFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { GOOGLE_CHROME_STABLE, probePlayback, resolveInspectorBrowser } from "./playback-probe";

const SAMPLE = 262144;
const inCI = process.env.CI === "1" || process.env.CI === "true";
const hasFfmpeg = (() => { try { execFileSync("ffmpeg", ["-version"], { stdio: "ignore" }); return true; } catch { return false; } })();
// Igual que browser.ts: import dinámico sin tipos, porque playwright no es dependencia del paquete
// (el job `pruebas` lo instala en el runner).
type Launcher = { launch(o: { headless: boolean; executablePath?: string }): Promise<{ version(): string; newPage(): Promise<{ evaluate(fn: string): Promise<unknown>; goto(u: string): Promise<unknown> }>; close(): Promise<void> }> };
async function loadPlaywright(): Promise<{ chromium: Launcher } | null> { try { return await import(process.env.PLAYWRIGHT_MODULE || "playwright") as { chromium: Launcher }; } catch { return null; } }

test("resolveInspectorBrowser: MS_CHROME > Chrome estable > Chromium de Playwright", () => {
  assert.equal(resolveInspectorBrowser({ MS_CHROME: "/x/chrome" }, () => false), "/x/chrome");
  assert.equal(resolveInspectorBrowser({}, p => p === GOOGLE_CHROME_STABLE), GOOGLE_CHROME_STABLE);
  assert.equal(resolveInspectorBrowser({}, () => false), undefined);
});

test("Google Chrome reproduce de verdad H.264/AAC desde una muestra de 256 KiB; el Chromium de Playwright no", async t => {
  const pw = await loadPlaywright();
  const ready = pw && hasFfmpeg && existsSync(GOOGLE_CHROME_STABLE);
  if (!ready) { if (inCI) assert.fail("CI sin Playwright/ffmpeg/Google Chrome: la prueba no puede omitirse"); t.skip("faltan Playwright, ffmpeg o Chrome en local"); return; }
  const dir = mkdtempSync(join(tmpdir(), "h264-"));
  const mp4 = join(dir, "reel.mp4");
  execFileSync("ffmpeg", ["-loglevel", "error", "-y", "-f", "lavfi", "-i", "testsrc=size=1080x1920:rate=30", "-f", "lavfi", "-i", "sine=frequency=440",
    "-t", "30", "-c:v", "libx264", "-profile:v", "high", "-pix_fmt", "yuv420p", "-c:a", "aac", "-movflags", "+faststart", mp4]);
  const base64 = readFileSync(mp4).subarray(0, SAMPLE).toString("base64");
  const probe = async (executablePath: string | undefined) => {
    const browser = await pw!.chromium.launch({ headless: true, executablePath });
    try { const page = await browser.newPage(); await page.goto("about:blank");
      return { version: browser.version(), r: await probePlayback(page, { base64, mime: "video/mp4", codecs: "avc1.640028, mp4a.40.2" }) };
    } finally { await browser.close(); }
  };
  const chrome = await probe(GOOGLE_CHROME_STABLE);
  assert.equal(chrome.r.canPlay, "probably", `Chrome ${chrome.version} debe declarar H.264/AAC`);
  assert.equal(chrome.r.played, true, `Chrome ${chrome.version} debe avanzar currentTime con H.264`);
  assert.ok(chrome.r.currentTime > 0);
  const bundled = await probe(undefined);
  // Control documental de la causa raíz; si Playwright incorporara el códec, el fallo pide revisar el diagnóstico.
  assert.equal(bundled.r.played, false, `Chromium de Playwright ${bundled.version} reprodujo H.264: revisar la causa raíz documentada`);
  const evidence = { checkId: "playback-h264-instrument", sampleBytes: SAMPLE, chrome: { version: chrome.version, ...chrome.r }, playwrightChromium: { version: bundled.version, ...bundled.r } };
  if (process.env.AQL_EVIDENCE_DIR) appendFileSync(join(process.env.AQL_EVIDENCE_DIR, "h264-playback.jsonl"), JSON.stringify(evidence) + "\n");
  writeFileSync(join(dir, "evidence.json"), JSON.stringify(evidence));
  t.diagnostic(JSON.stringify(evidence));
});
