/**
 * admin-api-readback + admin-panel-390/1440 — pruebas AISLADAS (#320).
 * The QA account is not, and must not become, a Command Center admin, so production can only prove the gate DENIES it.
 * This exercises the real admin boundary at the exact source SHA:
 *  - qualityHandlers + requireCommandCenterAdmin (the code behind /api/command-center/quality-loop), with users
 *    authenticated by a real local GoTrue (127.0.0.1) and an in-memory queue built with the real model;
 *  - the real QualityLoopPanel fed with that API response, styled by the app's real globals.css compiled with
 *    Tailwind, laid out in real Chromium at 390 and 1440 px.
 * No production data, account, secret, permission, provider or money is involved.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { GoTrueClient } from "@supabase/auth-js";
import { compile } from "@tailwindcss/node";
import { qualityHandlers } from "../../../src/lib/mystery-shopper/quality-loop/admin";
import { initialQueue, claimCycle, finishCycle, type Cycle, type Queue } from "../../../src/lib/mystery-shopper/quality-loop/model";
import type { QueueStore } from "../../../src/lib/mystery-shopper/quality-loop/github-store";
import { QualityLoopPanel } from "../../../src/app/dashboard/command-center/quality-loop/QualityLoopPanel";
import { adminCreateConfirmedUser, anonKey, isolatedAuthEnv, signLocalJwt } from "./gotrue";
import { recordEvidence } from "./evidence";

const env = isolatedAuthEnv();
const required = process.env.CI === "true" || process.env.ISOLATED_REQUIRED === "1";
const skip = !env && !required ? "entorno aislado no iniciado" : false;
const SHA = "a".repeat(40);

/** Real model state in memory; counts reads/writes so the test can prove denial never touches the queue. */
function memoryQueue() {
  let state: Queue = initialQueue("2026-11-29T10:00:00.000Z"); let revision = "r1"; const calls = { read: 0, write: 0 };
  const cycle: Cycle = { id: "isolated-1", trigger: "schedule", scope: "authenticated-readonly", startedAt: "2026-11-29T10:00:00.000Z", finishedAt: "2026-11-29T10:01:00.000Z",
    sha: SHA, runnerSha: SHA, url: "http://127.0.0.1/isolated", authenticated: true, sentinel: "READ", spendUsd: 0,
    checks: [{ id: "route-reels-412", product: "reels", state: "PASS", severity: "P1", owner: "codex", module: "navigation", detail: "isolated" }] };
  finishCycle(state, cycle, claimCycle(state, cycle.id, cycle.startedAt));
  const store: QueueStore = {
    async read() { calls.read++; return { state: structuredClone(state), revision }; },
    async write(q, rev) { calls.write++; if (rev !== revision) throw new Error("CONFLICT"); state = structuredClone(q); revision = `r${Number(revision.slice(1)) + 1}`; },
  };
  return { store, calls, snapshot: () => structuredClone(state) };
}

/** A real GoTrue session; the handler authenticates by asking GoTrue who the bearer is, as production does. */
async function sessionUser(email: string, password: string, confirm: boolean) {
  if (confirm) await adminCreateConfirmedUser(env!, email, password);
  else {
    const service = signLocalJwt(env!.secret, { role: "service_role" });
    const r = await fetch(`${env!.url}/admin/users`, { method: "POST", headers: { authorization: `Bearer ${service}`, apikey: service, "content-type": "application/json" }, body: JSON.stringify({ email, password, email_confirm: false }) });
    assert.ok(r.ok, `ADMIN_CREATE_${r.status}`);
  }
  const c = new GoTrueClient({ url: env!.url, headers: { apikey: anonKey(env!.secret) }, persistSession: false, autoRefreshToken: false, storageKey: `iso-${randomUUID()}` });
  const { data, error } = await c.signInWithPassword({ email, password });
  if (error || !data.session) { // An unconfirmed address may not be allowed to sign in at all; impersonate it with a local token instead.
    const admin = signLocalJwt(env!.secret, { role: "service_role" });
    const list = await (await fetch(`${env!.url}/admin/users?per_page=1000`, { headers: { authorization: `Bearer ${admin}`, apikey: admin } })).json() as { users: { id: string; email: string }[] };
    const id = list.users.find(u => u.email === email)!.id;
    const token = signLocalJwt(env!.secret, { role: "authenticated", aud: "authenticated", sub: id, email });
    return async () => (await c.getUser(token)).data.user;
  }
  const token = data.session.access_token;
  return async () => { const { data: u, error: e } = await c.getUser(token); return e ? null : u.user; };
}

const call = (h: ReturnType<typeof qualityHandlers>, method: "GET" | "POST", body?: unknown) =>
  method === "GET" ? h.GET() : h.POST(new Request("http://127.0.0.1:3100/api/command-center/quality-loop", { method, headers: { origin: "http://127.0.0.1:3100", "content-type": "application/json" }, body: JSON.stringify(body) }));

let adminView: unknown = null;

test("admin-api-readback: the real gate serves the admin and denies everyone else without touching the queue", { skip }, async () => {
  const adminEmail = `admin-${randomUUID()}@isolated.local`, pw = `Iso-${randomUUID()}`;
  const gateEnv = { COMMAND_CENTER_ADMIN_EMAILS: adminEmail, AVATAR_PREPARATION_OWNER_EMAIL: "" };
  const make = (auth: () => Promise<unknown>) => { const q = memoryQueue(); return { q, h: qualityHandlers({ auth: auth as never, queue: () => q.store, deployedSha: () => SHA, env: gateEnv }) }; };

  const admin = make(await sessionUser(adminEmail, pw, true));
  const ok = await call(admin.h, "GET");
  assert.equal(ok.status, 200);
  assert.match(ok.headers.get("cache-control") ?? "", /private, no-store/);
  const body = await ok.json() as { version?: string; operational?: string; cycles?: unknown[] };
  assert.equal(body.version, "quality-loop/1"); assert.equal(typeof body.operational, "string"); assert.equal(body.cycles?.length, 1);
  adminView = body;

  const other = make(await sessionUser(`user-${randomUUID()}@isolated.local`, pw, true));
  assert.equal((await call(other.h, "GET")).status, 403);
  const before = other.q.snapshot();
  assert.equal((await call(other.h, "POST", { action: "stop" })).status, 403);
  assert.deepEqual(other.q.calls, { read: 0, write: 0 }, "denied callers never reach the queue");
  assert.deepEqual(other.q.snapshot(), before);

  // The admin address itself, before confirmation, is still denied: a confirmed e-mail is part of the gate.
  const unconfirmedEmail = `admin2-${randomUUID()}@isolated.local`;
  const pending = qualityHandlers({ auth: (await sessionUser(unconfirmedEmail, pw, false)) as never, queue: () => { throw new Error("QUEUE_TOUCHED"); }, deployedSha: () => SHA, env: { ...gateEnv, COMMAND_CENTER_ADMIN_EMAILS: unconfirmedEmail } });
  assert.equal((await pending.GET()).status, 403);

  const anonymous = qualityHandlers({ auth: async () => null, queue: () => { throw new Error("QUEUE_TOUCHED"); }, deployedSha: () => SHA, env: gateEnv });
  assert.equal((await anonymous.GET()).status, 401);

  recordEvidence("admin-api-readback", { adminReadable: true, noStore: true, nonAdminDenied: true, controlDeniedForNonAdmin: true, queueUntouchedOnDenial: true, unconfirmedDenied: true, anonymousDenied: true });
});

for (const width of [390, 1440]) {
  test(`admin-panel-${width}: the real panel with the real admin response renders its operational state without overflow`, { skip }, async () => {
    assert.ok(adminView, "depends on the admin readback above");
    const html = renderToStaticMarkup(createElement(QualityLoopPanel as unknown as (p: { initial: unknown }) => ReturnType<typeof QualityLoopPanel>, { initial: adminView }));
    const root = join(process.cwd(), "src/app");
    const compiler = await compile(readFileSync(join(root, "globals.css"), "utf8"), { base: root, onDependency: () => {} });
    const css = compiler.build([...new Set(html.match(/class="([^"]+)"/g)?.flatMap(m => m.slice(7, -1).split(/\s+/)) ?? [])]);
    const pw = await import(process.env.PLAYWRIGHT_MODULE || "playwright") as unknown as { chromium: { launch(o: object): Promise<{ newPage(o: object): Promise<any>; close(): Promise<void> }> } };
    const browser = await pw.chromium.launch({ headless: true, executablePath: process.env.E2E_CHROME || undefined });
    try {
      const page = await browser.newPage({ viewport: { width, height: 900 } });
      await page.route("**/*", (r: { abort(): Promise<void> }) => r.abort()); // static render: no network at all
      await page.setContent(`<!doctype html><html lang="es"><head><meta name="viewport" content="width=device-width, initial-scale=1"><style>${css}</style></head><body class="bg-canvas text-ink">${html}</body></html>`);
      const facts = await page.evaluate(() => {
        const status = document.querySelector('section[aria-label="Estado del motor"] article p');
        return { heading: [...document.querySelectorAll("h1")].some(h => h.textContent === "AUTONOMOUS QUALITY LOOP"),
          operational: !!status && status.textContent !== "Sin evidencia", alerts: document.querySelectorAll('[role="alert"]').length,
          overflow: document.documentElement.scrollWidth - innerWidth };
      });
      assert.deepEqual(facts, { heading: true, operational: true, alerts: 0, overflow: 0 });
      recordEvidence(`admin-panel-${width}`, { realPanel: true, realAdminResponse: true, compiledAppCss: true, heading: true, operationalState: true, noAlert: true, noHorizontalOverflow: true });
    } finally { await browser.close(); }
  });
}
