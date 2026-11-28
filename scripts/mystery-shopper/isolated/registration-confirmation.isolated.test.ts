/**
 * registration-confirmation — prueba AISLADA (orden t988u punto C, #320).
 * GoTrue + Mailpit + PostgreSQL locales (127.0.0.1). Sin clientes, datos productivos ni dinero.
 * Reproduce el flujo de src/app/register/actions.ts: signUp con emailRedirectTo → correo → enlace
 * de verificación → /auth/callback?code=… → exchangeCodeForSession (PKCE).
 */
import assert from "node:assert/strict";
import test from "node:test";
import { randomUUID } from "node:crypto";
import { GoTrueClient } from "@supabase/auth-js";
import { anonKey, isolatedAuthEnv } from "./gotrue";
import { recordEvidence } from "./evidence";

const env = isolatedAuthEnv();
const required = process.env.CI === "true" || process.env.ISOLATED_REQUIRED === "1";
const SITE = "http://127.0.0.1:3100";

function memoryStorage() { const m = new Map<string, string>(); return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), removeItem: (k: string) => void m.delete(k) }; }
const pkceClient = (url: string, key: string) => new GoTrueClient({ url, headers: { apikey: key }, flowType: "pkce", persistSession: true, autoRefreshToken: false, storage: memoryStorage(), storageKey: `iso-${randomUUID()}` });

async function waitForMail(mailpit: string, to: string) {
  for (let i = 0; i < 50; i++) {
    const list = await (await fetch(`${mailpit}/api/v1/search?query=${encodeURIComponent(`to:"${to}"`)}`)).json() as { messages?: { ID: string }[] };
    if (list.messages?.length) return await (await fetch(`${mailpit}/api/v1/message/${list.messages[0].ID}`)).json() as { Text: string; HTML: string; Subject: string };
    await new Promise(r => setTimeout(r, 200));
  }
  throw new Error("CONFIRMATION_MAIL_NOT_DELIVERED");
}

test("registro → correo de confirmación → enlace → sesión confirmada (aislado)", { skip: !env && !required ? "entorno aislado no iniciado" : false }, async () => {
  assert.ok(env, "ISOLATED_AUTH_URL/ISOLATED_JWT_SECRET requeridos");
  const key = anonKey(env.secret);
  const email = `qa-${randomUUID()}@isolated.local`, password = `Iso-${randomUUID()}`;
  const c = pkceClient(env.url, key);

  const { data: signed, error: signErr } = await c.signUp({ email, password, options: { emailRedirectTo: `${SITE}/auth/callback` } });
  assert.equal(signErr, null);
  assert.equal(signed.session, null, "sin confirmar no hay sesión");
  assert.equal(signed.user?.email_confirmed_at ?? null, null);

  const early = await pkceClient(env.url, key).signInWithPassword({ email, password });
  assert.ok(early.error, "el login antes de confirmar debe fallar");

  const mail = await waitForMail(env.mailpit, email);
  const link = (mail.Text + mail.HTML).match(/https?:\/\/[^\s"'<>]+\/verify\?[^\s"'<>]+/)?.[0]?.replace(/&amp;/g, "&");
  assert.ok(link, "el correo contiene el enlace de verificación");
  const verifyUrl = new URL(link);
  assert.equal(verifyUrl.searchParams.get("type"), "signup");
  assert.equal(verifyUrl.searchParams.get("redirect_to"), `${SITE}/auth/callback`);

  const res = await fetch(link, { redirect: "manual" });
  assert.equal(res.status, 303);
  const back = new URL(res.headers.get("location")!);
  assert.equal(back.origin + back.pathname, `${SITE}/auth/callback`);
  const code = back.searchParams.get("code");
  assert.ok(code, "PKCE: el callback recibe ?code=");

  const { data: ex, error: exErr } = await c.exchangeCodeForSession(code!);
  assert.equal(exErr, null);
  assert.ok(ex.session?.access_token);
  assert.ok(ex.user?.email_confirmed_at, "correo confirmado");

  const replay = await pkceClient(env.url, key).exchangeCodeForSession(code!);
  assert.ok(replay.error, "el código no se reutiliza desde otro dispositivo");
  const reuse = await fetch(link, { redirect: "manual" });
  assert.ok(!new URL(reuse.headers.get("location") ?? `${SITE}/`).searchParams.get("code"), "el enlace de verificación es de un solo uso");

  const later = await pkceClient(env.url, key).signInWithPassword({ email, password });
  assert.equal(later.error, null, "tras confirmar, el login funciona");

  await recordEvidence("registration-confirmation", { subject: mail.Subject, signupWithoutSession: true, loginBeforeConfirmRejected: true, mailDelivered: true,
    verifyType: "signup", callbackPath: "/auth/callback", pkceCode: true, emailConfirmed: true, codeReplayRejected: true, linkSingleUse: true, loginAfterConfirm: true });
});
