#!/usr/bin/env node
/**
 * Generates a self-contained HTML comparative contact sheet for perceptual
 * duplicate groups reported inside `visual-report.json` (zero network/API spend).
 *
 * Usage:
 *   node scripts/build-perceptual-contact-sheet.mjs <visual-report.json> [assets-dir] [out.html]
 */
import fs from "node:fs";
import path from "node:path";

const reportPath = process.argv[2];
const assetsDir = process.argv[3] || "";
const outPath = process.argv[4] || "perceptual-contact-sheet.html";

if (!reportPath || !fs.existsSync(reportPath)) {
  console.error("Usage: node scripts/build-perceptual-contact-sheet.mjs <visual-report.json> [assets-dir] [out.html]");
  process.exit(2);
}

const report = JSON.parse(fs.readFileSync(reportPath, "utf8"));
const scenesById = new Map((report.scenes ?? []).map((s) => [s.shotId, s]));
const groups = (report.summary?.repeatedAssets ?? []).filter((g) => (g.matchedBy ?? []).includes("hash perceptual"));

const esc = (s) =>
  String(s ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");

function imgDataUri(scene) {
  if (!assetsDir || !scene?.assetRef) return null;
  const candidate = path.join(assetsDir, path.basename(scene.assetRef));
  if (!fs.existsSync(candidate)) return null;
  const ext = path.extname(candidate).toLowerCase();
  const mime = ext === ".png" ? "image/png" : ext === ".webp" ? "image/webp" : "image/jpeg";
  return `data:${mime};base64,${fs.readFileSync(candidate).toString("base64")}`;
}

const sections = groups.map((g, gi) => {
  const secTotal = (g.shots ?? []).reduce((sum, id) => sum + Number(scenesById.get(id)?.durationSec ?? 0), 0);
  const audit = g.perceptualAudit
    ? `${esc(g.perceptualAudit.algorithm)} | maxDist=${g.perceptualAudit.maxDistance}/${g.perceptualAudit.threshold}${g.perceptualAudit.lowEntropyWarning ? " | LOW ENTROPY WARNING" : ""}`
    : "sin perceptualAudit (reporte heredado)";
  const cards = (g.shots ?? []).map((id) => {
    const s = scenesById.get(id);
    const src = imgDataUri(s);
    const thumb = src
      ? `<img src="${src}" alt="${esc(id)}" style="width:100%;aspect-ratio:16/9;object-fit:cover;border-radius:6px;" />`
      : `<div style="aspect-ratio:16/9;display:flex;align-items:center;justify-content:center;background:#1e293b;color:#94a3b8;border-radius:6px;font-size:12px;">imagen no disponible localmente</div>`;
    return `<div style="background:#0f172a;border:1px solid #334155;border-radius:8px;padding:10px;">
      ${thumb}
      <div style="margin-top:8px;font-family:monospace;font-size:12px;color:#e2e8f0;">${esc(id)}</div>
      <div style="font-size:11px;color:#94a3b8;">${esc(s?.startSec ?? "?")}–${esc(s?.endSec ?? "?")}s (${esc(s?.durationSec ?? "?")}s) · ${esc(s?.provenance ?? "?")}</div>
      <div style="font-size:11px;color:#64748b;word-break:break-all;">${esc(s?.assetRef ?? "sin assetRef")}</div>
    </div>`;
  }).join("\n");

  return `<section style="margin-bottom:28px;">
    <h2 style="font-size:16px;margin:0 0 6px;">Grupo perceptual #${gi + 1} — ${g.shots.length} plano(s), ${secTotal.toFixed(2)}s</h2>
    <div style="font-size:12px;color:#cbd5e1;margin-bottom:10px;">matchedBy: ${esc((g.matchedBy ?? []).join(", "))} · ${audit}</div>
    <div style="display:grid;grid-template-columns:repeat(auto-fill,minmax(240px,1fr));gap:12px;">${cards}</div>
  </section>`;
}).join("\n");

const html = `<!doctype html>
<html lang="es"><head><meta charset="utf-8"><title>Hoja de contacto perceptual — ${esc(report.requestId)}</title></head>
<body style="background:#020617;color:#f8fafc;font-family:system-ui,sans-serif;padding:24px;max-width:1400px;margin:0 auto;">
  <h1 style="font-size:20px;margin:0 0 6px;">Hoja de contacto perceptual — ${esc(report.requestId)}</h1>
  <p style="font-size:13px;color:#94a3b8;margin:0 0 24px;">Escenas: ${esc(report.summary?.scenes ?? 0)} · Grupos perceptuales: ${groups.length} · Generado offline (USD 0).</p>
  ${sections || "<p>Sin grupos perceptuales reportados.</p>"}
</body></html>`;

fs.writeFileSync(outPath, html, "utf8");
console.log(JSON.stringify({ outPath, requestId: report.requestId, perceptualGroups: groups.length }));
