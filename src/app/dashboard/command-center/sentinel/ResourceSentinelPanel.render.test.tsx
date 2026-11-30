import { test } from "node:test";
import assert from "node:assert/strict";
import { renderToStaticMarkup } from "react-dom/server";
import { ResourceSentinelPanel } from "./ResourceSentinelPanel";
import { buildSentinelView } from "@/lib/command-center/sentinel/view";
import { SENTINEL_CONTRACT_VERSION } from "@/lib/command-center/sentinel/contract";

const NOW = "2026-11-27T15:00:00.000Z";

test("panel Sentinel: tarjetas por proveedor con semáforo, saldo, consumo, autonomía, alertas, enlace y hora", () => {
  const html = renderToStaticMarkup(<ResourceSentinelPanel view={buildSentinelView({
    version: SENTINEL_CONTRACT_VERSION, generatedAt: NOW, timezone: "America/Cancun", source: "existing-supply-tables", errors: ["pi_supply_alerts unavailable"],
    providers: [
      { provider: "elevenlabs", aliases: ["elevenlabs"], unit: "character", balance: { status: "REAL", value: 1200, estimated: null, staleValue: null, checkedAt: "2026-11-27T14:58:00.000Z", source: "provider_api", health: "OK" }, committedUsd: 0, openOperations: 0, free: 1200, consumptionUsd: { day: 0, week: 3, month: 9 }, autonomy: { days: 0.5, basis: "engine" }, level: "RED", reason: "RED", limits: { dailyUsd: 3, monthlyUsd: 30, enabled: true }, recentAlerts: null },
      { provider: "luma", aliases: ["luma"], unit: null, balance: { status: "UNKNOWN", value: null, estimated: null, staleValue: null, checkedAt: null, source: null, health: null }, committedUsd: null, openOperations: null, free: null, consumptionUsd: { day: null, week: null, month: null }, autonomy: { days: null, basis: null }, level: "UNKNOWN", reason: "policy unconfigured", limits: null, recentAlerts: null },
    ],
  })} />);
  assert.ok(html.includes('aria-labelledby="sentinel-title"'));
  assert.ok(html.includes('data-testid="sentinel-card-elevenlabs"') && html.includes('data-level="RED"'));
  assert.ok(html.includes("Semáforo: Recargar ya"));
  assert.ok(html.includes("1,200 caracteres"));
  assert.ok(html.includes("12 h"), "autonomía de medio día en horas");
  assert.ok(html.includes("Recarga urgente"));
  assert.ok(html.includes('href="https://elevenlabs.io/app/subscription"') && html.includes('rel="noopener noreferrer"'));
  assert.ok(html.includes("Última actualización") && html.includes('dateTime="2026-11-27T14:58:00.000Z"'));
  // Desconocido explícito, sin cifras inventadas.
  assert.ok(html.includes('data-testid="sentinel-card-luma"') && html.includes("Semáforo: Desconocido"));
  assert.ok(html.includes("Nunca se registró un saldo verificable"));
  assert.ok(html.includes("Limitaciones o errores de esta lectura") && html.includes("<li>pi_supply_alerts unavailable</li>"));
  assert.ok(html.includes("1 proveedor requiere recarga o revisión."));
  assert.ok(html.includes("min-h-11"), "enlaces táctiles de 44 px");
  assert.ok(html.includes('data-status="REAL"') && html.includes('data-status="UNKNOWN"'));
  assert.ok(html.includes("(ledger PI, parcial)"), "el consumo se etiqueta como parcial");
});

test("panel Sentinel sin datos: aviso honesto, sin tarjetas", () => {
  const html = renderToStaticMarkup(<ResourceSentinelPanel view={buildSentinelView(null)} />);
  assert.ok(html.includes("No se autoriza gasto con datos desconocidos"));
  assert.ok(!html.includes("sentinel-card-"));
});

test("panel Sentinel: recursos por producto con motivo, acción y responsable; acción por proveedor", () => {
  const html = renderToStaticMarkup(<ResourceSentinelPanel view={buildSentinelView({
    version: SENTINEL_CONTRACT_VERSION, generatedAt: NOW, timezone: "America/Cancun", source: "sentinel-engine", errors: [],
    products: { "audio-podcast": { ready: false, blockers: ["BALANCE_STALE", "REGISTRY_MANUAL_OBSERVATION_ONLY"] }, reels: { ready: true, blockers: [] } },
    providers: [{ provider: "openai", aliases: ["openai"], unit: "usd", balance: { status: "ESTIMATED", value: null, estimated: 16.38, staleValue: null, checkedAt: "2026-11-27T14:00:00.000Z", source: "manual_entry", health: null },
      committedUsd: null, openOperations: null, free: null, consumptionUsd: { day: null, week: null, month: null }, autonomy: { days: null, basis: null }, level: "UNKNOWN",
      reason: "CROSS_PRODUCT_LEDGER_COVERAGE_UNVERIFIED", limits: null, recentAlerts: null, registry: "REGISTRY_MANUAL_OBSERVATION_ONLY" }],
  })} />);
  assert.ok(html.includes('data-testid="sentinel-products"') && html.includes("Recursos por producto"));
  assert.ok(html.includes('data-testid="sentinel-product-audio-podcast"') && html.includes('data-ready="false"'));
  assert.ok(html.includes('data-testid="sentinel-product-reels"') && html.includes('data-ready="true"'));
  assert.ok(html.includes("Audio Podcast: Bloqueado") && html.includes("Reels: Recursos verificados"));
  assert.ok(html.includes('data-code="BALANCE_STALE"') && html.includes("Debe actuar: dueño"));
  assert.ok(html.includes("≈ 16.38 USD"), "el estimado se marca con ≈");
  assert.ok(!html.includes('data-status="REAL"'), "un estimado nunca aparece como saldo real");
  assert.ok(html.includes('data-testid="sentinel-actions"') && html.includes("Acción recomendada"));
  assert.ok(html.includes("solo observación manual (no es saldo confirmado)"));
  assert.ok(html.includes("min-h-11"), "resumen plegable táctil");
});
