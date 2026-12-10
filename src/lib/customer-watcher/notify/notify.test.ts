/**
 * Pruebas del canal WhatsApp del vigilante. TODO con mocks locales: sin Meta real, sin Supabase real, sin envíos.
 * USD 0. Cubre: éxito, 429, 5xx, timeout, 400, corrida duplicada, webhook con firma buena/mala, topes, interruptor
 * apagado, respaldo por correo, privacidad de parámetros y la regresión del parser del #426.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync as wf } from "node:fs";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { pathToFileURL } from "node:url";
import { spawnSync } from "node:child_process";
import { ConfigError, parseWhatsAppConfig, quietModeFromEnv, DEFAULT_UTILITY_PRICE_USD, INCIDENT_KINDS } from "./config";
import { incidentKey, messagePayload, renderTemplate, templateParams, TEMPLATES, type Incident } from "./templates";
import { backoffMs, messagesUrl, sendTemplateMessage } from "./whatsapp";
import { idempotencyKeyFor, INGEST_ZERO, MemoryStore, periodStarts, SupabaseRpcStore, type WebhookUpdate } from "./store";
import { fallbackComment, fallbackMarker, notifyIncidents, parseFallbackFile } from "./notifier";
import { handleWebhookPost, parseStatuses, verifySignature, verifySubscription } from "./webhook";
import { collectExtraIncidents, customerIncidents, parseSupplyAlerts, providerSpendAnomalies, PROVIDER_SPEND_SOURCE, scanSupplyAlerts } from "./sources";
import { alert, fullFallback, githubClient, parseIncidentsFile, parsePostedFile, postFallbacks, postFallbacksDetailed, type IncidentsFile } from "../cli";
import { dedupeKey, issueBody, parseRow, parseRows, parseScanFile, type Failure } from "../watch";

const ENV_OK = { WHATSAPP_ALERTS_ENABLED: "true", WHATSAPP_ACCESS_TOKEN: "tok-FAKE", WHATSAPP_PHONE_NUMBER_ID: "1234567890", WHATSAPP_RECIPIENT: "+5219980000000" };
const cfgOk = (extra: Record<string, string> = {}) => ({ ...parseWhatsAppConfig({ ...ENV_OK, ...extra }), requestTimeoutMs: 50 });
const JOB = "26919d06-39f4-4383-ad44-c262ccd8e41b";
const F = parseRow({ job_table: "documentary_script_jobs", job_id: JOB, stage: "Continuando el guion: plan narrativo", failure_kind: "technical", error_code: "2914b6eb", attempt: 1, created_at: "2026-12-08T23:55:00Z", failed_at: "2026-12-09T00:28:04.236Z" }) as Failure;
const INC: Incident = { key: incidentKey("customer_failure", dedupeKey(F)), kind: "customer_failure", ref: { type: "issue", number: 427 }, category: "Guion de documental (Long Form)", detail: "Trabajo 26919d06" };
const inc = (n: number, kind: Incident["kind"] = "customer_failure"): Incident => ({ ...INC, kind, key: incidentKey(kind, `t${n}`), ref: { type: "issue", number: 500 + n } });
const NOW = Date.parse("2026-12-09T15:00:00Z");
const noSleep = async () => {};
const ZERO = INGEST_ZERO;

type Call = { url: string; init: RequestInit };
function metaMock(responses: (Response | "timeout" | "refused")[]) {
  const calls: Call[] = [];
  const fetcher = (async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    const r = responses.length > 1 ? responses.shift()! : responses[0];
    if (r === "timeout") return new Promise<Response>((_, rej) => init.signal!.addEventListener("abort", () => rej(Object.assign(new Error("aborted"), { name: "AbortError" }))));
    if (r === "refused") throw Object.assign(new TypeError("fetch failed"), { cause: { code: "ECONNREFUSED" } });
    return r.clone();
  }) as unknown as typeof fetch;
  return { fetcher, calls };
}
const ok200 = (id = "wamid.HBgLMTIzNDU2Nzg5MBUCABEYEjA=") => new Response(JSON.stringify({ messaging_product: "whatsapp", messages: [{ id }] }), { status: 200 });
const err = (status: number, code?: number, headers: Record<string, string> = {}) => new Response(JSON.stringify({ error: { code, message: "detalle privado que no debe salir" } }), { status, headers });

// ---------------------------------------------------------------- configuración / interruptor
test("interruptor: apagado por defecto; sin secretos no es usable y solo informa NOMBRES", () => {
  const off = parseWhatsAppConfig({});
  assert.equal(off.enabled, false); assert.equal(off.usable, false);
  assert.equal(parseWhatsAppConfig({ WHATSAPP_ALERTS_ENABLED: "TRUE" }).enabled, false, "solo el literal true enciende");
  const partial = parseWhatsAppConfig({ WHATSAPP_ALERTS_ENABLED: "true", WHATSAPP_ACCESS_TOKEN: "secreto-xyz" });
  assert.equal(partial.usable, false);
  assert.deepEqual(partial.missing, ["WHATSAPP_PHONE_NUMBER_ID", "WHATSAPP_RECIPIENT"]);
  assert.ok(!JSON.stringify(partial.missing).includes("secreto-xyz"));
  const c = cfgOk();
  assert.equal(c.usable, true); assert.equal(c.recipient, "5219980000000");
  assert.equal(c.dayCap, 10); assert.equal(c.monthCap, 100); assert.equal(c.monthBudgetUsd, 1); assert.equal(c.pricePerMessageUsd, DEFAULT_UTILITY_PRICE_USD);
  assert.throws(() => parseWhatsAppConfig({ ...ENV_OK, WHATSAPP_MAX_PER_DAY: "-1" }), ConfigError);
  assert.throws(() => parseWhatsAppConfig({ ...ENV_OK, WHATSAPP_MONTHLY_BUDGET_USD: "999" }), ConfigError, "presupuesto con techo duro");
  assert.throws(() => parseWhatsAppConfig({ ...ENV_OK, WHATSAPP_ALERT_KINDS: "marketing" }), ConfigError);
  assert.deepEqual([...parseWhatsAppConfig({ ...ENV_OK, WHATSAPP_ALERT_KINDS: "customer_failure" }).kinds], ["customer_failure"]);
  assert.equal(quietModeFromEnv({}), false);
  assert.equal(quietModeFromEnv({ WHATSAPP_ALERTS_ENABLED: "true" }), true);
  assert.equal(quietModeFromEnv({ WHATSAPP_ALERTS_ENABLED: "true", WATCHER_GITHUB_QUIET: "false" }), false);
});

// ---------------------------------------------------------------- plantillas / privacidad
test("plantillas: 5 tipos UTILITY es_MX, 4 variables, sin variable al inicio/fin ni contiguas", () => {
  assert.deepEqual(Object.keys(TEMPLATES).sort(), [...INCIDENT_KINDS].sort());
  for (const t of Object.values(TEMPLATES)) {
    assert.equal(t.category, "UTILITY"); assert.match(t.name, /^atomivid_[a-z_]+$/);
    assert.deepEqual(t.text.match(/\{\{\d\}\}/g), ["{{1}}", "{{2}}", "{{3}}", "{{4}}"]);
    assert.ok(!/^\s*\{\{/.test(t.text) && !/\}\}\s*$/.test(t.text), `${t.name}: Meta rechaza variables al inicio/fin`);
    assert.ok(!/\}\}\s*\{\{/.test(t.text), `${t.name}: variables contiguas`);
  }
});

test("privacidad: solo id de incidente, categoría, id corto y enlace a GitHub; rechaza correos, @, URLs ajenas", () => {
  const p = templateParams(INC);
  assert.deepEqual(p, [`INC-${INC.key.slice(0, 8)}`, "Guion de documental (Long Form)", "Trabajo 26919d06", "https://github.com/hanzmo16-png/Atomivid/issues/427"]);
  assert.ok(!p.join(" ").includes(JOB), "nunca el id completo del trabajo");
  for (const bad of ["+52 998 000 0000 x", "5219980000000", "cliente@correo.com", "@hanzmo16-png", "https://evil.example/x", "línea\nnueva", "a    b", "x".repeat(61), "<b>"]) {
    assert.throws(() => templateParams({ ...INC, detail: bad }), /WA_PARAM_INVALID/, bad);
  }
  assert.throws(() => templateParams({ ...INC, key: "zz" }), /WA_PARAM_INVALID:key/);
  const body = messagePayload(INC, "5219980000000", "atv-" + "1".repeat(24));
  assert.equal(body.type, "template"); assert.equal(body.template.name, "atomivid_falla_cliente"); assert.equal(body.template.language.code, "es_MX");
  assert.equal(body.biz_opaque_callback_data, "atv-" + "1".repeat(24));
  assert.match(renderTemplate(INC), /Incidente: INC-[a-f0-9]{8}\nCategoría: Guion de documental \(Long Form\)\nTrabajo: Trabajo 26919d06/);
});

// ---------------------------------------------------------------- cliente Cloud API
test("Cloud API: éxito → aceptado en 1 intento, URL oficial, token solo en el header", async () => {
  const m = metaMock([ok200()]);
  const r = await sendTemplateMessage(cfgOk(), messagePayload(INC, "5219980000000", "atv-" + "1".repeat(24)), { fetcher: m.fetcher, sleep: noSleep });
  assert.deepEqual(r, { outcome: "accepted", messageId: "wamid.HBgLMTIzNDU2Nzg5MBUCABEYEjA=", attempts: 1 });
  assert.equal(m.calls[0].url, "https://graph.facebook.com/v23.0/1234567890/messages");
  assert.equal((m.calls[0].init.headers as Record<string, string>).authorization, "Bearer tok-FAKE");
  assert.ok(!String(m.calls[0].init.body).includes("tok-FAKE"));
  assert.equal(messagesUrl({ graphVersion: "v23.0", phoneNumberId: "1" }), "https://graph.facebook.com/v23.0/1/messages");
});

test("Cloud API: 429 se reintenta respetando Retry-After y luego acepta", async () => {
  const m = metaMock([err(429, 130429, { "retry-after": "2" }), ok200()]);
  const waits: number[] = [];
  const r = await sendTemplateMessage(cfgOk(), {}, { fetcher: m.fetcher, sleep: async ms => { waits.push(ms); } });
  assert.equal(r.outcome, "accepted"); assert.equal(r.attempts, 2); assert.deepEqual(waits, [2000]);
});

test("Cloud API: 5xx = INCIERTO sin reintento (el cuerpo ya salió; Codex #429 F7); 429 agotado → failed; sin cuerpo de error", async () => {
  const m = metaMock([err(503)]);
  const waits: number[] = [];
  const r = await sendTemplateMessage(cfgOk(), {}, { fetcher: m.fetcher, sleep: async ms => { waits.push(ms); }, random: () => 0 });
  assert.equal(m.calls.length, 1); assert.equal(waits.length, 0);
  assert.deepEqual(r, { outcome: "uncertain", code: "HTTP_503", attempts: 1 });
  const m429 = metaMock([err(429)]);
  const r429 = await sendTemplateMessage(cfgOk(), {}, { fetcher: m429.fetcher, sleep: async ms => { waits.push(ms); }, random: () => 0 });
  assert.equal(m429.calls.length, 3); assert.deepEqual(waits, [1000, 2000]);
  assert.deepEqual(r429, { outcome: "failed", code: "RETRIES_EXHAUSTED:HTTP_429", attempts: 3 });
  assert.ok(!JSON.stringify(r).includes("privado"));
  assert.equal(backoffMs(10, null, () => 0), 8000, "espera acotada");
});

test("Cloud API: 400 (plantilla/número) es permanente: UNA sola llamada; código de Meta temporal sí reintenta", async () => {
  const m = metaMock([err(400, 132001)]);
  const r = await sendTemplateMessage(cfgOk(), {}, { fetcher: m.fetcher, sleep: noSleep });
  assert.equal(m.calls.length, 1); assert.deepEqual(r, { outcome: "failed", code: "HTTP_400_META_132001", attempts: 1 });
  const m401 = metaMock([err(401, 190)]);
  assert.equal((await sendTemplateMessage(cfgOk(), {}, { fetcher: m401.fetcher, sleep: noSleep })).outcome, "failed"); assert.equal(m401.calls.length, 1);
  const mt = metaMock([err(400, 130429), ok200()]);
  assert.equal((await sendTemplateMessage(cfgOk(), {}, { fetcher: mt.fetcher, sleep: noSleep })).outcome, "accepted"); assert.equal(mt.calls.length, 2);
});

test("Cloud API: timeout = INCIERTO, NO se reintenta (Meta pudo aceptarlo → nunca duplicar)", async () => {
  const m = metaMock(["timeout"]);
  const r = await sendTemplateMessage(cfgOk(), {}, { fetcher: m.fetcher, sleep: noSleep });
  assert.deepEqual(r, { outcome: "uncertain", code: "TIMEOUT", attempts: 1 }); assert.equal(m.calls.length, 1);
  const noId = metaMock([new Response("{}", { status: 200 })]);
  assert.equal((await sendTemplateMessage(cfgOk(), {}, { fetcher: noId.fetcher, sleep: noSleep })).outcome, "uncertain", "200 sin id = incierto");
  const refused = metaMock(["refused", ok200()]);
  assert.equal((await sendTemplateMessage(cfgOk(), {}, { fetcher: refused.fetcher, sleep: noSleep })).outcome, "accepted", "conexión rechazada = no salió → se reintenta");
});

test("Cloud API: interruptor apagado o config incompleta → no hay ninguna llamada de red", async () => {
  const m = metaMock([ok200()]);
  assert.equal((await sendTemplateMessage(parseWhatsAppConfig({}), {}, { fetcher: m.fetcher })).outcome, "failed");
  assert.equal((await sendTemplateMessage(parseWhatsAppConfig({ WHATSAPP_ALERTS_ENABLED: "true" }), {}, { fetcher: m.fetcher })).outcome, "failed");
  assert.equal(m.calls.length, 0);
});

// ---------------------------------------------------------------- orquestación + dedupe + topes + respaldo
test("notify: éxito → 1 WhatsApp; corrida duplicada → 0 llamadas nuevas, sin correo", async () => {
  const store = new MemoryStore(() => NOW); const m = metaMock([ok200()]);
  const r1 = await notifyIncidents({ cfg: cfgOk(), store, incidents: [INC], nowMs: NOW, deps: { fetcher: m.fetcher, sleep: noSleep } });
  assert.equal(r1.sent, 1); assert.equal(r1.fallbacks.length, 0);
  const body = JSON.parse(String(m.calls[0].init.body));
  assert.equal(body.biz_opaque_callback_data, idempotencyKeyFor(INC.key, "whatsapp", "customer_failure"), "idempotency key viaja a Meta");
  const r2 = await notifyIncidents({ cfg: cfgOk(), store, incidents: [INC, INC], nowMs: NOW + 60_000, deps: { fetcher: m.fetcher, sleep: noSleep } });
  assert.equal(r2.sent, 0); assert.equal(r2.duplicates, 2); assert.equal(m.calls.length, 1, "ningún mensaje duplicado");
  assert.equal(store.rows.filter(x => x.channel === "whatsapp").length, 1);
});

test("notify: tope diario → el excedente va a correo (y no se reintenta por WhatsApp mañana)", async () => {
  const store = new MemoryStore(() => NOW); const m = metaMock([ok200("wamid.AAAAAAAAAA1"), ok200("wamid.AAAAAAAAAA2")]);
  const cfg = cfgOk({ WHATSAPP_MAX_PER_DAY: "2" });
  const r = await notifyIncidents({ cfg, store, incidents: [inc(1), inc(2), inc(3)], nowMs: NOW, deps: { fetcher: m.fetcher, sleep: noSleep } });
  assert.equal(r.sent, 2); assert.equal(m.calls.length, 2);
  assert.deepEqual(r.fallbacks.map(f => [f.ref.number, f.reason]), [[503, "day_cap"]]);
  store.now = () => NOW + 86_400_000;
  const r2 = await notifyIncidents({ cfg, store, incidents: [inc(3)], nowMs: NOW + 86_400_000, deps: { fetcher: m.fetcher, sleep: noSleep } });
  assert.equal(r2.sent, 0); assert.equal(r2.duplicates, 1); assert.equal(m.calls.length, 2);
});

test("notify: tope mensual, presupuesto USD y tope por revisión se aplican (verificado, no supuesto)", async () => {
  const run = async (env: Record<string, string>, n: number) => {
    const store = new MemoryStore(() => NOW);
    let k = 0;
    const ids = Array.from({ length: n }, (_, j) => j);
    const fetcher = (async () => { k++; return new Response(JSON.stringify({ messages: [{ id: `wamid.ID${String(k).padStart(8, "0")}` }] }), { status: 200 }); }) as unknown as typeof fetch;
    const r = await notifyIncidents({ cfg: cfgOk(env), store, incidents: ids.map(j => inc(j)), nowMs: NOW, deps: { fetcher, sleep: noSleep } });
    return { r, calls: k };
  };
  const month = await run({ WHATSAPP_MAX_PER_MONTH: "1" }, 3);
  assert.equal(month.calls, 1); assert.deepEqual(month.r.fallbacks.map(f => f.reason), ["month_cap", "month_cap"]);
  const budget = await run({ WHATSAPP_MONTHLY_BUDGET_USD: "0.02", WHATSAPP_PRICE_PER_MESSAGE_USD: "0.0085" }, 4);
  assert.equal(budget.calls, 2, "0.0085 × 2 = 0.017 ≤ 0.02; el tercero excedería"); assert.deepEqual(budget.r.fallbacks.map(f => f.reason), ["budget", "budget"]);
  const tiny = await run({ WHATSAPP_MONTHLY_BUDGET_USD: "0", WHATSAPP_PRICE_PER_MESSAGE_USD: "0.0085" }, 1);
  assert.equal(tiny.calls, 0, "presupuesto 0 = ningún envío");
  const perRun = await run({ WHATSAPP_MAX_PER_RUN: "1" }, 3);
  assert.equal(perRun.calls, 1); assert.deepEqual(perRun.r.fallbacks.map(f => f.reason), ["run_cap", "run_cap"]);
});

test("notify: falla (400/429 agotado) → correo de inmediato; incierto (5xx/timeout) → correo tras la ventana; UNA vez; nunca reenvía WhatsApp", async () => {
  for (const [resp, reason, immediate, calls] of [[err(400, 132001), "send_failed", true, 1], [err(429), "send_failed", true, 3], [err(500), "send_uncertain", false, 1], ["timeout", "send_uncertain", false, 1]] as const) {
    const store = new MemoryStore(() => NOW); const m = metaMock([resp]);
    const r = await notifyIncidents({ cfg: cfgOk(), store, incidents: [INC], nowMs: NOW, deps: { fetcher: m.fetcher, sleep: noSleep } });
    assert.deepEqual(r.fallbacks.map(f => f.reason), immediate ? [reason] : [], `${reason}: inmediato=${immediate}`);
    store.now = () => NOW + 3_600_000;
    const again = await notifyIncidents({ cfg: cfgOk(), store, incidents: [INC], nowMs: NOW + 3_600_000, deps: { fetcher: m.fetcher, sleep: noSleep } });
    assert.deepEqual(again.fallbacks.map(f => f.reason), immediate ? [] : [reason], "el respaldo sale una sola vez"); assert.equal(again.sent, 0);
    const third = await notifyIncidents({ cfg: cfgOk(), store, incidents: [INC], nowMs: NOW + 7_200_000, deps: { fetcher: m.fetcher, sleep: noSleep } });
    assert.equal(third.fallbacks.length, 0, "no se repite");
    assert.equal(m.calls.length, calls, "WhatsApp nunca se reenvía");
  }
});

test("notify: interruptor encendido sin config / tipo desactivado → correo; config apagada nunca llega aquí (CLI)", async () => {
  const store = new MemoryStore(() => NOW); const m = metaMock([ok200()]);
  const r = await notifyIncidents({ cfg: parseWhatsAppConfig({ WHATSAPP_ALERTS_ENABLED: "true" }), store, incidents: [INC], nowMs: NOW, deps: { fetcher: m.fetcher } });
  assert.deepEqual(r.fallbacks.map(f => f.reason), ["wa_not_configured"]); assert.equal(m.calls.length, 0);
  const r2 = await notifyIncidents({ cfg: cfgOk({ WHATSAPP_ALERT_KINDS: "critical_balance" }), store: new MemoryStore(() => NOW), incidents: [INC], nowMs: NOW, deps: { fetcher: m.fetcher } });
  assert.deepEqual(r2.fallbacks.map(f => f.reason), ["kind_disabled"]); assert.equal(m.calls.length, 0);
});

test("confirmación: sin delivered/read en el plazo → correo; con webhook delivered → sin correo", async () => {
  const store = new MemoryStore(() => NOW); const m = metaMock([ok200("wamid.CONFIRM0001"), ok200("wamid.CONFIRM0002")]);
  await notifyIncidents({ cfg: cfgOk(), store, incidents: [inc(1), inc(2)], nowMs: NOW, deps: { fetcher: m.fetcher, sleep: noSleep } });
  assert.equal(await store.webhookStatus({ messageId: "wamid.CONFIRM0001", idempotencyKey: null, status: "delivered", at: new Date(NOW).toISOString(), errorCode: null }), true);
  const early = await notifyIncidents({ cfg: cfgOk(), store, incidents: [], nowMs: NOW + 10 * 60_000 });
  assert.equal(early.fallbacks.length, 0, "antes del plazo (20 min) no hay respaldo");
  const late = await notifyIncidents({ cfg: cfgOk(), store, incidents: [], nowMs: NOW + 21 * 60_000 });
  assert.deepEqual(late.fallbacks.map(f => [f.ref.number, f.reason]), [[502, "not_confirmed"]]);
  const later = await notifyIncidents({ cfg: cfgOk(), store, incidents: [], nowMs: NOW + 60 * 60_000 });
  assert.equal(later.fallbacks.length, 0, "un solo correo por incidente");
});

test("modo con correo de GitHub ya enviado: el respaldo se registra pero no se vuelve a mencionar", async () => {
  const store = new MemoryStore(() => NOW); const m = metaMock([err(400, 132001)]);
  const r = await notifyIncidents({ cfg: cfgOk(), store, incidents: [INC], nowMs: NOW, deps: { fetcher: m.fetcher }, githubAlreadyEmailed: true });
  assert.equal(r.fallbacks.length, 0); assert.equal(store.rows.filter(x => x.channel === "email").length, 1);
});

test("periodos en Cancún (UTC−5): el día empieza a las 05:00 UTC", () => {
  const p = periodStarts(Date.parse("2026-12-09T04:59:00Z"), "America/Cancun");
  assert.equal(new Date(p.day).toISOString(), "2026-12-08T05:00:00.000Z");
  assert.equal(new Date(p.month).toISOString(), "2026-12-01T05:00:00.000Z");
});

// ---------------------------------------------------------------- webhook
const SECRET = "app-secret-FAKE";
const sign = (body: string, s = SECRET) => "sha256=" + createHmac("sha256", s).update(body).digest("hex");
const statusPayload = (statuses: unknown[], phone = "1234567890") => JSON.stringify({ object: "whatsapp_business_account", entry: [{ id: "WABA", changes: [{ field: "messages", value: { messaging_product: "whatsapp", metadata: { phone_number_id: phone }, statuses, messages: [{ from: "5219980000000", text: { body: "privado" } }] } }] }] });

test("webhook GET: hub.challenge solo con verify token correcto; sin token configurado = 404", () => {
  const q = (o: Record<string, string>) => new URLSearchParams(o);
  assert.deepEqual(verifySubscription(q({ "hub.mode": "subscribe", "hub.verify_token": "vt", "hub.challenge": "12345" }), { WHATSAPP_VERIFY_TOKEN: "vt" }), { status: 200, body: "12345", contentType: "text/plain" });
  assert.equal(verifySubscription(q({ "hub.mode": "subscribe", "hub.verify_token": "mal", "hub.challenge": "1" }), { WHATSAPP_VERIFY_TOKEN: "vt" }).status, 403);
  assert.equal(verifySubscription(q({ "hub.mode": "unsubscribe", "hub.verify_token": "vt", "hub.challenge": "1" }), { WHATSAPP_VERIFY_TOKEN: "vt" }).status, 403);
  assert.equal(verifySubscription(q({ "hub.mode": "subscribe", "hub.verify_token": "vt", "hub.challenge": "<script>" }), { WHATSAPP_VERIFY_TOKEN: "vt" }).status, 403);
  assert.equal(verifySubscription(q({ "hub.mode": "subscribe", "hub.verify_token": "", "hub.challenge": "1" }), {}).status, 404);
});

test("webhook POST: firma mala/ausente → 401 sin aplicar nada; firma buena → estados aplicados", async () => {
  const store = new MemoryStore(() => NOW); const m = metaMock([ok200("wamid.WEBHOOK0001")]);
  await notifyIncidents({ cfg: cfgOk(), store, incidents: [INC], nowMs: NOW, deps: { fetcher: m.fetcher } });
  const body = statusPayload([{ id: "wamid.WEBHOOK0001", status: "delivered", timestamp: String(NOW / 1000), recipient_id: "5219980000000" }]);
  const env = { WHATSAPP_APP_SECRET: SECRET, WHATSAPP_PHONE_NUMBER_ID: "1234567890" };
  const apply = (u: WebhookUpdate[], sha: string) => store.ingest(u, sha);
  assert.equal((await handleWebhookPost(body, sign(body, "otro"), env, apply)).status, 401);
  assert.equal((await handleWebhookPost(body, null, env, apply)).status, 401);
  assert.equal((await handleWebhookPost(body + " ", sign(body), env, apply)).status, 401, "cuerpo alterado");
  assert.equal(store.rows[0].status, "accepted");
  const ok = await handleWebhookPost(body, sign(body), env, apply);
  assert.equal(ok.status, 200); assert.deepEqual(JSON.parse(ok.body), { ...ZERO, received: 1, stored: 1, applied: 1 });
  assert.equal(store.rows[0].status, "delivered");
  const replay = await handleWebhookPost(body, sign(body), env, apply);
  assert.deepEqual(JSON.parse(replay.body), { ...ZERO, received: 1, duplicates: 1 }, "reentrega idempotente");
  assert.equal(store.inbox.length, 1, "una sola fila en la bandeja");
  assert.equal((await handleWebhookPost(body, sign(body), {}, apply)).status, 404, "sin secreto: inerte");
  assert.equal((await handleWebhookPost("{nojson", sign("{nojson"), env, apply)).status, 400);
  assert.equal(verifySignature(body, sign(body).toUpperCase().replace("SHA256=", "sha256="), SECRET), true);
});

test("webhook: ignora otro número, mensajes entrantes y estados desconocidos; failed con código", () => {
  assert.equal(parseStatuses(JSON.parse(statusPayload([{ id: "wamid.X00000001", status: "read", timestamp: "1" }], "999")), "1234567890").length, 0);
  const u = parseStatuses(JSON.parse(statusPayload([{ id: "wamid.X00000001", status: "failed", timestamp: "1765292400", errors: [{ code: 131026 }], biz_opaque_callback_data: "atv-" + "a".repeat(24) }, { id: "wamid.X00000002", status: "deleted" }])), "1234567890");
  assert.deepEqual(u, [{ messageId: "wamid.X00000001", status: "failed", idempotencyKey: "atv-" + "a".repeat(24), at: "2025-12-09T15:00:00.000Z", errorCode: "META_131026" }]);
  assert.ok(!JSON.stringify(u).includes("5219980000000"), "sin número del destinatario");
  assert.deepEqual(parseStatuses({ object: "page" }, "1234567890"), []);
});

// ---------------------------------------------------------------- almacén Supabase (RPC) con fetch simulado
test("SupabaseRpcStore: solo *.supabase.co por HTTPS, RPC notification_*, errores solo con código", async () => {
  const calls: Call[] = [];
  const fetcher = (async (url: string, init: RequestInit) => { calls.push({ url, init }); return new Response(JSON.stringify({ claimed: true, reason: null, id: 7, idempotency_key: "atv-" + "b".repeat(24) }), { status: 200 }); }) as unknown as typeof fetch;
  const s = new SupabaseRpcStore("https://msyxczcdjhbednmfzxqq.supabase.co", "srk", fetcher);
  const c = await s.claim({ incidentKey: INC.key, channel: "whatsapp", kind: "customer_failure", ref: INC.ref, template: "atomivid_falla_cliente", costUsd: 0.0085, caps: { day: 10, month: 100, budgetUsd: 1 }, timezone: "America/Cancun" });
  assert.deepEqual(c, { claimed: true, id: 7, idempotencyKey: "atv-" + "b".repeat(24) });
  assert.equal(calls[0].url, "https://msyxczcdjhbednmfzxqq.supabase.co/rest/v1/rpc/notification_claim");
  assert.equal(JSON.parse(String(calls[0].init.body)).p_day_cap, 10);
  await assert.rejects(new SupabaseRpcStore("https://evil.example.com", "srk", fetcher).unconfirmed("2026-01-01T00:00:00Z", 1), /WATCH_SUPABASE_URL_INVALID/);
  await assert.rejects(new SupabaseRpcStore("http://msyxczcdjhbednmfzxqq.supabase.co", "srk", fetcher).unconfirmed("2026-01-01T00:00:00Z", 1), /WATCH_SUPABASE_URL_INVALID/);
  assert.equal(calls.length, 1, "la llave nunca viajó a otro host");
  const bad = new SupabaseRpcStore("https://msyxczcdjhbednmfzxqq.supabase.co", "srk", (async () => new Response("detalle privado", { status: 500 })) as unknown as typeof fetch);
  await assert.rejects(bad.unconfirmed("2026-01-01T00:00:00Z", 5), (e: Error) => e.message === "WA_STORE_HTTP_500:notification_unconfirmed");
  const weird = new SupabaseRpcStore("https://msyxczcdjhbednmfzxqq.supabase.co", "srk", (async () => new Response(JSON.stringify({ claimed: true }), { status: 200 })) as unknown as typeof fetch);
  await assert.rejects(weird.claim({ incidentKey: INC.key, channel: "whatsapp", kind: "customer_failure", ref: INC.ref, template: null, costUsd: 0, caps: { day: 1, month: 1, budgetUsd: 1 }, timezone: "America/Cancun" }), /WA_STORE_CLAIM_INVALID/, "respuesta rara = falla cerrado");
});

// ---------------------------------------------------------------- fuentes de alertas (GitHub/Supabase simulados)
function fakeGh(state: { pulls?: unknown[]; closed?: Record<string, unknown[]>; ledger?: unknown; } = {}) {
  const issues: { number: number; title: string; body: string; labels: string[]; assignees: string[] }[] = [];
  const comments: { n: number; body: string }[] = []; const labels = new Set<string>();
  const fetcher = (async (url: string, init: RequestInit = {}) => {
    const path = url.replace("https://api.github.com/repos/hanzmo16-png/Atomivid", ""); const method = init.method ?? "GET";
    const body = init.body ? JSON.parse(String(init.body)) : null;
    if (method === "GET" && path.startsWith("/issues?") && path.includes("state=closed")) { const l = /labels=([a-z-]+)/.exec(path)![1]; return new Response(JSON.stringify(state.closed?.[l] ?? []), { status: 200 }); }
    if (method === "GET" && path.startsWith("/issues?")) { const l = /labels=([a-z-]+)/.exec(path)![1]; return new Response(JSON.stringify(issues.filter(i => i.labels.includes(l)).map(i => ({ body: i.body }))), { status: 200 }); }
    if (method === "GET" && path.startsWith("/labels/")) return new Response("{}", { status: labels.has(decodeURIComponent(path.slice(8))) ? 200 : 404 });
    if (method === "POST" && path === "/labels") { labels.add(body.name); return new Response("{}", { status: 201 }); }
    if (method === "POST" && path === "/issues") { const n = 900 + issues.length; issues.push({ number: n, ...body }); return new Response(JSON.stringify({ number: n }), { status: 201 }); }
    if (method === "GET" && /^\/issues\/\d+\/comments\?/.test(path)) { const n = Number(path.split("/")[2]); const page = Number(/[?&]page=(\d+)/.exec(path)![1]); return new Response(JSON.stringify(comments.filter(c => c.n === n).slice((page - 1) * 100, page * 100).map(c => ({ body: c.body }))), { status: 200 }); }
    if (method === "POST" && /^\/issues\/\d+\/comments$/.test(path)) { comments.push({ n: Number(path.split("/")[2]), body: body.body }); return new Response("{}", { status: 201 }); }
    if (method === "GET" && path.startsWith("/pulls?")) return new Response(JSON.stringify(state.pulls ?? []), { status: 200 });
    if (method === "GET" && path.startsWith("/contents/corrector/cost.json")) return state.ledger ? new Response(JSON.stringify({ content: Buffer.from(JSON.stringify(state.ledger)).toString("base64") }), { status: 200 }) : new Response("{}", { status: 404 });
    throw new Error(`ruta inesperada ${method} ${path}`);
  }) as unknown as typeof fetch;
  return { gh: githubClient("hanzmo16-png/Atomivid", "t", fetcher), issues, comments };
}
const RUN = "https://github.com/hanzmo16-png/Atomivid/actions/runs/9";

test("fuentes: saldo crítico (pi_supply_alerts RED) y gasto anormal (libro del corrector) abren UN issue silencioso y no se repiten", async () => {
  const g = fakeGh({ ledger: { version: "corrector-cost/1", spendEnabled: false, reservations: [], violations: ["OVERSPEND:r-123"] } });
  const supply = parseSupplyAlerts([{ id: "elevenlabs:RED:1955", provider: "elevenlabs", level: "RED", created_at: "2026-12-09T14:00:00Z" }, { id: "x", provider: "x", level: "YELLOW", created_at: "2026-12-09T14:00:00Z" }, { id: "bad id!", provider: "fal", level: "RED", created_at: "2026-12-09T14:00:00Z" }]);
  assert.equal(supply.length, 1);
  const a = await collectExtraIncidents({ gh: g.gh, nowMs: NOW, runUrl: RUN, supply, quiet: true });
  assert.deepEqual(a.map(i => [i.kind, i.category, i.detail]), [["critical_balance", "elevenlabs", "Crítico (rojo)"], ["abnormal_spend", "Corrector 2.0", "Sobrecosto, gasto apagado"]]);
  assert.equal(g.issues.length, 2);
  for (const i of g.issues) { assert.deepEqual(i.assignees, []); assert.ok(!i.body.includes("@hanzmo16-png"), "silencioso: sin mención"); assert.deepEqual(i.labels, ["alerta-vigilante"]); }
  a.forEach(i => templateParams(i));
  const b = await collectExtraIncidents({ gh: g.gh, nowMs: NOW + 600_000, runUrl: RUN, supply, quiet: true });
  assert.equal(b.length, 0); assert.equal(g.issues.length, 2, "dedupe por marcador oculto");
  const loud = fakeGh();
  await collectExtraIncidents({ gh: loud.gh, nowMs: NOW, runUrl: RUN, supply, quiet: false });
  assert.deepEqual(loud.issues[0].assignees, ["hanzmo16-png"]); assert.match(loud.issues[0].body, /^@hanzmo16-png/);
});

test("fuentes: PR borrador del corrector = solución propuesta; issue cerrado reciente = resuelto; stub de gasto de proveedores declarado", async () => {
  const g = fakeGh({
    pulls: [{ number: 430, draft: true, head: { ref: "corrector/D-abc" } }, { number: 431, draft: false, head: { ref: "corrector/D-x" } }, { number: 432, draft: true, head: { ref: "grok/x" } }],
    closed: { "falla-cliente": [{ number: 427, closed_at: new Date(NOW - 3_600_000).toISOString() }, { number: 300, closed_at: new Date(NOW - 7 * 3_600_000).toISOString() }, { number: 301, closed_at: new Date(NOW).toISOString(), pull_request: {} }] },
  });
  const out = await collectExtraIncidents({ gh: g.gh, nowMs: NOW, runUrl: RUN, supply: [], quiet: true });
  assert.deepEqual(out.map(i => [i.kind, i.ref.type, i.ref.number]), [["proposed_fix", "pull", 430], ["incident_resolved", "issue", 427]]);
  out.forEach(i => templateParams(i));
  assert.deepEqual(providerSpendAnomalies(), []); assert.equal(PROVIDER_SPEND_SOURCE, "NO_SOURCE");
});

test("scan de saldo: solo lectura de pi_supply_alerts RED, solo columnas técnicas, host validado", async () => {
  const calls: Call[] = [];
  const fetcher = (async (url: string, init: RequestInit) => { calls.push({ url, init }); return new Response("[]", { status: 200 }); }) as unknown as typeof fetch;
  await scanSupplyAlerts({ supabaseUrl: "https://msyxczcdjhbednmfzxqq.supabase.co", key: "k", nowMs: NOW, fetcher });
  assert.match(calls[0].url, /^https:\/\/msyxczcdjhbednmfzxqq\.supabase\.co\/rest\/v1\/pi_supply_alerts\?select=id,provider,level,created_at&level=eq\.RED&/);
  assert.equal(calls[0].init.method, undefined, "GET (lectura)");
  await assert.rejects(scanSupplyAlerts({ supabaseUrl: "https://msyxczcdjhbednmfzxqq.supabase.co", key: "k", nowMs: NOW, fetcher: (async () => new Response("x", { status: 401 })) as unknown as typeof fetch }), /WATCH_SUPPLY_HTTP_401/);
});

// ---------------------------------------------------------------- integración con el vigilante existente
test("alert silencioso (WhatsApp principal): issue sin asignar ni mencionar; incidente con enlace al issue", async () => {
  const g = fakeGh();
  const r = await alert({ gh: g.gh, failures: [F], nowMs: NOW, runUrl: RUN, correctorEnabled: false, quiet: true });
  assert.equal(r.opened.length, 1); assert.deepEqual(g.issues[0].assignees, []); assert.ok(!g.issues[0].body.includes("@hanzmo16-png"));
  assert.ok(g.issues[0].body.includes(`falla-cliente-key:${dedupeKey(F)}`), "el dedupe del #425/#426 sigue igual");
  const incs = customerIncidents(r, dedupeKey);
  assert.deepEqual(incs.map(i => [i.kind, i.ref.number, i.detail]), [["customer_failure", 900, "Trabajo 26919d06"]]);
  assert.match(renderTemplate(incs[0]), /issues\/900/);
  const loud = fakeGh();
  await alert({ gh: loud.gh, failures: [F], nowMs: NOW, runUrl: RUN, correctorEnabled: false });
  assert.deepEqual(loud.issues[0].assignees, ["hanzmo16-png"], "sin WhatsApp: comportamiento previo intacto");
  assert.ok(issueBody(F, "disabled", RUN).startsWith("@hanzmo16-png"));
});

test("regresión #426/#427: el artefacto de scan (camelCase) del job 26919d06 sigue produciendo el aviso", async () => {
  const artifact = JSON.parse(JSON.stringify(parseRows([{ job_table: "documentary_script_jobs", job_id: JOB, stage: "Continuando el guion: plan narrativo", failure_kind: "technical", error_code: "2914b6eb", attempt: 1, created_at: "2026-12-08T23:55:00Z", failed_at: "2026-12-09T00:28:04.236Z" }])));
  const parsed = parseScanFile(artifact);
  assert.equal(parsed.length, 1); assert.equal(parsed[0].jobId, JOB);
  const g = fakeGh();
  const r = await alert({ gh: g.gh, failures: parsed, nowMs: NOW, runUrl: RUN, correctorEnabled: false, quiet: true });
  assert.equal(r.opened.length, 1);
});

test("respaldo por correo: comentario con mención (GitHub manda el correo), sin datos del cliente; archivo validado", async () => {
  const g = fakeGh();
  const entries = parseFallbackFile([{ incidentKey: INC.key, kind: "customer_failure", ref: { type: "issue", number: 427 }, reason: "not_confirmed" }]);
  assert.equal(await postFallbacks(g.gh, entries), 1);
  assert.equal(g.comments[0].n, 427);
  assert.equal(g.comments[0].body, `@hanzmo16-png aviso por correo (respaldo de WhatsApp) · falla de cliente · INC-${INC.key.slice(0, 8)}: WhatsApp no confirmó la entrega a tiempo.\n\n<!-- atv-fallback:${idempotencyKeyFor(INC.key, "email", "customer_failure")} -->`);
  assert.equal(`${fallbackComment(entries[0], "hanzmo16-png")}\n\n${fallbackMarker(entries[0].idempotencyKey)}`, g.comments[0].body);
  assert.throws(() => parseFallbackFile([{ incidentKey: "x", kind: "customer_failure", ref: { type: "issue", number: 1 }, reason: "not_confirmed" }]), /WA_FALLBACK_FILE_INVALID:0/);
  const file: IncidentsFile = { version: "watcher-incidents/1", quiet: true, incidents: [INC, inc(1, "proposed_fix"), inc(2, "critical_balance")] };
  assert.deepEqual(fullFallback(parseIncidentsFile(JSON.parse(JSON.stringify(file)))).map(f => [f.kind, f.reason]), [["customer_failure", "notify_failed"], ["critical_balance", "notify_failed"]]);
  assert.deepEqual(fullFallback({ ...file, quiet: false }), [], "si GitHub ya mandó el correo, no se repite");
});

// ---------------------------------------------------------------- CLI de punta a punta (subproceso, fetch simulado)
const loader = () => process.env.TS_TEST_LOADER ? ["--import", process.env.TS_TEST_LOADER] : ["--import", pathToFileURL(resolve("node_modules/tsx/dist/loader.mjs")).href];
function runCli(cmd: string, dir: string, env: Record<string, string>, preloadSrc: string) {
  const preload = join(dir, "fake.mjs"); wf(preload, preloadSrc);
  return spawnSync(process.execPath, ["--experimental-transform-types", "--import", preload, ...loader(), join(process.cwd(), "src/lib/customer-watcher/cli.ts"), cmd], {
    cwd: dir, encoding: "utf8", env: { PATH: process.env.PATH ?? "", CUSTOMER_WATCHER_ENABLED: "true", GITHUB_STEP_SUMMARY: "", ...env } as unknown as NodeJS.ProcessEnv,
  });
}

test("CLI notify: interruptor apagado → cero llamadas de red y fallback vacío", () => {
  const dir = mkdtempSync(join(tmpdir(), "wa-")); const log = join(dir, "calls.jsonl");
  try {
    const r = runCli("notify", dir, {}, `import { appendFileSync } from "node:fs"; globalThis.fetch = async (u) => { appendFileSync(${JSON.stringify(log)}, String(u) + "\\n"); return new Response("{}", { status: 500 }); };`);
    assert.equal(r.status, 0, r.stderr); assert.match(r.stdout, /WhatsApp apagado/);
    assert.equal(readFileSync(join(dir, "fallback.json"), "utf8").trim(), "[]");
    assert.throws(() => readFileSync(log), "ninguna llamada");
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("CLI notify de punta a punta: Meta y Supabase simulados; 1 aceptado, 1 a correo por tope; secretos fuera del log", () => {
  const dir = mkdtempSync(join(tmpdir(), "wa-")); const log = join(dir, "calls.jsonl");
  try {
    const file: IncidentsFile = { version: "watcher-incidents/1", quiet: true, incidents: [INC, inc(1)] };
    wf(join(dir, "incidents.json"), JSON.stringify(file));
    const preload = `import { appendFileSync } from "node:fs";
let n = 0; let meta = 0;
globalThis.fetch = async (u, init = {}) => {
  const url = String(u); const body = init.body ? JSON.parse(String(init.body)) : null;
  appendFileSync(${JSON.stringify(log)}, JSON.stringify({ url, body }) + "\\n");
  if (url.startsWith("https://graph.facebook.com/")) { meta++; return new Response(JSON.stringify({ messages: [{ id: "wamid.CLI0000" + meta }] }), { status: 200 }); }
  if (url.endsWith("/rpc/notification_claim")) { n++; if (body.p_channel === "whatsapp" && n > 1) return new Response(JSON.stringify({ claimed: false, reason: "day_cap", id: n, idempotency_key: null }), { status: 200 });
    return new Response(JSON.stringify({ claimed: true, reason: null, id: n, idempotency_key: "atv-" + String(n).padStart(24, "0") }), { status: 200 }); }
  if (url.endsWith("/rpc/notification_begin_send")) return new Response("true", { status: 200 });
  if (url.endsWith("/rpc/notification_mark")) return new Response(JSON.stringify("ok"), { status: 200 });
  if (url.endsWith("/rpc/notification_reap") || url.endsWith("/rpc/whatsapp_inbox_replay")) return new Response("0", { status: 200 });
  if (url.endsWith("/rpc/notification_unconfirmed") || url.endsWith("/rpc/notification_email_pending")) return new Response("[]", { status: 200 });
  return new Response("{}", { status: 404 });
};`;
    const r = runCli("notify", dir, { ...ENV_OK, WHATSAPP_ACCESS_TOKEN: "tok-SECRETO-123", SUPABASE_URL: "https://msyxczcdjhbednmfzxqq.supabase.co", SUPABASE_SERVICE_ROLE_KEY: "srk-SECRETO" }, preload);
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /notify: 1 WhatsApp aceptados · 0 ya enviados · 0 fallidos · 0 inciertos · 1 a correo de respaldo/);
    for (const s of ["tok-SECRETO-123", "srk-SECRETO", "5219980000000"]) assert.ok(!r.stdout.includes(s) && !r.stderr.includes(s), `no imprime ${s}`);
    const fb = JSON.parse(readFileSync(join(dir, "fallback.json"), "utf8"));
    assert.deepEqual(fb.map((f: { reason: string; ref: { number: number } }) => [f.ref.number, f.reason]), [[501, "day_cap"]]);
    const calls = readFileSync(log, "utf8").trim().split("\n").map(l => JSON.parse(l));
    assert.equal(calls.filter(c => c.url.startsWith("https://graph.facebook.com/")).length, 1);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("workflow: notify sin permisos de GitHub y solo sus secretos; fallback sin secretos; todo detrás de WHATSAPP_ALERTS_ENABLED", async () => {
  const { createRequire } = await import("node:module");
  const yaml = createRequire(import.meta.url)("js-yaml") as { load(s: string): unknown };
  type Job = { if?: string; permissions?: Record<string, string>; needs?: string[] };
  const wf = yaml.load(readFileSync(".github/workflows/customer-failure-watcher.yml", "utf8")) as { jobs: Record<string, Job> };
  const secretsIn = (j: string) => [...JSON.stringify(wf.jobs[j]).matchAll(/secrets\.([A-Z0-9_]+)/g)].map(m => m[1]).sort().join(",");
  assert.deepEqual(wf.jobs.notify.permissions, {});
  assert.equal(secretsIn("notify"), "SUPABASE_SERVICE_ROLE_KEY,SUPABASE_URL,WHATSAPP_ACCESS_TOKEN,WHATSAPP_PHONE_NUMBER_ID,WHATSAPP_RECIPIENT");
  assert.equal(secretsIn("fallback"), "");
  assert.equal(secretsIn("fallback-confirm"), "SUPABASE_SERVICE_ROLE_KEY,SUPABASE_URL", "confirmación: solo Supabase");
  assert.deepEqual(wf.jobs["fallback-confirm"].permissions, {}, "confirmación sin permisos de GitHub");
  assert.deepEqual(wf.jobs.fallback.permissions, { issues: "write", "pull-requests": "write" });
  for (const j of ["notify", "fallback", "fallback-confirm"]) assert.match(wf.jobs[j].if!, /vars\.WHATSAPP_ALERTS_ENABLED == 'true'/);
  assert.ok(!JSON.stringify(wf).includes("CUSTOMER_WATCHER_CORRECTOR: true"), "el corrector no se enciende aquí");
});

test("webhook POST: la firma se verifica sobre los BYTES crudos (Buffer), incluidos escapes \\u y UTF-8 no ASCII", async () => {
  // Meta escapa caracteres no ASCII como \uXXXX en minúsculas; una re-serialización cambiaría los bytes y rompería la firma.
  const raw = `{"object":"whatsapp_business_account","entry":[],"x":"\\u00f3 ñ \\ud83d\\ude00 \u00e9"}`;
  const buf = Buffer.from(raw, "utf8");
  const env = { WHATSAPP_APP_SECRET: SECRET, WHATSAPP_PHONE_NUMBER_ID: "1234567890" };
  const apply = async () => { throw new Error("sin estados no se toca la BD"); };
  const good = "sha256=" + createHmac("sha256", SECRET).update(buf).digest("hex");
  assert.equal((await handleWebhookPost(buf, good, env, apply)).status, 200);
  assert.equal((await handleWebhookPost(raw, good, env, apply)).status, 200, "string y Buffer equivalentes");
  const reser = JSON.stringify(JSON.parse(raw));
  assert.notEqual(reser, raw);
  assert.equal((await handleWebhookPost(Buffer.from(reser), good, env, apply)).status, 401, "re-serializar invalida la firma");
});

test("webhook POST: si la bandeja no puede guardar → 503 reintentable (Meta reintenta), sin filtrar detalles ni escribir logs", async () => {
  // Antes (e5ad67ab) respondía 200 y perdía el estado; Codex #429 F1. Ahora: guardar primero o 503.
  const env = { WHATSAPP_APP_SECRET: SECRET, WHATSAPP_PHONE_NUMBER_ID: "1234567890" };
  const body = statusPayload([
    { id: "wamid.PRIMERO0001", status: "delivered", timestamp: "1765292400" },
    { id: "wamid.SEGUNDO0002", status: "delivered", timestamp: "1765292400" },
  ]);
  const seen: string[] = [];
  const logs: unknown[][] = [];
  const orig = { log: console.log, error: console.error, warn: console.warn };
  console.log = console.error = console.warn = (...a: unknown[]) => { logs.push(a); };
  try {
    const r = await handleWebhookPost(Buffer.from(body), sign(body), env, async u => { seen.push(...u.map(x => x.messageId)); throw new Error("WA_WEBHOOK_STORE 5219980000000 secreto"); });
    assert.equal(r.status, 503);
    assert.deepEqual(seen, ["wamid.PRIMERO0001", "wamid.SEGUNDO0002"], "los dos estados se intentaron guardar juntos");
    assert.ok(!r.body.includes("5219980000000") && !r.body.includes("secreto"), "la respuesta no filtra detalles del error");
  } finally { Object.assign(console, orig); }
  assert.equal(logs.length, 0, "el manejador no escribe nada en el log (ni secretos ni teléfonos)");
});

test("webhook POST: no se descarta ningún estado (caso Codex #429: 50 'sent' + un 'delivered' al final) y el cuerpo enorme firmado → 413", async () => {
  const env = { WHATSAPP_APP_SECRET: SECRET, WHATSAPP_PHONE_NUMBER_ID: "1234567890" };
  const sts = Array.from({ length: 80 }, (_, n) => ({ id: `wamid.MASIVO${String(n).padStart(6, "0")}`, status: "sent", timestamp: "1765292400" }));
  sts.push({ id: "wamid.MASIVO000079", status: "delivered", timestamp: "1765292401" }); // mismo mensaje que el último 'sent'
  const many = statusPayload(sts);
  const seen: string[] = [];
  const r = await handleWebhookPost(Buffer.from(many), sign(many), env, async u => { seen.push(...u.map(x => `${x.messageId}:${x.status}`)); return { ...ZERO, stored: u.length, applied: u.length }; });
  assert.deepEqual(JSON.parse(r.body), { ...ZERO, received: 81, stored: 81, applied: 81 });
  assert.ok(seen.includes("wamid.MASIVO000079:delivered"));
  assert.ok(seen.indexOf("wamid.MASIVO000079:sent") < seen.indexOf("wamid.MASIVO000079:delivered"), "orden por mensaje conservado");
  const big = "x".repeat(1_000_001);
  assert.equal((await handleWebhookPost(Buffer.from(big), sign(big), env, async () => ZERO)).status, 413);
});

test("webhook GET: challenge como texto plano; token comparado en tiempo constante; 403 sin modo/token/challenge válidos", () => {
  const env = { WHATSAPP_VERIFY_TOKEN: "una frase larga y aleatoria que Hans inventa" };
  const q = (o: Record<string, string>) => new URLSearchParams(o);
  const ok = verifySubscription(q({ "hub.mode": "subscribe", "hub.verify_token": env.WHATSAPP_VERIFY_TOKEN, "hub.challenge": "1158201444" }), env);
  assert.deepEqual(ok, { status: 200, body: "1158201444", contentType: "text/plain" });
  assert.equal(verifySubscription(q({ "hub.mode": "subscribe", "hub.verify_token": env.WHATSAPP_VERIFY_TOKEN + "x", "hub.challenge": "1" }), env).status, 403);
  assert.equal(verifySubscription(q({ "hub.mode": "unsubscribe", "hub.verify_token": env.WHATSAPP_VERIFY_TOKEN, "hub.challenge": "1" }), env).status, 403);
  assert.equal(verifySubscription(q({ "hub.mode": "subscribe", "hub.verify_token": env.WHATSAPP_VERIFY_TOKEN, "hub.challenge": "<script>" }), env).status, 403);
  assert.equal(verifySubscription(q({ "hub.mode": "subscribe", "hub.verify_token": env.WHATSAPP_VERIFY_TOKEN }), env).status, 403, "sin challenge (GET inofensivo)");
  assert.equal(verifySubscription(q({}), env).status, 403);
});

// ---------------------------------------------------------------- Codex #429 (NO-GO en e5ad67ab): un test permanente por hallazgo
const WENV = { WHATSAPP_APP_SECRET: SECRET, WHATSAPP_PHONE_NUMBER_ID: "1234567890" };
const post = (store: MemoryStore, statuses: unknown[]) => { const b = statusPayload(statuses); return handleWebhookPost(Buffer.from(b), sign(b), WENV, (u, sha) => store.ingest(u, sha)); };
const waRow = (store: MemoryStore, key = INC.key) => store.rows.find(x => x.channel === "whatsapp" && x.incidentKey === key)!;

test("codex#429-F1: Supabase caído al recibir 'delivered' → 503 (no 200); Meta reintenta al volver → se guarda y aplica; error al aplicar → replay lo recupera", async () => {
  const store = new MemoryStore(() => NOW); const m = metaMock([ok200("wamid.F1000000001")]);
  await notifyIncidents({ cfg: cfgOk(), store, incidents: [INC], nowMs: NOW, deps: { fetcher: m.fetcher } });
  assert.equal(waRow(store).status, "accepted");
  const st = [{ id: "wamid.F1000000001", status: "delivered", timestamp: "1765292400", biz_opaque_callback_data: waRow(store).idempotencyKey }];
  store.down.add("ingest");
  const down = await post(store, st);
  assert.equal(down.status, 503, "persistencia fallida = respuesta reintentable"); assert.equal(store.inbox.length, 0);
  assert.equal(waRow(store).status, "accepted");
  store.down.delete("ingest");
  const retry = await post(store, st); // reintento de Meta
  assert.equal(retry.status, 200); assert.equal(waRow(store).status, "delivered", "recuperado sin intervención");
  // Guardado OK pero falla al APLICAR: 200 (el evento es durable) y el job notify lo reaplica.
  const s2 = new MemoryStore(() => NOW); const m2 = metaMock([ok200("wamid.F1000000002")]);
  await notifyIncidents({ cfg: cfgOk(), store: s2, incidents: [INC], nowMs: NOW, deps: { fetcher: m2.fetcher } });
  s2.down.add("apply");
  const r = await post(s2, [{ id: "wamid.F1000000002", status: "read", timestamp: "1765292400" }]);
  assert.equal(r.status, 200); assert.equal(JSON.parse(r.body).errors, 1); assert.equal(s2.inbox[0].appliedAt, null, "pendiente en la bandeja");
  s2.down.delete("apply");
  const later = await notifyIncidents({ cfg: cfgOk(), store: s2, incidents: [], nowMs: NOW + 5 * 60_000 });
  assert.equal(later.replayed, 1); assert.equal(waRow(s2).status, "read");
  const after = await notifyIncidents({ cfg: cfgOk(), store: s2, incidents: [], nowMs: NOW + 60 * 60_000 });
  assert.equal(after.fallbacks.length, 0, "confirmado por replay: sin correo falso");
  // Codex r1 P2: 250 huérfanos ajenos (otros envíos del mismo número) no bloquean el replay de una confirmación.
  const s3 = new MemoryStore(() => NOW); const m3 = metaMock([ok200("wamid.F1000000003")]);
  await notifyIncidents({ cfg: cfgOk(), store: s3, incidents: [INC], nowMs: NOW, deps: { fetcher: m3.fetcher } });
  await post(s3, Array.from({ length: 250 }, (_, n) => ({ id: `wamid.AJENO${String(n).padStart(6, "0")}`, status: "sent", timestamp: "1765292400" })));
  assert.equal(s3.inbox.filter(e => e.outcome === "orphan").length, 250);
  s3.down.add("apply");
  await post(s3, [{ id: "wamid.F1000000003", status: "delivered", timestamp: "1765292400" }]);
  s3.down.delete("apply");
  const rp = await notifyIncidents({ cfg: cfgOk(), store: s3, incidents: [], nowMs: NOW + 5 * 60_000 });
  assert.equal(rp.replayed, 1); assert.equal(waRow(s3).status, "delivered", "la confirmación se aplica pese a los huérfanos");
});

test("codex#429-r1-P1: si mark falla y la BD sigue caída, notify FALLA (no termina en éxito perdiendo incidentes) → respaldo completo", async () => {
  const store = new MemoryStore(() => NOW); const m = metaMock([ok200("wamid.R1P1000001"), ok200("wamid.R1P1000002")]);
  const fetcher = (async (...a: Parameters<typeof fetch>) => { const r = await m.fetcher(...a); store.down.add("all"); return r; }) as unknown as typeof fetch;
  await assert.rejects(notifyIncidents({ cfg: cfgOk(), store, incidents: [INC, inc(8)], nowMs: NOW, deps: { fetcher } }), /WA_STORE_HTTP_503/);
  assert.equal(m.calls.length, 1, "un solo WhatsApp");
  const full = fullFallback({ version: "watcher-incidents/1", quiet: true, incidents: [INC, inc(8)] });
  assert.deepEqual(full.map(f => f.incidentKey), [INC.key, inc(8).key], "el job fallback avisa de todos por correo");
});

test("codex#429-r1-P2: correos pendientes en rotación (lote > límite) y confirmación durable 'posted' desde fallback-confirm", async () => {
  const store = new MemoryStore(() => NOW);
  const caps = { day: 10, month: 100, budgetUsd: 1 };
  for (let n = 0; n < 5; n++) await store.claim({ incidentKey: inc(n).key, channel: "email", kind: "customer_failure", ref: inc(n).ref, template: null, costUsd: 0, caps, timezone: "America/Cancun", fallbackReason: "not_confirmed" });
  const since = new Date(NOW - 86_400_000).toISOString();
  const seen = new Set<string>();
  for (let round = 0; round < 3; round++) for (const e of await store.emailPending(since, 2)) seen.add(e.idempotencyKey);
  assert.equal(seen.size, 5, "con límite 2, en 3 rondas se entregan los 5 (nadie queda fuera)");
  const g = fakeGh();
  const all = (await store.emailPending(since, 200)).map(e => ({ incidentKey: e.incidentKey, kind: e.kind, ref: e.ref, reason: "not_confirmed" as const, idempotencyKey: e.idempotencyKey }));
  const d = await postFallbacksDetailed(g.gh, all);
  assert.equal(d.posted, 5); assert.deepEqual(parsePostedFile(JSON.parse(JSON.stringify(d.confirmed))), all.map(f => f.idempotencyKey));
  assert.equal(await store.confirmEmails(d.confirmed), 5);
  assert.equal((await store.emailPending(since, 200)).length, 0, "confirmados: salen de la re-entrega");
  assert.equal(await store.confirmEmails(d.confirmed), 0, "idempotente");
  const again = await postFallbacksDetailed(g.gh, all);
  assert.equal(again.posted, 0); assert.equal(again.confirmed.length, 5, "ya publicados también se confirman");
  assert.throws(() => parsePostedFile(["cliente@correo.com"]), /WA_POSTED_FILE_INVALID/);
});

test("codex#429-F2: re-ejecutar el job fallback (o re-entregar el pendiente, o el respaldo completo) nunca publica dos veces", async () => {
  const g = fakeGh();
  const e = parseFallbackFile([{ incidentKey: INC.key, kind: "customer_failure", ref: { type: "issue", number: 427 }, reason: "send_failed", idempotencyKey: idempotencyKeyFor(INC.key, "email", "customer_failure") }]);
  assert.equal(await postFallbacks(g.gh, e), 1);
  assert.equal(await postFallbacks(g.gh, e), 0, "re-ejecución del job: 0 publicaciones");
  assert.equal(await postFallbacks(g.gh, [...e, ...e]), 0);
  const file: IncidentsFile = { version: "watcher-incidents/1", quiet: true, incidents: [INC] };
  assert.equal(await postFallbacks(g.gh, fullFallback(file)), 0, "notify caído: misma clave determinista → no duplica");
  assert.equal(g.comments.length, 1);
  // Si no se pueden leer los comentarios, no se publica (mejor fallar el run, que GitHub avisa, que duplicar).
  const broken = githubClient("hanzmo16-png/Atomivid", "t", (async () => new Response("{}", { status: 502 })) as unknown as typeof fetch);
  await assert.rejects(postFallbacks(broken, e), /WATCH_GITHUB_502:fallback-comments/);
});

test("codex#429-F3: caída tras reclamar el correo (sin fallback.json) → la siguiente corrida lo re-entrega; caída a mitad del envío → incierto → un correo, sin reenvío", async () => {
  // a) correo reclamado y la corrida muere antes de escribir fallback.json
  const store = new MemoryStore(() => NOW); const m = metaMock([err(400, 132001)]);
  const r1 = await notifyIncidents({ cfg: cfgOk(), store, incidents: [INC], nowMs: NOW, deps: { fetcher: m.fetcher } });
  assert.equal(r1.fallbacks.length, 1); // ← se pierde (crash) antes de llegar al job fallback
  const r2 = await notifyIncidents({ cfg: cfgOk(), store, incidents: [INC], nowMs: NOW + 5 * 60_000, deps: { fetcher: m.fetcher } });
  assert.deepEqual(r2.redeliver.map(f => [f.reason, f.idempotencyKey]), [["send_failed", r1.fallbacks[0].idempotencyKey]], "re-entregado con su clave");
  const g = fakeGh();
  assert.equal(await postFallbacks(g.gh, [...r1.fallbacks, ...r2.redeliver]), 1, "y publicado una sola vez");
  assert.equal(m.calls.length, 1);
  // b) la corrida muere DESPUÉS de begin_send (Meta pudo haberlo aceptado): arrendamiento vencido → uncertain
  const s2 = new MemoryStore(() => NOW);
  const c = await s2.claim({ incidentKey: INC.key, channel: "whatsapp", kind: "customer_failure", ref: INC.ref, template: "atomivid_falla_cliente", costUsd: 0.0085, caps: { day: 10, month: 100, budgetUsd: 1 }, timezone: "America/Cancun" });
  assert.ok(c.claimed); assert.equal(await s2.beginSend(c.id), true); // ← crash aquí
  const m2 = metaMock([ok200()]);
  s2.now = () => NOW + 3 * 60_000;
  const early = await notifyIncidents({ cfg: cfgOk(), store: s2, incidents: [INC], nowMs: NOW + 3 * 60_000, deps: { fetcher: m2.fetcher } });
  assert.equal(early.reaped, 1); assert.equal(waRow(s2).status, "uncertain"); assert.equal(early.fallbacks.length, 0, "aún dentro de la ventana");
  s2.now = () => NOW + 25 * 60_000;
  const late = await notifyIncidents({ cfg: cfgOk(), store: s2, incidents: [INC], nowMs: NOW + 25 * 60_000, deps: { fetcher: m2.fetcher } });
  assert.deepEqual(late.fallbacks.map(f => f.reason), ["send_uncertain"]);
  assert.equal(m2.calls.length, 0, "NUNCA se reenvía el WhatsApp");
  // c) reclamado pero sin begin_send (no se llamó a Meta) → failed → correo de inmediato
  const s3 = new MemoryStore(() => NOW);
  await s3.claim({ incidentKey: INC.key, channel: "whatsapp", kind: "customer_failure", ref: INC.ref, template: null, costUsd: 0.0085, caps: { day: 10, month: 100, budgetUsd: 1 }, timezone: "America/Cancun" });
  s3.now = () => NOW + 3 * 60_000;
  const r3 = await notifyIncidents({ cfg: cfgOk(), store: s3, incidents: [], nowMs: NOW + 3 * 60_000 });
  assert.equal(waRow(s3).errorCode, "LEASE_EXPIRED_BEFORE_SEND"); assert.deepEqual(r3.fallbacks.map(f => f.reason), ["delivery_failed"]);
  // d) la BD cae justo después de que Meta aceptó: no se envía nada más; el webhook confirma por biz_opaque
  const s4 = new MemoryStore(() => NOW); const m4 = metaMock([ok200("wamid.F3000000004"), ok200("wamid.F3000000005")]);
  s4.down.add("mark");
  const r4 = await notifyIncidents({ cfg: cfgOk(), store: s4, incidents: [INC, inc(9)], nowMs: NOW, deps: { fetcher: m4.fetcher } });
  assert.deepEqual(r4.codes, ["MARK_STORE_ERROR"]); assert.equal(m4.calls.length, 1, "se detiene: no sigue enviando con la BD caída");
  assert.deepEqual(r4.fallbacks.map(f => [f.incidentKey, f.reason]), [[inc(9).key, "notify_failed"]], "el incidente restante NO se pierde: va a correo (Codex r1 P1)");
  s4.down.delete("mark");
  await post(s4, [{ id: "wamid.F3000000004", status: "delivered", timestamp: "1765292400", biz_opaque_callback_data: waRow(s4).idempotencyKey }]);
  assert.equal(waRow(s4).status, "delivered"); assert.equal(waRow(s4).messageId, "wamid.F3000000004");
});

test("codex#429-F4: el webhook llega ANTES de mark (con y sin biz_opaque) → estado final correcto, sin error ni regresión", async () => {
  for (const withIdem of [true, false]) {
    const store = new MemoryStore(() => NOW);
    let webhookFirst: Promise<unknown> = Promise.resolve();
    const fetcher = (async () => {
      // Meta acepta y su webhook 'delivered' se procesa antes de que notifyIncidents llame a mark.
      const row = waRow(store);
      webhookFirst = post(store, [{ id: "wamid.F4RACE0001", status: "delivered", timestamp: "1765292400", ...(withIdem ? { biz_opaque_callback_data: row.idempotencyKey } : {}) }]);
      await webhookFirst;
      return ok200("wamid.F4RACE0001");
    }) as unknown as typeof fetch;
    const r = await notifyIncidents({ cfg: cfgOk(), store, incidents: [INC], nowMs: NOW, deps: { fetcher } });
    assert.equal(r.sent, 1, `sin error de mark (biz_opaque=${withIdem})`); assert.deepEqual(r.codes, []);
    assert.equal(waRow(store).status, "delivered", `sin regresión a accepted (biz_opaque=${withIdem})`);
    assert.equal(store.inbox.filter(e => e.appliedAt === null).length, 0, "ningún huérfano pendiente");
    const late = await notifyIncidents({ cfg: cfgOk(), store, incidents: [], nowMs: NOW + 60 * 60_000 });
    assert.equal(late.fallbacks.length, 0, "confirmado: sin correo de respaldo");
  }
});

test("codex#429-F5: callback cuyo idempotency_key apunta a un registro ya enlazado a OTRO wamid → conflicto, sin cambios", async () => {
  const store = new MemoryStore(() => NOW); const m = metaMock([ok200("wamid.F5REAL0001")]);
  await notifyIncidents({ cfg: cfgOk(), store, incidents: [INC], nowMs: NOW, deps: { fetcher: m.fetcher } });
  const idem = waRow(store).idempotencyKey;
  const r = await post(store, [{ id: "wamid.F5OTRO0002", status: "failed", timestamp: "1765292400", errors: [{ code: 131026 }], biz_opaque_callback_data: idem }]);
  assert.equal(r.status, 200); assert.equal(JSON.parse(r.body).conflict, 1);
  assert.equal(waRow(store).status, "accepted"); assert.equal(waRow(store).messageId, "wamid.F5REAL0001", "no se re-enlaza ni se marca failed");
  // wamid conocido con la clave de OTRO registro → también conflicto
  const m2 = metaMock([ok200("wamid.F5REAL0003")]);
  await notifyIncidents({ cfg: cfgOk(), store, incidents: [inc(5)], nowMs: NOW, deps: { fetcher: m2.fetcher } });
  const r2 = await post(store, [{ id: "wamid.F5REAL0003", status: "read", timestamp: "1765292400", biz_opaque_callback_data: idem }]);
  assert.equal(JSON.parse(r2.body).conflict, 1); assert.equal(waRow(store, inc(5).key).status, "accepted");
  // y el legítimo sigue funcionando
  await post(store, [{ id: "wamid.F5REAL0001", status: "delivered", timestamp: "1765292400", biz_opaque_callback_data: idem }]);
  assert.equal(waRow(store).status, "delivered");
});

test("codex#429-F6: sin WHATSAPP_PHONE_NUMBER_ID el POST falla cerrado (404) y los estados sin metadata.phone_number_id se descartan", async () => {
  const store = new MemoryStore(() => NOW);
  const b = statusPayload([{ id: "wamid.F6000000001", status: "delivered", timestamp: "1" }]);
  const ingest = (u: WebhookUpdate[], sha: string) => store.ingest(u, sha);
  assert.equal((await handleWebhookPost(b, sign(b), { WHATSAPP_APP_SECRET: SECRET }, ingest)).status, 404);
  assert.equal((await handleWebhookPost(b, sign(b), { WHATSAPP_APP_SECRET: SECRET, WHATSAPP_PHONE_NUMBER_ID: "  " }, ingest)).status, 404);
  assert.equal(store.inbox.length, 0);
  const noMeta = JSON.stringify({ object: "whatsapp_business_account", entry: [{ changes: [{ field: "messages", value: { statuses: [{ id: "wamid.F6000000002", status: "read", timestamp: "1" }] } }] }] });
  assert.deepEqual(parseStatuses(JSON.parse(noMeta), "1234567890"), [], "sin metadata: descartado");
  assert.deepEqual(parseStatuses(JSON.parse(b), undefined as unknown as string), [], "sin número configurado: nada");
  const r = await handleWebhookPost(noMeta, sign(noMeta), WENV, ingest);
  assert.equal(r.status, 200); assert.equal(JSON.parse(r.body).received, 0); assert.equal(store.inbox.length, 0);
});

test("codex#429-F7: 5xx / conexión cortada / código ambiguo de Meta → INCIERTO sin reenviar; confirmación tardía = sin correo; sin confirmación = UN correo tras la ventana", async () => {
  const reset = (async () => { throw Object.assign(new TypeError("fetch failed"), { cause: { code: "ECONNRESET" } }); }) as unknown as typeof fetch;
  let resetCalls = 0;
  const countingReset = (async (...a: Parameters<typeof fetch>) => { resetCalls++; return reset(...a); }) as unknown as typeof fetch;
  for (const [label, fetcher, calls] of [
    ["502", metaMock([err(502), ok200()]), 1], ["500 META_131000", metaMock([err(500, 131000), ok200()]), 1],
    ["400 META_131016", metaMock([err(400, 131016), ok200()]), 1], ["400 META_2", metaMock([err(400, 2), ok200()]), 1],
  ] as const) {
    const r = await sendTemplateMessage(cfgOk(), {}, { fetcher: fetcher.fetcher, sleep: noSleep });
    assert.equal(r.outcome, "uncertain", label); assert.equal(fetcher.calls.length, calls, `${label}: una sola llamada`);
  }
  assert.equal((await sendTemplateMessage(cfgOk(), {}, { fetcher: countingReset, sleep: noSleep })).outcome, "uncertain"); assert.equal(resetCalls, 1, "ECONNRESET: sin reintento");
  // Orquestación: 5xx → incierto; el webhook confirma después (por biz_opaque) → sin correo.
  const store = new MemoryStore(() => NOW); const m = metaMock([err(503)]);
  const r1 = await notifyIncidents({ cfg: cfgOk(), store, incidents: [INC], nowMs: NOW, deps: { fetcher: m.fetcher } });
  assert.equal(r1.uncertain, 1); assert.equal(r1.fallbacks.length, 0, "incierto: aún no hay correo");
  await post(store, [{ id: "wamid.F7LATE0001", status: "delivered", timestamp: "1765292400", biz_opaque_callback_data: waRow(store).idempotencyKey }]);
  const r2 = await notifyIncidents({ cfg: cfgOk(), store, incidents: [INC], nowMs: NOW + 60 * 60_000, deps: { fetcher: m.fetcher } });
  assert.equal(r2.fallbacks.length, 0, "confirmado tarde: sin correo"); assert.equal(m.calls.length, 1, "sin reenvío");
  // Sin confirmación: un correo tras la ventana y nunca otro WhatsApp.
  const s2 = new MemoryStore(() => NOW); const m2 = metaMock([err(500)]);
  await notifyIncidents({ cfg: cfgOk(), store: s2, incidents: [INC], nowMs: NOW, deps: { fetcher: m2.fetcher } });
  const late = await notifyIncidents({ cfg: cfgOk(), store: s2, incidents: [INC], nowMs: NOW + 21 * 60_000, deps: { fetcher: m2.fetcher } });
  assert.deepEqual(late.fallbacks.map(f => f.reason), ["send_uncertain"]);
  const again = await notifyIncidents({ cfg: cfgOk(), store: s2, incidents: [INC], nowMs: NOW + 90 * 60_000, deps: { fetcher: m2.fetcher } });
  assert.equal(again.fallbacks.length, 0); assert.equal(m2.calls.length, 1);
});
