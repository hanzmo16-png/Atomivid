import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { anthropicConfirmedCost, openaiConfirmedCost, verifyAgainstLimit, declaredMonthlyLimit, publicCostVerification, monthStartUtc } from "./confirmed-cost";

const NOW = new Date("2026-12-02T21:00:00Z");
type Call = { url: string; init?: RequestInit };
function fake(pages: unknown[], status = 200) {
  const calls: Call[] = [];
  const request = (async (url: string, init?: RequestInit) => {
    calls.push({ url, init });
    const body = pages[Math.min(calls.length - 1, pages.length - 1)];
    return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
  }) as unknown as typeof fetch;
  return { request, calls };
}

test("sin clave de administración no se llama a nadie y no hay cifra", async () => {
  const { request, calls } = fake([{}]);
  assert.deepEqual(await anthropicConfirmedCost(request, undefined, NOW), { provider: "anthropic", status: "UNAVAILABLE", reason: "NO_ADMIN_KEY" });
  assert.deepEqual(await openaiConfirmedCost(request, " ", NOW), { provider: "openai", status: "UNAVAILABLE", reason: "NO_ADMIN_KEY" });
  assert.equal(calls.length, 0);
});

test("Anthropic: suma centavos de todas las páginas, solo GET con la beta de analítica, completo hasta data_refreshed_at", async () => {
  const { request, calls } = fake([
    { data: [{ amount: "1250.5" }, { amount: "49.5" }], has_more: true, next_page: "p2", data_refreshed_at: "2026-12-02T12:00:00Z" },
    { data: [{ amount: "700" }], has_more: false, next_page: null, data_refreshed_at: "2026-12-02T12:00:00Z" },
  ]);
  const r = await anthropicConfirmedCost(request, "sk-ant-admin-x", NOW);
  assert.deepEqual(r, { provider: "anthropic", status: "CONFIRMED", source: "anthropic_cost_analytics", usd: 20, completeThrough: new Date("2026-12-02T12:00:00Z") });
  assert.equal(calls.length, 2);
  for (const c of calls) {
    assert.equal(c.init?.method, "GET");
    assert.match(c.url, /^https:\/\/api\.anthropic\.com\/v1\/organizations\/analytics\/cost\?/);
    assert.equal(new URL(c.url).searchParams.get("starting_at"), "2026-12-01T00:00:00.000Z");
    assert.equal((c.init?.headers as Record<string, string>)["anthropic-beta"], "analytics-usage-cost-2026-08-24");
  }
  assert.equal(new URL(calls[1].url).searchParams.get("page"), "p2");
});

test("Anthropic sin datos todavía (data vacío, data_refreshed_at null): 0 confirmado hasta el inicio del mes", async () => {
  const { request } = fake([{ data: [], has_more: false, data_refreshed_at: null }]);
  const r = await anthropicConfirmedCost(request, "k", NOW);
  assert.equal(r.status, "CONFIRMED");
  assert.deepEqual(r.status === "CONFIRMED" && [r.usd, r.completeThrough.toISOString()], [0, monthStartUtc(NOW).toISOString()]);
});

test("formas inesperadas o errores nunca producen una cifra", async () => {
  for (const [body, status] of [
    [{ data: [{ amount: 12 }], has_more: false }, 200], // importe numérico, no cadena en centavos
    [{ data: [{ amount: "-1" }], has_more: false }, 200],
    [{ data: "x", has_more: false }, 200],
    [{ data: [], has_more: true }, 200], // paginación sin next_page
    [{ error: "forbidden" }, 403],
  ] as const) {
    const r = await anthropicConfirmedCost(fake([body], status).request, "k", NOW);
    assert.equal(r.status, "UNAVAILABLE", JSON.stringify(body));
  }
  const throwing = (async () => { throw new Error("net"); }) as unknown as typeof fetch;
  assert.deepEqual(await anthropicConfirmedCost(throwing, "k", NOW), { provider: "anthropic", status: "UNAVAILABLE", reason: "NETWORK" });
  const loop = fake([{ data: [], has_more: true, next_page: "again" }]);
  assert.deepEqual(await anthropicConfirmedCost(loop.request, "k", NOW), { provider: "anthropic", status: "UNAVAILABLE", reason: "TOO_MANY_PAGES" });
});

test("OpenAI: suma USD de los cubos; «completo hasta» = inicio del último cubo con datos; otra moneda → sin cifra", async () => {
  const d1 = Date.UTC(2026, 11, 1) / 1000, d2 = Date.UTC(2026, 11, 2) / 1000;
  const { request, calls } = fake([{ data: [
    { start_time: d1, results: [{ amount: { value: 3.25, currency: "usd" } }] },
    { start_time: d2, results: [{ amount: { value: 0.75, currency: "usd" } }] },
  ], has_more: false }]);
  const r = await openaiConfirmedCost(request, "sk-admin-x", NOW);
  assert.deepEqual(r, { provider: "openai", status: "CONFIRMED", source: "openai_organization_costs", usd: 4, completeThrough: new Date(d2 * 1000) });
  assert.equal(new URL(calls[0].url).searchParams.get("start_time"), String(d1));
  assert.equal((calls[0].init?.headers as Record<string, string>).Authorization, "Bearer sk-admin-x");
  const eur = fake([{ data: [{ start_time: d1, results: [{ amount: { value: 1, currency: "eur" } }] }], has_more: false }]);
  assert.equal((await openaiConfirmedCost(eur.request, "k", NOW)).status, "UNAVAILABLE");
});

test("límite declarado: obligatorio, positivo y con 2 decimales como máximo; nunca se inventa", () => {
  assert.deepEqual(declaredMonthlyLimit(undefined), { ok: false, reason: "LIMIT_NOT_DECLARED" });
  assert.deepEqual(declaredMonthlyLimit(""), { ok: false, reason: "LIMIT_NOT_DECLARED" });
  for (const bad of ["0", "-5", "abc", "1e3", "10.555", "2000000"]) assert.equal(declaredMonthlyLimit(bad).ok, false, bad);
  assert.deepEqual(declaredMonthlyLimit("50"), { ok: true, usd: 50 });
});

test("margen = límite − confirmado − ledger del mes entero (conservador); ≤ 0 agotado; sin cualquiera de las piezas, UNVERIFIED", () => {
  const cost = { provider: "openai" as const, status: "CONFIRMED" as const, source: "openai_organization_costs" as const, usd: 30, completeThrough: new Date("2026-12-02T00:00:00Z") };
  const ok = verifyAgainstLimit("openai", "50", cost, 5);
  assert.equal(ok.status, "VERIFIED_HEADROOM"); assert.equal(ok.private?.headroomUsd, 15); assert.equal(ok.kind, "LIMIT_MINUS_CONFIRMED_COST");
  assert.equal(verifyAgainstLimit("openai", "50", cost, 20).status, "EXHAUSTED");
  assert.deepEqual(verifyAgainstLimit("openai", undefined, cost, 0), { provider: "openai", kind: "LIMIT_MINUS_CONFIRMED_COST", postCutoff: "own_ledger_only", status: "UNVERIFIED", reason: "LIMIT_NOT_DECLARED" });
  assert.equal(verifyAgainstLimit("openai", "50", cost, null).reason, "LEDGER_UNAVAILABLE");
  assert.equal(verifyAgainstLimit("openai", "50", { provider: "openai", status: "UNAVAILABLE", reason: "NO_ADMIN_KEY" }, 0).reason, "NO_ADMIN_KEY");
});

test("la forma pública no lleva importes ni fechas", () => {
  const cost = { provider: "anthropic" as const, status: "CONFIRMED" as const, source: "anthropic_cost_analytics" as const, usd: 12.34, completeThrough: new Date("2026-12-02T00:00:00Z") };
  const pub = publicCostVerification(verifyAgainstLimit("anthropic", "100", cost, 1.5));
  assert.deepEqual(pub, { status: "VERIFIED_HEADROOM", postCutoff: "own_ledger_only" });
  assert.doesNotMatch(JSON.stringify(pub), /\d/);
});

test("el ledger se cuenta desde el inicio del mes: una operación anterior al corte y cobrada después no desaparece", () => {
  const src = readFileSync("scripts/supply/cost-verification.ts", "utf8");
  assert.match(src, /p_start: monthStartUtc\(now\)\.toISOString\(\)/);
  assert.doesNotMatch(src, /p_start: cost\.completeThrough/);
});
