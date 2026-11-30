/**
 * Real Next HTTP forms/actions, callback, SSR cookies and local GoTrue/Mailpit/PostgreSQL.
 * Next dev is used, so this does not certify production HTTPS/Secure cookies, delivery to
 * external mailboxes or the production deployment. A 400 is injected only in the fallback test.
 * Evidence is separate from auth-recovery-primitives and is not automatically credited to production.
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test, { before, after } from "node:test";
import { adminCreateConfirmedUser, anonKey, client, isolatedAuthEnv } from "./gotrue";
import { RECOVERY_COOKIE, RECOVERY_MESSAGE } from "../../../src/lib/auth/recovery";
import { recordEvidence } from "./evidence";
import { RECOVERY_SITE as SITE, startRecoveryApp } from "./recovery-app";

const auth = isolatedAuthEnv();
const skip = !auth && process.env.CI !== "true" && process.env.ISOLATED_REQUIRED !== "1" ? "entorno aislado no iniciado" : false;
let app: Awaited<ReturnType<typeof startRecoveryApp>>;
// CI installs the pinned Playwright version separately, as for the existing admin panel tests.
let browser: any;
before(async () => {
  if (skip) return;
  assert.ok(auth, "local GoTrue and Mailpit are required");
  app = await startRecoveryApp(auth);
  const pw = await import(process.env.PLAYWRIGHT_MODULE || "playwright");
  browser = await pw.chromium.launch({ headless: true, executablePath: process.env.E2E_CHROME || undefined });
}, { timeout: 180_000 });
after(async () => { try { await browser?.close(); } finally { await app?.stop(); } });

async function context() {
  const ctx = await browser.newContext();
  const allowed = new Set([SITE, auth!.url, app.supabase]);
  await ctx.route("**/*", (route: any) => allowed.has(new URL(route.request().url()).origin) ? route.continue() : route.abort());
  return ctx;
}
async function mailLink(email: string) {
  for (let i = 0; i < 50; i++) {
    const search = await fetch(`${auth!.mailpit}/api/v1/search?query=${encodeURIComponent(`to:"${email}"`)}`);
    const list = await search.json() as { messages?: { ID: string }[] };
    if (list.messages?.length) {
      const mail = await (await fetch(`${auth!.mailpit}/api/v1/message/${list.messages[0].ID}`)).json() as { Text: string; HTML: string };
      const link = (mail.Text + mail.HTML).match(/https?:\/\/[^\s"'<>]+\/verify\?[^\s"'<>]+/)?.[0]?.replace(/&amp;/g, "&");
      assert.ok(link, "local email contains a verification link");
      assert.equal(new URL(link).origin, auth!.url, "never follow an external email link");
      assert.equal(new URL(link).searchParams.get("type"), "recovery");
      return link;
    }
    await new Promise(resolve => setTimeout(resolve, 200));
  }
  throw new Error("LOCAL_RECOVERY_MAIL_MISSING");
}
async function requestReset(page: any, email: string) {
  await page.goto(`${SITE}/forgot-password`);
  await page.getByLabel("Correo de tu cuenta").fill(email);
  await page.getByRole("button", { name: "Enviar enlace de recuperación" }).click();
  await page.waitForURL(`${SITE}/forgot-password?sent=1`);
  assert.ok((await page.locator("body").innerText()).includes(RECOVERY_MESSAGE));
}
async function submitReset(page: any, password: string, confirmation = password) {
  await page.getByLabel("Nueva contraseña", { exact: true }).fill(password);
  await page.getByLabel("Repite la contraseña", { exact: true }).fill(confirmation);
  await page.getByRole("button", { name: "Guardar nueva contraseña" }).click();
}
const authCalls = (path: string) => app.calls.filter(call => call.startsWith(path)).length;

test("recovery app: real form, cooldown, PKCE callback, proof cookie, reset action and session revocation", { skip, timeout: 120_000 }, async () => {
  assert.ok(auth);
  const email = `app-${randomUUID()}@isolated.local`, oldPassword = `Old-${randomUUID()}`, password = `New-${randomUUID()}`;
  await adminCreateConfirmedUser(auth, email, oldPassword);
  const other = await client(auth.url, anonKey(auth.secret)).signInWithPassword({ email, password: oldPassword });
  assert.equal(other.error, null);
  const ctx = await context();
  try {
    const page = await ctx.newPage();
    await requestReset(page, email);
    const cooldown = (await ctx.cookies()).find((c: any) => c.name === "atomivid-recovery-cooldown");
    assert.ok(cooldown?.httpOnly && cooldown.path === "/forgot-password" && cooldown.sameSite === "Lax");
    const requests = authCalls("POST /auth/v1/recover");
    assert.ok(requests >= 1);
    await page.getByLabel("Correo de tu cuenta").fill(email);
    await page.getByRole("button", { name: "Enviar enlace de recuperación" }).click();
    await page.waitForURL((url: URL) => url.searchParams.has("error"));
    assert.match(new URL(page.url()).searchParams.get("error")!, /No se ha enviado otro enlace/);
    assert.equal(authCalls("POST /auth/v1/recover"), requests, "cooldown stops a second provider request");

    const link = await mailLink(email);
    await page.goto(link);
    assert.equal(new URL(page.url()).origin + new URL(page.url()).pathname, `${SITE}/reset-password`, "the real callback sends the browser to the reset page");
    await page.getByLabel("Nueva contraseña", { exact: true }).waitFor();
    const proof = (await ctx.cookies()).find((c: any) => c.name === RECOVERY_COOKIE);
    assert.ok(proof?.httpOnly && proof.path === "/" && proof.sameSite === "Lax");

    // Keep a valid session while corrupting the proof: a session alone must not unlock the page.
    await ctx.addCookies([{ ...proof, value: `${proof.value}broken` }]);
    await page.reload();
    assert.equal(await page.getByLabel("Nueva contraseña", { exact: true }).count(), 0);
    await ctx.addCookies([proof]);
    await page.reload();
    const writes = authCalls("PUT /auth/v1/user");
    // The action must re-check the proof even if the form was rendered while it was valid.
    await ctx.addCookies([{ ...proof, value: `${proof.value}broken` }]);
    await submitReset(page, password);
    await page.waitForURL((url: URL) => url.pathname === "/forgot-password" && url.searchParams.has("error"));
    assert.equal(authCalls("PUT /auth/v1/user"), writes, "a rendered form cannot bypass action authorization");
    assert.ok(!(await ctx.cookies()).some((c: any) => c.name === RECOVERY_COOKIE));
    await ctx.addCookies([proof]);
    await page.goto(`${SITE}/reset-password`);
    await submitReset(page, password, `${password}-mismatch`);
    await page.waitForURL((url: URL) => url.searchParams.has("error"));
    assert.match(new URL(page.url()).searchParams.get("error")!, /no coinciden/);
    assert.equal(authCalls("PUT /auth/v1/user"), writes, "invalid confirmation never changes the password");

    await submitReset(page, password);
    await page.waitForURL((url: URL) => url.pathname === "/login" && url.searchParams.has("message"));
    assert.equal(new URL(page.url()).searchParams.has("error"), false);
    assert.ok(! (await ctx.cookies()).some((c: any) => c.name === RECOVERY_COOKIE || /^sb-.*-auth-token(?:\.\d+)?$/.test(c.name)), "proof and session cookies deleted");
    assert.ok(authCalls("POST /auth/v1/logout?scope=global") >= 1);
    assert.ok((await client(auth.url, anonKey(auth.secret)).signInWithPassword({ email, password: oldPassword })).error);
    assert.equal((await client(auth.url, anonKey(auth.secret)).signInWithPassword({ email, password })).error, null);
    const refresh = await fetch(`${auth.url}/token?grant_type=refresh_token`, { method: "POST", headers: { "content-type": "application/json", apikey: anonKey(auth.secret) }, body: JSON.stringify({ refresh_token: other.data.session!.refresh_token }) });
    assert.ok([400, 401].includes(refresh.status), "another device can no longer refresh after reset and global signout");
    await page.goto(link);
    await page.waitForURL((url: URL) => url.pathname === "/forgot-password" && url.searchParams.has("error"));
    assert.ok(!(await ctx.cookies()).some((c: any) => c.name === RECOVERY_COOKIE), "reused link grants no proof");
    recordEvidence("auth-recovery-app", { realNextHttp: true, realServerActions: true, localGoTrue: true, cooldown: true, callback: true, proofCookie: true, tamperedProofDenied: true, actionRechecksProof: true, confirmationEnforced: true, cookiesCleared: true, passwordChanged: true, otherSessionRevoked: true, reusedLinkDenied: true, productionDeployment: false });
  } finally { await ctx.close(); }
});

test("recovery app: failed global signout leaves local cookies cleared and shows a truthful warning", { skip, timeout: 90_000 }, async () => {
  assert.ok(auth);
  const email = `fallback-${randomUUID()}@isolated.local`, password = `New-${randomUUID()}`;
  await adminCreateConfirmedUser(auth, email, `Old-${randomUUID()}`);
  const ctx = await context();
  try {
    const page = await ctx.newPage();
    await page.goto(`${SITE}/auth/callback?next=/reset-password`);
    await page.waitForURL((url: URL) => url.pathname === "/forgot-password" && url.searchParams.has("error"));
    assert.ok(!(await ctx.cookies()).some((c: any) => c.name === RECOVERY_COOKIE), "next alone grants no recovery proof");
    await requestReset(page, email);
    await page.goto(await mailLink(email));
    assert.equal(new URL(page.url()).origin + new URL(page.url()).pathname, `${SITE}/reset-password`, "the real callback sends the browser to the reset page");
    app.failGlobalLogout();
    await submitReset(page, password);
    await page.waitForURL((url: URL) => url.pathname === "/login" && url.searchParams.has("error"));
    assert.match(new URL(page.url()).searchParams.get("error")!, /No se pudo confirmar el cierre/);
    // Current auth-js clears its session on the global error; the local fallback may therefore need no HTTP call.
    assert.ok(!(await ctx.cookies()).some((c: any) => c.name === RECOVERY_COOKIE || /^sb-.*-auth-token(?:\.\d+)?$/.test(c.name)));
    assert.equal((await client(auth.url, anonKey(auth.secret)).signInWithPassword({ email, password })).error, null);
    recordEvidence("auth-recovery-app-fallback", { globalFailureInjected: true, localCookiesCleared: true, cookiesCleared: true, passwordChanged: true, warningDisplayed: true });
  } finally { await ctx.close(); }
});
