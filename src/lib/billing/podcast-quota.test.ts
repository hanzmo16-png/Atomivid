import { test } from "node:test";
import assert from "node:assert/strict";
import { billableMinutes, isQuotaExempt, monthlyPodcastMinutes, podcastQuotaFor, quotaExceededMessage, quotaMonthStartUtc, PODCAST_QUOTA_DEFAULTS } from "./podcast-quota";

const OWNER = "d2064950-7a95-4208-8dfb-d93b470d141d", U = "11111111-1111-4111-8111-111111111111";
type Rows = Record<string, { data?: unknown; error?: { code?: string; message?: string } | null }>;
/** Cliente mínimo: from(tabla).select(cols)…maybeSingle()/await → respuesta por tabla (y por columnas si se da "tabla|cols"). */
function fake(rows: Rows, seen: string[] = []) {
  return { from(table: string) {
    let cols = "";
    const pick = () => rows[`${table}|${cols}`] ?? rows[table] ?? { data: null, error: null };
    const b: Record<string, unknown> = {
      select(c: string) { cols = c; seen.push(`${table}|${c}`); return b; },
      eq() { return b; }, gte() { return b; }, in() { return b; },
      maybeSingle: async () => { const r = pick(); return { data: Array.isArray(r.data) ? r.data[0] ?? null : r.data ?? null, error: r.error ?? null }; },
      then(res: (v: unknown) => unknown, rej?: (e: unknown) => unknown) { const r = pick(); return Promise.resolve({ data: r.data ?? null, error: r.error ?? null }).then(res, rej); },
    };
    return b;
  } } as never;
}

test("cuotas por plan: predeterminados provisionales y configurables por entorno", () => {
  assert.deepEqual(PODCAST_QUOTA_DEFAULTS, { starter: 30, pro: 120, business: 400, no_plan: 0, qa: 60 });
  assert.equal(monthlyPodcastMinutes("pro", {}), 120);
  assert.equal(monthlyPodcastMinutes("pro", { PODCAST_QUOTA_MINUTES_PRO: "200" }), 200);
  assert.equal(monthlyPodcastMinutes("starter", { PODCAST_QUOTA_MINUTES_STARTER: "0" }), 0);
  for (const bad of ["-1", "abc", "1.5", "", "1e9"]) assert.equal(monthlyPodcastMinutes("business", { PODCAST_QUOTA_MINUTES_BUSINESS: bad }), 400, bad);
});

test("exención: dueño por entorno o por tabla; tabla ausente o error → no exento", async () => {
  const env = { INTERNAL_PRODUCTION_OWNER_USER_ID: OWNER };
  assert.equal(await isQuotaExempt(fake({}), { id: OWNER, email_confirmed_at: "2026-01-01" }, env), true);
  assert.equal(await isQuotaExempt(fake({ pi_quota_exempt_users: { data: { user_id: U } } }), { id: U }, {}), true);
  assert.equal(await isQuotaExempt(fake({ pi_quota_exempt_users: { data: null } }), { id: U }, {}), false);
  assert.equal(await isQuotaExempt(fake({ pi_quota_exempt_users: { error: { code: "42P01", message: "relation does not exist" } } }), { id: U }, {}), false);
  assert.equal(await isQuotaExempt(fake({}), null, env), false);
});

test("minutos facturables y mes natural UTC", () => {
  assert.equal(billableMinutes({ target_minutes: 30 }), 30);
  assert.equal(billableMinutes({ target_minutes: 12.34 }), 12.4);
  assert.equal(billableMinutes({}), null);
  assert.equal(quotaMonthStartUtc(new Date("2026-12-13T22:00:00Z")), "2026-12-01T00:00:00.000Z");
});

test("podcastQuotaFor: plan activo, sin plan, piloto QA, columna aún no migrada y lectura fallida", async () => {
  const eps = [{ spec: { target_minutes: 30 }, billable_minutes: null }, { spec: { target_minutes: 60 }, billable_minutes: 45 }];
  const active = fake({ subscriptions: { data: { status: "active", price_id: "price_x" } }, podcast_studio_episodes: { data: eps } });
  assert.deepEqual(await podcastQuotaFor(active, { id: U }, { env: {} }), { exempt: false, limitMinutes: 30, usedMinutes: 75, plan: "Starter" });
  const none = fake({ subscriptions: { data: null }, podcast_studio_episodes: { data: [] } });
  assert.deepEqual(await podcastQuotaFor(none, { id: U }, { env: {} }), { exempt: false, limitMinutes: 0, usedMinutes: 0, plan: "Sin plan" });
  assert.deepEqual(await podcastQuotaFor(none, { id: U }, { env: {}, qaPilot: true }), { exempt: false, limitMinutes: 60, usedMinutes: 0, plan: "Piloto QA" });
  const seen: string[] = [];
  const legacy = fake({ subscriptions: { data: null }, "podcast_studio_episodes|id,spec,billable_minutes": { error: { code: "42703", message: "column billable_minutes does not exist" } },
    "podcast_studio_episodes|id,spec": { data: [{ spec: { target_minutes: 20 } }] } }, seen);
  assert.equal((await podcastQuotaFor(legacy, { id: U }, { env: {}, qaPilot: true }) as { usedMinutes: number }).usedMinutes, 20);
  assert.ok(seen.includes("podcast_studio_episodes|id,spec"));
  await assert.rejects(podcastQuotaFor(fake({ subscriptions: { error: { message: "down" } } }), { id: U }, { env: {} }), /QUOTA_SUBSCRIPTION/);
  await assert.rejects(podcastQuotaFor(fake({ subscriptions: { data: null }, podcast_studio_episodes: { error: { message: "down" } } }), { id: U }, { env: {} }), /QUOTA_USAGE/);
  assert.deepEqual(await podcastQuotaFor(fake({}), { id: OWNER, email_confirmed_at: "x" }, { env: { INTERNAL_PRODUCTION_OWNER_USER_ID: OWNER } }), { exempt: true });
});

test("mensaje de cuota", () => {
  assert.match(quotaExceededMessage({ limitMinutes: 30, usedMinutes: 20, plan: "Starter" }, 15), /le quedan 10 de 30 min/);
  assert.match(quotaExceededMessage({ limitMinutes: 0, usedMinutes: 0, plan: "Sin plan" }, 15), /no incluye minutos/);
});
