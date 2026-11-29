/**
 * password-recovery — prueba AISLADA (#320, «recuperación» de la orden Commercial Readiness).
 * GoTrue + Mailpit + PostgreSQL locales (127.0.0.1). Sin clientes, datos productivos ni dinero.
 * Reproduce el flujo de src/app/forgot-password/actions.ts → /auth/callback → src/app/reset-password/actions.ts:
 * resetPasswordForEmail(redirectTo …/auth/callback?next=/reset-password) → correo → enlace → code PKCE →
 * exchangeCodeForSession con redirectType «recovery» → prueba HMAC real (src/lib/auth/recovery.ts) →
 * updateUser(password) → cierre global de sesiones → solo la contraseña nueva entra.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { randomUUID } from "node:crypto";
import { GoTrueClient } from "@supabase/auth-js";
import { adminCreateConfirmedUser, anonKey, isolatedAuthEnv } from "./gotrue";
import { recordEvidence } from "./evidence";
import { createRecoveryProof, validRecoveryProof, passwordError, RECOVERY_SECONDS } from "../../../src/lib/auth/recovery";

const env = isolatedAuthEnv();
const required = process.env.CI === "true" || process.env.ISOLATED_REQUIRED === "1";
const SITE = "http://127.0.0.1:3100";
// Clave de firma SOLO local: en producción es SUPABASE_SERVICE_ROLE_KEY, que esta prueba nunca lee.
const PROOF_KEY = `isolated-proof-${randomUUID()}`;

function memoryStorage() { const m = new Map<string, string>(); return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), removeItem: (k: string) => void m.delete(k) }; }
const client = (url: string, key: string, storage = memoryStorage()) => new GoTrueClient({ url, headers: { apikey: key }, flowType: "pkce", persistSession: true, autoRefreshToken: false, storage, storageKey: `iso-${randomUUID()}` });

async function mailsTo(mailpit: string, to: string) {
  return ((await (await fetch(`${mailpit}/api/v1/search?query=${encodeURIComponent(`to:"${to}"`)}`)).json()) as { messages?: { ID: string }[] }).messages ?? [];
}
async function waitForMail(mailpit: string, to: string) {
  for (let i = 0; i < 50; i++) {
    const list = await mailsTo(mailpit, to);
    if (list.length) return await (await fetch(`${mailpit}/api/v1/message/${list[0].ID}`)).json() as { Text: string; HTML: string; Subject: string };
    await new Promise(r => setTimeout(r, 200));
  }
  throw new Error("RECOVERY_MAIL_NOT_DELIVERED");
}

test("recuperación de contraseña: correo → enlace → prueba HMAC → contraseña nueva → sesiones anteriores cerradas (aislado)", { skip: !env && !required ? "entorno aislado no iniciado" : false }, async () => {
  assert.ok(env, "ISOLATED_AUTH_URL/ISOLATED_JWT_SECRET requeridos");
  const key = anonKey(env.secret);
  const email = `qa-${randomUUID()}@isolated.local`, oldPassword = `Iso-old-${randomUUID()}`, newPassword = `Iso-new-${randomUUID()}`;
  const user = await adminCreateConfirmedUser(env, email, oldPassword);

  // Otro dispositivo con sesión abierta ANTES del cambio: debe perderla al final.
  const other = client(env.url, key);
  const before = await other.signInWithPassword({ email, password: oldPassword });
  assert.equal(before.error, null);
  const otherRefresh = before.data.session!.refresh_token;

  // Sin enumeración: un correo inexistente responde igual (sin error) y no recibe correo.
  const ghost = `ghost-${randomUUID()}@isolated.local`;
  const ghostReq = await client(env.url, key).resetPasswordForEmail(ghost, { redirectTo: `${SITE}/auth/callback?next=/reset-password` });
  assert.equal(ghostReq.error, null, "un correo inexistente no revela que no existe");

  const storage = memoryStorage();
  const c = client(env.url, key, storage);
  const req = await c.resetPasswordForEmail(email, { redirectTo: `${SITE}/auth/callback?next=/reset-password` });
  assert.equal(req.error, null);

  const mail = await waitForMail(env.mailpit, email);
  const link = (mail.Text + mail.HTML).match(/https?:\/\/[^\s"'<>]+\/verify\?[^\s"'<>]+/)?.[0]?.replace(/&amp;/g, "&");
  assert.ok(link, "el correo contiene el enlace de recuperación");
  const verify = new URL(link);
  assert.equal(verify.searchParams.get("type"), "recovery");
  assert.equal(verify.searchParams.get("redirect_to"), `${SITE}/auth/callback?next=/reset-password`);

  const res = await fetch(link, { redirect: "manual" });
  assert.equal(res.status, 303);
  const back = new URL(res.headers.get("location")!);
  assert.equal(back.origin + back.pathname, `${SITE}/auth/callback`);
  assert.equal(back.searchParams.get("next"), "/reset-password", "el destino de la app se conserva");
  const code = back.searchParams.get("code");
  assert.ok(code, "PKCE: el callback recibe ?code=");

  // Lo que hace /auth/callback: solo un intercambio de tipo «recovery» firma la prueba.
  const { data: ex, error: exErr } = await c.exchangeCodeForSession(code!);
  assert.equal(exErr, null);
  assert.equal((ex as unknown as { redirectType?: string }).redirectType, "recovery", "el intercambio se identifica como recuperación");
  const session = ex.session!;
  const proof = createRecoveryProof(ex.user!.id, session.access_token, PROOF_KEY);
  assert.equal(validRecoveryProof(proof, user.id, session.access_token, PROOF_KEY), true);

  // Lo que comprueba /reset-password: una sesión normal (login) nunca sirve para cambiar la contraseña…
  assert.equal(validRecoveryProof(proof, user.id, before.data.session!.access_token, PROOF_KEY), false, "la prueba está atada a la sesión de recuperación");
  assert.equal(validRecoveryProof(undefined, user.id, before.data.session!.access_token, PROOF_KEY), false, "sin prueba no hay cambio");
  // …ni una prueba manipulada, firmada con otra clave o caducada.
  assert.equal(validRecoveryProof(proof.replace(/.$/, ch => (ch === "0" ? "1" : "0")), user.id, session.access_token, PROOF_KEY), false);
  assert.equal(validRecoveryProof(proof, user.id, session.access_token, `${PROOF_KEY}-otra`), false);
  assert.equal(validRecoveryProof(proof, user.id, session.access_token, PROOF_KEY, Date.now() + (RECOVERY_SECONDS + 1) * 1000), false);
  // Validación de contraseña real de la acción.
  assert.ok(passwordError("corta", "corta"), "rechaza contraseñas de menos de 12 caracteres");
  assert.ok(passwordError(newPassword, `${newPassword}x`), "rechaza confirmación distinta");
  assert.equal(passwordError(newPassword, newPassword), null);

  const upd = await c.updateUser({ password: newPassword });
  assert.equal(upd.error, null, "la sesión de recuperación cambia la contraseña");
  const out = await c.signOut({ scope: "global" });
  assert.equal(out.error, null);

  const reuse = await fetch(link, { redirect: "manual" });
  assert.ok(!new URL(reuse.headers.get("location") ?? `${SITE}/`).searchParams.get("code"), "el enlace de recuperación es de un solo uso");
  const replay = await client(env.url, key).exchangeCodeForSession(code!);
  assert.ok(replay.error, "el código ya canjeado no abre otra sesión");

  const refreshed = await fetch(`${env.url}/token?grant_type=refresh_token`, { method: "POST", headers: { apikey: key, "content-type": "application/json" }, body: JSON.stringify({ refresh_token: otherRefresh }) });
  assert.ok(refreshed.status >= 400 && refreshed.status < 500, `la sesión del otro dispositivo queda revocada (HTTP ${refreshed.status})`);

  const withOld = await client(env.url, key).signInWithPassword({ email, password: oldPassword });
  assert.ok(withOld.error, "la contraseña anterior ya no entra");
  const withNew = await client(env.url, key).signInWithPassword({ email, password: newPassword });
  assert.equal(withNew.error, null, "la contraseña nueva entra");

  assert.equal((await mailsTo(env.mailpit, ghost)).length, 0, "el correo inexistente no recibió nada");

  await recordEvidence("password-recovery", { subject: mail.Subject, mailDelivered: true, recoveryLinkType: true, nextPreserved: true, pkceCode: true,
    recoveryExchange: true, proofBoundToRecoverySession: true, plainSessionRejected: true, tamperedProofRejected: true, expiredProofRejected: true,
    passwordPolicyEnforced: true, passwordChanged: true, linkSingleUse: true, codeReplayRejected: true, otherSessionsRevoked: true,
    oldPasswordRejected: true, newPasswordAccepted: true, noAccountEnumeration: true });
});
