import test from "node:test";
import assert from "node:assert/strict";
import {
  EXAMPLE_SEED, evaluateProviderBalance, mergeRegistrySnapshots, registryEntryFromRow, registrySentinelSnapshots,
  registrySummary, validateRegistryEntry, type BalanceRegistryEntry,
} from "./balance-registry";
import { buildSentinelOverview, type SentinelInput } from "./sentinel";
import { qualityReadiness } from "./quality-readiness";
import { providerReadiness } from "../mystery-shopper/quality-loop/policy";

const NOW = Date.parse("2026-11-30T15:00:00Z");
const iso = (offsetMs: number) => new Date(NOW + offsetMs).toISOString();
const MIN = 60_000, HOUR = 3_600_000;
const entry = (patch: Partial<BalanceRegistryEntry> = {}): BalanceRegistryEntry => ({
  provider: "elevenlabs", amount: 40, currency: "USD", origin: "api_confirmed", creditKind: "prepaid",
  observedAt: iso(-MIN), recordedBy: "supply-cron", expiresAt: iso(HOUR), providerHealth: "OK", evidenceRef: "GET /v1/user/subscription 200", ...patch,
});
const manual = (patch: Partial<BalanceRegistryEntry> = {}) => entry({ origin: "manual_observation", providerHealth: null, evidenceRef: null, recordedBy: "hans", ...patch });

test("estimado o manual NO desbloquea: BLOCKED con motivo y sin monto confirmado", () => {
  for (const [origin, reason] of [["manual_observation", "REGISTRY_MANUAL_OBSERVATION_ONLY"], ["estimated", "REGISTRY_ESTIMATE_ONLY"]] as const) {
    const r = evaluateProviderBalance([manual({ origin, amount: 999 })], "elevenlabs", NOW);
    assert.equal(r.status, "BLOCKED");
    assert.equal(r.reason, reason);
    assert.equal(r.confirmed, null, "un estimado jamás es saldo confirmado");
    assert.equal(r.unconfirmedReference?.origin, origin, "la referencia se conserva aparte y etiquetada");
  }
  // Un estimado más reciente no tapa ni sustituye a un confirmado; tampoco suma con él.
  const both = evaluateProviderBalance([entry({ amount: 5 }), manual({ amount: 500, observedAt: iso(-1000) })], "elevenlabs", NOW);
  assert.equal(both.status, "CONFIRMED");
  assert.equal(both.confirmed?.amount, 5);
});

test("vencido bloquea: un api_confirmed caducado da REGISTRY_EXPIRED, nunca PASS ni SKIP", () => {
  const expired = entry({ observedAt: iso(-2 * HOUR), expiresAt: iso(-HOUR) });
  const r = evaluateProviderBalance([expired], "elevenlabs", NOW);
  assert.deepEqual([r.status, r.reason, r.confirmed], ["BLOCKED", "REGISTRY_EXPIRED", null]);
  assert.equal(evaluateProviderBalance([expired], "elevenlabs", Date.parse(expired.expiresAt)).status, "BLOCKED", "en el instante de caducidad ya no vale");
  // Confirmación vencida + estimado vigente: sigue bloqueado por vencimiento.
  assert.equal(evaluateProviderBalance([expired, manual()], "elevenlabs", NOW).reason, "REGISTRY_EXPIRED");
  // Estimado vencido: bloqueado y sin referencia.
  const old = evaluateProviderBalance([manual({ observedAt: iso(-2 * HOUR), expiresAt: iso(-HOUR) })], "elevenlabs", NOW);
  assert.deepEqual([old.status, old.reason, old.unconfirmedReference], ["BLOCKED", "REGISTRY_EXPIRED", null]);
  assert.equal(evaluateProviderBalance([], "elevenlabs", NOW).reason, "REGISTRY_MISSING");
  assert.equal(registrySentinelSnapshots([expired], NOW).length, 0, "lo vencido no llega al Sentinel");
});

test("confirmado vigente desbloquea el registro; cero, futuro o sin evidencia no", () => {
  const r = evaluateProviderBalance([entry()], "elevenlabs", NOW);
  assert.deepEqual([r.status, r.reason, r.confirmed?.amount], ["CONFIRMED", "CONFIRMED", 40]);
  assert.equal(evaluateProviderBalance([entry({ amount: 0 })], "elevenlabs", NOW).reason, "REGISTRY_CONFIRMED_NOT_POSITIVE");
  assert.equal(evaluateProviderBalance([entry({ observedAt: iso(MIN), expiresAt: iso(HOUR) })], "elevenlabs", NOW).reason, "REGISTRY_MISSING", "una observación futura no es evidencia");
  assert.equal(validateRegistryEntry(entry({ evidenceRef: null })), "API_CONFIRMED_WITHOUT_EVIDENCE");
  assert.equal(evaluateProviderBalance([entry({ evidenceRef: "" })], "elevenlabs", NOW).status, "BLOCKED");
  assert.equal(validateRegistryEntry(manual({ providerHealth: "OK" })), "HEALTH_ONLY_FOR_API_CONFIRMED");
  assert.equal(validateRegistryEntry(entry({ recordedBy: " " })), "INVALID_RECORDED_BY");
  assert.equal(validateRegistryEntry(entry({ expiresAt: iso(-MIN) })), "INVALID_DATES");
  assert.equal(validateRegistryEntry(entry({ amount: Number.NaN })), "INVALID_AMOUNT");
  assert.equal(validateRegistryEntry(entry({ provider: "runway" as never })), "INVALID_PROVIDER");
  assert.equal(evaluateProviderBalance([entry()], "openai", NOW).reason, "REGISTRY_MISSING", "otro proveedor no hereda la confirmación");
});

test("crédito de suscripción no confirmado no cuenta; confirmado por API sí", () => {
  const sub = manual({ provider: "heygen", creditKind: "subscription", amount: 100, currency: "CREDITS" });
  const h = evaluateProviderBalance([sub], "heygen", NOW);
  assert.deepEqual([h.status, h.reason, h.confirmed, h.unconfirmedReference], ["BLOCKED", "REGISTRY_SUBSCRIPTION_UNCONFIRMED", null, null]);
  assert.equal(registrySentinelSnapshots([sub], NOW).length, 0, "ni siquiera como estimado");
  // Junto a un prepago manual, el crédito de suscripción no se suma ni se usa como referencia.
  const mixed = evaluateProviderBalance([sub, manual({ provider: "heygen", amount: 7, currency: "CREDITS", observedAt: iso(-2 * MIN) })], "heygen", NOW);
  assert.equal(mixed.unconfirmedReference?.amount, 7);
  const confirmed = evaluateProviderBalance([entry({ provider: "heygen", creditKind: "subscription", currency: "CREDITS" })], "heygen", NOW);
  assert.equal(confirmed.status, "CONFIRMED");
  assert.equal(validateRegistryEntry(manual({ provider: "openai", currency: "CREDITS" })), "INVALID_CURRENCY", "OpenAI/Anthropic solo en USD");
});

test("semilla de ejemplo: OpenAI 16.38 y Anthropic 28.23 son observaciones manuales que no desbloquean", () => {
  assert.deepEqual(EXAMPLE_SEED.map(e => [e.provider, e.amount, e.currency, e.origin]), [["openai", 16.38, "USD", "manual_observation"], ["anthropic", 28.23, "USD", "manual_observation"]]);
  for (const e of EXAMPLE_SEED) assert.equal(validateRegistryEntry(e), null);
  const during = Date.parse("2026-11-30T15:00:00Z");
  for (const p of ["openai", "anthropic"] as const) {
    const r = evaluateProviderBalance(EXAMPLE_SEED, p, during);
    assert.deepEqual([r.status, r.reason, r.confirmed], ["BLOCKED", "REGISTRY_MANUAL_OBSERVATION_ONLY", null]);
  }
  assert.deepEqual(registrySummary(EXAMPLE_SEED, during).state, "READ");
  assert.equal(evaluateProviderBalance(EXAMPLE_SEED, "openai", Date.parse("2026-12-01T05:00:00Z")).reason, "REGISTRY_EXPIRED");
});

test("filas de la base: lo inválido se descarta, los numéricos en texto se aceptan", () => {
  const row = { provider: "anthropic", amount: "28.2300", currency: "USD", origin: "manual_observation", credit_kind: "prepaid", observed_at: iso(-MIN), recorded_by: "hans", expires_at: iso(HOUR), provider_health: null, evidence_ref: null };
  assert.equal(registryEntryFromRow(row)?.amount, 28.23);
  assert.equal(registryEntryFromRow({ ...row, origin: "api_confirmed" }), null, "api_confirmed sin evidencia se descarta");
  assert.equal(registryEntryFromRow({ ...row, origin: "guess" }), null);
});

// Integración con el Sentinel real (buildSentinelOverview) y con la readiness real.
const sentinelInput = (snapshots: SentinelInput["snapshots"]): SentinelInput => ({
  now: NOW, ledgerComplete: true, historySince: new Date(NOW - 20 * 86_400_000).toISOString(), operations: [], reservations: [],
  policies: [{ provider: "elevenlabs", unit: "usd", unit_cost_usd: 1, enabled: true, timezone: "UTC" }], snapshots,
});
test("Sentinel: el registro nunca crea saldo REAL; el estimado es ESTIMATED con available vacío", () => {
  const est = buildSentinelOverview(sentinelInput(registrySentinelSnapshots([manual({ amount: 999 })], NOW))).accounts[0]!;
  assert.equal(est.balanceStatus, "ESTIMATED");
  assert.equal(est.available, null, "el valor confirmado queda vacío");
  assert.equal(est.free, null);
  assert.notEqual(est.level, "GREEN");
  // Una fila api_confirmed escrita en el registro (escritura humana posible) NO se inyecta como provider_api.
  assert.deepEqual(registrySentinelSnapshots([entry({ evidenceRef: "trust me" })], NOW), []);
  const forged = buildSentinelOverview(sentinelInput(mergeRegistrySnapshots([], registrySentinelSnapshots([entry()], NOW)))).accounts[0]!;
  assert.equal(forged.balanceStatus, "UNKNOWN");
  assert.equal(forged.available, null);
});

test("merge: la evidencia de pi_capacity_snapshots nunca se sustituye ni se degrada", () => {
  const api = { provider: "elevenlabs", unit: "usd" as const, available: 30, checked_at: iso(-2 * MIN), reliability: "provider_api" as const, health: "OK" as const };
  const failed = { provider: "elevenlabs", unit: "usd" as const, available: null, checked_at: iso(-30_000), reliability: "none" as const, health: "DOWN" as const };
  const reg = registrySentinelSnapshots([manual({ observedAt: iso(-1000) }), entry({ observedAt: iso(-1000) })], NOW);
  assert.deepEqual(mergeRegistrySnapshots([api], reg), [api], "una lectura real de la base se conserva intacta");
  assert.deepEqual(mergeRegistrySnapshots([failed], reg), [failed], "una lectura fallida más reciente sigue mandando (no la tapa el registro)");
  const failedView = buildSentinelOverview(sentinelInput(mergeRegistrySnapshots([failed], reg))).accounts[0]!;
  assert.notEqual(failedView.balanceStatus, "REAL");
  // Sin ninguna lectura en la base, el registro aporta solo un estimado.
  const onlyRegistry = mergeRegistrySnapshots([], reg);
  assert.equal(onlyRegistry.length, 1);
  assert.equal(onlyRegistry[0]!.reliability, "manual_entry");
  assert.equal(onlyRegistry[0]!.available, null);
});

test("readiness: estimado o vencido siguen BLOCKED con motivo; el registro nunca cambia ready", () => {
  const obs = (account: Record<string, unknown>, balanceRegistry: unknown) => ({
    observedAt: new Date().toISOString(), balanceRegistry,
    sentinel: { accounts: [{ providers: ["elevenlabs"], operationalLevel: "GRAY", balanceStatus: "ESTIMATED", free: null, auditStatus: "BALANCE_UNVERIFIED_OR_STALE", ...account }], resources: [] },
    coverage: { workers: "all verified" },
  });
  const est = qualityReadiness(obs({}, registrySummary([manual()], NOW)) as never).products["audio-podcast"];
  assert.equal(est.ready, false);
  for (const code of ["BALANCE_ESTIMATED", "REGISTRY_MANUAL_OBSERVATION_ONLY", "ADMISSION_UNVERIFIED_OR_REFUSED", "FREE_CAPACITY_UNKNOWN"]) assert.ok(est.blockers.includes(code), code);
  const exp = qualityReadiness(obs({ balanceStatus: "STALE" }, registrySummary([entry({ observedAt: iso(-2 * HOUR), expiresAt: iso(-HOUR) })], NOW)) as never).products["audio-podcast"];
  assert.equal(exp.ready, false);
  assert.ok(exp.blockers.includes("REGISTRY_EXPIRED") && exp.blockers.includes("BALANCE_STALE"));
  assert.ok(qualityReadiness(obs({}, undefined) as never).products["audio-podcast"].blockers.includes("REGISTRY_UNAVAILABLE"));
  // Un registro CONFIRMED no fuerza ready si el Sentinel no lo acredita.
  const conf = obs({}, registrySummary([entry()], NOW));
  assert.equal(qualityReadiness(conf as never).products["audio-podcast"].ready, false);
  assert.equal(qualityReadiness(conf as never).products["audio-podcast"].ready, providerReadiness("audio-podcast", conf));
  // Sin nombres de proveedor ni importes. observedAt (hora de la lectura) se excluye: «…:40:…» no es un importe.
  const { observedAt, ...projection } = qualityReadiness(conf as never);
  assert.match(String(observedAt), /^\d{4}-\d{2}-\d{2}T/);
  assert.doesNotMatch(JSON.stringify(projection), /elevenlabs|openai|\b40\b|16\.38|28\.23/);
});
