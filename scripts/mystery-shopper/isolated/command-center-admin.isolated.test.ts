/**
 * admin-api-readback + admin-panel-390/1440 — pruebas AISLADAS (#320).
 * The QA account is not, and must not become, a Command Center admin, so production can only prove the gate DENIES it.
 * This exercises the real admin boundary at the exact source SHA:
 *  - qualityHandlers + requireCommandCenterAdmin (the code behind /api/command-center/quality-loop), with users
 *    authenticated by a real local GoTrue (127.0.0.1) and an in-memory queue built with the real model;
 *  - the page gate (isCommandCenterAdmin, the check page.tsx runs before rendering) for the same users;
 *  - the real QualityLoopPanel bundled for the browser and rendered on the CLIENT with no initial data, exactly as
 *    page.tsx renders it: its own useEffect fetch of /api/command-center/quality-loop is answered by the real
 *    handler for the authenticated admin (and, as a negative control, for a denied user), styled by the app's real
 *    globals.css compiled with Tailwind from the panel source, in real Chromium at 390 and 1440 px.
 * No production data, account, secret, permission, provider or money is involved.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { GoTrueClient } from "@supabase/auth-js";
import { compile } from "@tailwindcss/node";
import { build } from "esbuild";
import { isCommandCenterAdmin } from "../../../src/lib/command-center/access";
import { qualityHandlers } from "../../../src/lib/mystery-shopper/quality-loop/admin";
import { initialQueue, claimCycle, finishCycle, type Cycle, type Queue } from "../../../src/lib/mystery-shopper/quality-loop/model";
import type { QueueStore } from "../../../src/lib/mystery-shopper/quality-loop/github-store";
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

type Handlers = ReturnType<typeof qualityHandlers>;
let adminHandlers: Handlers | null = null, deniedHandlers: Handlers | null = null;
let pageGate = false, deniedAlert = false;

test("admin-api-readback: the real gate serves the admin and denies everyone else without touching the queue", { skip }, async () => {
  const adminEmail = `admin-${randomUUID()}@isolated.local`, pw = `Iso-${randomUUID()}`;
  const gateEnv = { COMMAND_CENTER_ADMIN_EMAILS: adminEmail, AVATAR_PREPARATION_OWNER_EMAIL: "" };
  const make = (auth: () => Promise<unknown>) => { const q = memoryQueue(); return { q, h: qualityHandlers({ auth: auth as never, queue: () => q.store, deployedSha: () => SHA, env: gateEnv }) }; };

  const adminAuth = await sessionUser(adminEmail, pw, true);
  const admin = make(adminAuth);
  const ok = await call(admin.h, "GET");
  assert.equal(ok.status, 200);
  assert.match(ok.headers.get("cache-control") ?? "", /private, no-store/);
  const body = await ok.json() as { version?: string; operational?: string; cycles?: unknown[] };
  assert.equal(body.version, "quality-loop/1"); assert.equal(typeof body.operational, "string"); assert.equal(body.cycles?.length, 1);
  adminHandlers = admin.h;

  const otherAuth = await sessionUser(`user-${randomUUID()}@isolated.local`, pw, true);
  const other = make(otherAuth);
  const denied = await call(other.h, "GET");
  assert.equal(denied.status, 403);
  assert.deepEqual(await denied.json(), { error: "Access denied" }, "the exact body production must return for the QA account");
  const before = other.q.snapshot();
  assert.equal((await call(other.h, "POST", { action: "stop" })).status, 403);
  assert.deepEqual(other.q.calls, { read: 0, write: 0 }, "denied callers never reach the queue");
  assert.deepEqual(other.q.snapshot(), before);
  deniedHandlers = other.h;

  // The admin address itself, before confirmation, is still denied: a confirmed e-mail is part of the gate.
  const unconfirmedEmail = `admin2-${randomUUID()}@isolated.local`;
  const unconfirmedAuth = await sessionUser(unconfirmedEmail, pw, false);
  const pending = qualityHandlers({ auth: unconfirmedAuth as never, queue: () => { throw new Error("QUEUE_TOUCHED"); }, deployedSha: () => SHA, env: { ...gateEnv, COMMAND_CENTER_ADMIN_EMAILS: unconfirmedEmail } });
  assert.equal((await pending.GET()).status, 403);

  const anonymous = qualityHandlers({ auth: async () => null, queue: () => { throw new Error("QUEUE_TOUCHED"); }, deployedSha: () => SHA, env: gateEnv });
  assert.equal((await anonymous.GET()).status, 401);

  // The page itself (page.tsx) renders the panel only when isCommandCenterAdmin(user) holds, else notFound().
  const admitted = isCommandCenterAdmin((await adminAuth()) as never, gateEnv);
  const otherAdmitted = isCommandCenterAdmin((await otherAuth()) as never, gateEnv);
  const pendingAdmitted = isCommandCenterAdmin((await unconfirmedAuth()) as never, { ...gateEnv, COMMAND_CENTER_ADMIN_EMAILS: unconfirmedEmail });
  assert.deepEqual({ admitted, otherAdmitted, pendingAdmitted }, { admitted: true, otherAdmitted: false, pendingAdmitted: false });
  pageGate = admitted && !otherAdmitted && !pendingAdmitted;

  recordEvidence("admin-api-readback", { adminReadable: true, noStore: true, nonAdminDenied: true, controlDeniedForNonAdmin: true, queueUntouchedOnDenial: true, unconfirmedDenied: true, anonymousDenied: true, deniedBodyExact: true, pageGate });
});

const ORIGIN = "http://127.0.0.1:3100", PAGE = `${ORIGIN}/dashboard/command-center/quality-loop`;
const PANEL_SOURCE = "src/app/dashboard/command-center/quality-loop/QualityLoopPanel.tsx";
let assets: Promise<{ js: string; css: string }> | null = null;
/** The real panel module bundled for the browser, and the app's globals.css compiled for the classes its source uses. */
function panelAssets() {
  return assets ??= (async () => {
    const out = await build({ stdin: { contents: `import { createElement } from "react"; import { createRoot } from "react-dom/client"; import { QualityLoopPanel } from "./${PANEL_SOURCE.replace(/\.tsx$/, "")}"; createRoot(document.getElementById("root")!).render(createElement(QualityLoopPanel));`, resolveDir: process.cwd(), loader: "tsx", sourcefile: "panel-entry.tsx" },
      bundle: true, write: false, format: "iife", platform: "browser", jsx: "automatic", tsconfig: "tsconfig.json", define: { "process.env.NODE_ENV": '"production"' },
      // Next's client modules read process.env.* at runtime, as the Next client bundle provides; nothing else is shimmed.
      banner: { js: 'var process={env:{NODE_ENV:"production"}};' }, logLevel: "silent" });
    const root = join(process.cwd(), "src/app");
    const compiler = await compile(readFileSync(join(root, "globals.css"), "utf8"), { base: root, onDependency: () => {} });
    const candidates = [...new Set(readFileSync(PANEL_SOURCE, "utf8").match(/[A-Za-z0-9_:/.\[\]%#-]+/g) ?? [])];
    return { js: out.outputFiles[0].text, css: compiler.build(candidates) };
  })();
}

/** Loads the page the way a browser does: HTML → panel bundle → the panel's own fetch, answered by the real handler. */
async function renderPanel(width: number, handlers: Handlers) {
  const { js, css } = await panelAssets();
  const pw = await import(process.env.PLAYWRIGHT_MODULE || "playwright") as unknown as { chromium: { launch(o: object): Promise<{ newPage(o: object): Promise<any>; close(): Promise<void> }> } };
  const browser = await pw.chromium.launch({ headless: true, executablePath: process.env.E2E_CHROME || undefined });
  const api: number[] = [];
  try {
    const page = await browser.newPage({ viewport: { width, height: 900 } });
    await page.route("**/*", async (r: { request(): { url(): string; method(): string }; fulfill(o: object): Promise<void>; abort(): Promise<void> }) => {
      const u = new URL(r.request().url());
      if (u.origin !== ORIGIN) return r.abort();
      if (u.pathname === "/dashboard/command-center/quality-loop") return r.fulfill({ status: 200, contentType: "text/html; charset=utf-8", body: `<!doctype html><html lang="es"><head><meta name="viewport" content="width=device-width, initial-scale=1"><style>${css}</style></head><body><div id="root"></div><script src="/panel.js"></script></body></html>` });
      if (u.pathname === "/panel.js") return r.fulfill({ status: 200, contentType: "text/javascript", body: js });
      if (u.pathname === "/api/command-center/quality-loop" && r.request().method() === "GET") { const res = await handlers.GET(); api.push(res.status); return r.fulfill({ status: res.status, contentType: "application/json", body: await res.text() }); }
      return r.abort(); // no other network at all
    });
    await page.goto(PAGE, { waitUntil: "domcontentloaded" });
    await page.getByRole("heading", { name: "AUTONOMOUS QUALITY LOOP", exact: true }).waitFor({ timeout: 15000 });
    await page.waitForFunction(() => { const s = document.querySelector('section[aria-label="Estado del motor"] article p'); const busy = document.querySelector('[aria-live="polite"]')?.textContent; return (!!s && s.textContent !== "Sin evidencia") || !!document.querySelector('[role="alert"]') || busy === "Sin lectura válida"; }, {}, { timeout: 15000 });
    const facts: { operational: boolean; alerts: number; overflow: number; background: string; display: string; columns: number } = await page.evaluate(() => {
      const status = document.querySelector('section[aria-label="Estado del motor"] article p');
      const grid = getComputedStyle(document.querySelector('section[aria-label="Estado del motor"]')!);
      return { operational: !!status && status.textContent !== "Sin evidencia", alerts: document.querySelectorAll('[role="alert"]').length,
        overflow: document.documentElement.scrollWidth - innerWidth, background: getComputedStyle(document.body).backgroundColor,
        display: grid.display, columns: grid.gridTemplateColumns.split(" ").filter(Boolean).length };
    });
    return { ...facts, api, cssBytes: css.length };
  } finally { await browser.close(); }
}

// Negative control: the same client path with a denied user must surface the error, so «no alert» can actually fail.
test("admin panel negative control: a denied API response shows the alert and no operational state", { skip }, async () => {
  assert.ok(deniedHandlers, "depends on the admin readback above");
  const denied = await renderPanel(390, deniedHandlers);
  assert.ok(denied.api.length >= 1 && denied.api.every(s => s === 403), `the panel fetched the real handler (${denied.api})`);
  assert.equal(denied.operational, false); assert.ok(denied.alerts >= 1, "the client shows the read error");
  deniedAlert = true;
});

for (const width of [390, 1440]) {
  test(`admin-panel-${width}: the real panel fetches the real admin response on the client and renders its operational state without overflow`, { skip }, async () => {
    assert.ok(adminHandlers && deniedAlert, "depends on the readback and on the negative control above");
    const f = await renderPanel(width, adminHandlers);
    const clientFetch = f.api.length >= 1 && f.api.every(s => s === 200);
    const appCssApplied = f.cssBytes > 0 && f.background === "rgb(8, 8, 12)"; // body { background: var(--color-canvas) } = #08080c
    // Only generated Tailwind utilities produce this: `grid sm:grid-cols-2 lg:grid-cols-4` on «Estado del motor».
    const utilityCss = f.display === "grid" && f.columns === (width >= 1024 ? 4 : 1);
    assert.deepEqual({ clientFetch, appCssApplied, utilityCss, operational: f.operational, alerts: f.alerts, overflow: f.overflow }, { clientFetch: true, appCssApplied: true, utilityCss: true, operational: true, alerts: 0, overflow: 0 });
    // Scope: the panel module itself, not the dashboard chrome (nav, dock) around it; the page gate is the same
    // isCommandCenterAdmin function page.tsx calls, not the page module's server wiring.
    recordEvidence(`admin-panel-${width}`, { realPanel: true, clientFetch, realAdminResponse: clientFetch, compiledAppCss: appCssApplied, utilityCss, heading: true, operationalState: f.operational, noAlert: f.alerts === 0, noHorizontalOverflow: f.overflow === 0, deniedShowsAlert: deniedAlert, pageGate });
  });
}
