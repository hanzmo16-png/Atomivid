/**
 * auth-recovery-primitives — prueba AISLADA (#320). GoTrue + Mailpit + PostgreSQL locales (127.0.0.1).
 * Sin clientes, datos productivos ni dinero.
 *
 * QUÉ ACREDITA: los primitivos de los que depende la recuperación de contraseña de la app, con servicios reales:
 *  - GoTrue: correo de recuperación, enlace `type=recovery` de un solo uso, código PKCE que el servidor rechaza al
 *    reutilizarlo, cambio de contraseña con la sesión de recuperación, otras sesiones revocadas después del cambio y
 *    del cierre global (no se aísla cuál de los dos causa la revocación), sin enumeración en la respuesta de GoTrue;
 *  - src/lib/auth/recovery.ts real: la prueba HMAC queda atada a la sesión de recuperación (una sesión normal, una
 *    prueba manipulada, firmada con otra clave o caducada se rechazan) y la política de contraseñas.
 * QUÉ NO ACREDITA (no se ejecutan aquí): las server actions de /forgot-password y /reset-password, la ruta
 * /auth/callback (rama recovery vs. ?next manual), las cookies y su borrado, el cooldown de 60 s ni el respaldo de
 * cierre local. Esos recorridos de la app siguen sin acreditar y no deben presentarse como cubiertos por este control.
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
const REDIRECT = `${SITE}/auth/callback?next=/reset-password`;
// Clave de firma SOLO local: en producción es SUPABASE_SERVICE_ROLE_KEY, que esta prueba nunca lee.
const PROOF_KEY = `isolated-proof-${randomUUID()}`;

function memoryStorage() { const m = new Map<string, string>(); return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), removeItem: (k: string) => void m.delete(k) }; }
function client(url: string, key: string) {
  const storage = memoryStorage(), storageKey = `iso-${randomUUID()}`;
  return { c: new GoTrueClient({ url, headers: { apikey: key }, flowType: "pkce", persistSession: true, autoRefreshToken: false, storage, storageKey }), storage, storageKey };
}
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
async function refresh(url: string, key: string, token: string) {
  const r = await fetch(`${url}/token?grant_type=refresh_token`, { method: "POST", headers: { apikey: key, "content-type": "application/json" }, body: JSON.stringify({ refresh_token: token }) });
  const body = await r.json().catch(() => ({})) as { refresh_token?: string; error_code?: string; access_token?: string };
  return { status: r.status, body };
}

test("primitivos de recuperación: GoTrue real + recovery.ts real (las acciones y la ruta de la app no se ejecutan aquí)", { skip: !env && !required ? "entorno aislado no iniciado" : false }, async () => {
  assert.ok(env, "ISOLATED_AUTH_URL/ISOLATED_JWT_SECRET requeridos");
  const key = anonKey(env.secret);
  const email = `qa-${randomUUID()}@isolated.local`, oldPassword = `Iso-old-${randomUUID()}`, newPassword = `Iso-new-${randomUUID()}`;
  const user = await adminCreateConfirmedUser(env, email, oldPassword);

  // Otro dispositivo con sesión abierta ANTES del cambio. Control positivo: su refresh funciona ahora (y rota el token).
  const before = await client(env.url, key).c.signInWithPassword({ email, password: oldPassword });
  assert.equal(before.error, null);
  const warm = await refresh(env.url, key, before.data.session!.refresh_token);
  assert.equal(warm.status, 200, "control positivo: la sesión del otro dispositivo es válida antes del cambio");
  const otherRefresh = warm.body.refresh_token!;
  assert.ok(otherRefresh);

  // Sin enumeración en la respuesta de GoTrue (la app solo muestra su mensaje genérico si GoTrue no da error).
  const ghost = `ghost-${randomUUID()}@isolated.local`;
  const ghostReq = await client(env.url, key).c.resetPasswordForEmail(ghost, { redirectTo: REDIRECT });
  assert.equal(ghostReq.error, null, "un correo inexistente no produce error distinguible");

  const { c, storage, storageKey } = client(env.url, key);
  assert.equal((await c.resetPasswordForEmail(email, { redirectTo: REDIRECT })).error, null);

  const mail = await waitForMail(env.mailpit, email); // control positivo de la búsqueda en Mailpit
  const link = (mail.Text + mail.HTML).match(/https?:\/\/[^\s"'<>]+\/verify\?[^\s"'<>]+/)?.[0]?.replace(/&amp;/g, "&");
  assert.ok(link, "el correo contiene el enlace de recuperación");
  const verify = new URL(link);
  assert.equal(verify.searchParams.get("type"), "recovery", "el SERVIDOR emite un enlace de tipo recovery");
  assert.equal(verify.searchParams.get("redirect_to"), REDIRECT);

  const res = await fetch(link, { redirect: "manual" });
  assert.equal(res.status, 303);
  const back = new URL(res.headers.get("location")!);
  assert.equal(back.origin + back.pathname, `${SITE}/auth/callback`);
  assert.equal(back.searchParams.get("next"), "/reset-password");
  const code = back.searchParams.get("code");
  assert.ok(code, "PKCE: el callback recibe ?code=");

  // Verifier original conservado para el replay contra el SERVIDOR (no un cliente vacío que falla en local).
  const rawVerifier = storage.getItem(`${storageKey}-code-verifier`);
  const verifier = (rawVerifier ? String(JSON.parse(rawVerifier)) : "").split("/")[0];
  assert.ok(verifier, "el cliente original guarda el PKCE code_verifier");

  const { data: ex, error: exErr } = await c.exchangeCodeForSession(code!);
  assert.equal(exErr, null);
  const session = ex.session!;
  assert.equal(ex.user!.id, user.id);

  // recovery.ts real: la prueba solo vale para ESTA sesión, sin manipular, con la clave correcta y sin caducar.
  const proof = createRecoveryProof(ex.user!.id, session.access_token, PROOF_KEY);
  assert.equal(validRecoveryProof(proof, user.id, session.access_token, PROOF_KEY), true);
  assert.equal(validRecoveryProof(proof, user.id, before.data.session!.access_token, PROOF_KEY), false, "una sesión normal no sirve");
  assert.equal(validRecoveryProof(undefined, user.id, session.access_token, PROOF_KEY), false, "sin prueba no hay cambio");
  assert.equal(validRecoveryProof(proof.replace(/.$/, ch => (ch === "0" ? "1" : "0")), user.id, session.access_token, PROOF_KEY), false);
  assert.equal(validRecoveryProof(proof, user.id, session.access_token, `${PROOF_KEY}-otra`), false);
  assert.equal(validRecoveryProof(proof, user.id, session.access_token, PROOF_KEY, Date.now() + (RECOVERY_SECONDS + 1) * 1000), false);
  assert.ok(passwordError("corta", "corta"));
  assert.ok(passwordError(newPassword, `${newPassword}x`));
  assert.equal(passwordError(newPassword, newPassword), null);

  // Replay del código con su MISMO verifier: el servidor lo rechaza por reutilización, no por verifier incorrecto.
  const replay = await fetch(`${env.url}/token?grant_type=pkce`, { method: "POST", headers: { apikey: key, "content-type": "application/json" }, body: JSON.stringify({ auth_code: code, code_verifier: verifier }) });
  const replayBody = await replay.json().catch(() => ({})) as { error_code?: string };
  assert.ok(replay.status >= 400 && replay.status < 500, `código ya canjeado rechazado por el servidor (HTTP ${replay.status})`);
  assert.equal(replayBody.error_code, "flow_state_not_found", "rechazado porque el flujo ya se consumió, no por el verifier");

  // El enlace ya usado vuelve al redirect con un error, nunca con otro code.
  const reuse = await fetch(link, { redirect: "manual" });
  assert.equal(reuse.status, 303, `reuso del enlace: HTTP ${reuse.status}`);
  const reused = new URL(reuse.headers.get("location")!);
  assert.equal(reused.origin + reused.pathname, `${SITE}/auth/callback`);
  assert.equal(reused.searchParams.get("code"), null, "el enlace no emite un segundo code");
  assert.match(reused.search + reused.hash, /error/, "el reuso se informa como error");

  assert.equal((await c.updateUser({ password: newPassword })).error, null, "la sesión de recuperación cambia la contraseña");
  assert.equal((await c.signOut({ scope: "global" })).error, null);

  const revoked = await refresh(env.url, key, otherRefresh);
  assert.ok(revoked.status === 400 || revoked.status === 401 || revoked.status === 403, `refresh del otro dispositivo rechazado (HTTP ${revoked.status})`);
  assert.ok(!revoked.body.access_token, "sin nueva sesión para el otro dispositivo");
  assert.ok(["refresh_token_not_found", "session_not_found"].includes(revoked.body.error_code ?? ""), `error específico de sesión: ${revoked.body.error_code}`);

  assert.ok((await client(env.url, key).c.signInWithPassword({ email, password: oldPassword })).error, "la contraseña anterior ya no entra");
  assert.equal((await client(env.url, key).c.signInWithPassword({ email, password: newPassword })).error, null, "la contraseña nueva entra");
  assert.equal((await mailsTo(env.mailpit, ghost)).length, 0, "el correo inexistente no recibió nada");
  console.log(`replay=${replay.status}/${replayBody.error_code ?? ""} reuse=${reused.search}${reused.hash.slice(0, 60)} revoked=${revoked.status}/${revoked.body.error_code}`);

  await recordEvidence("auth-recovery-primitives", { subject: mail.Subject, mailDelivered: true, recoveryLinkType: true, proofBoundToRecoverySession: true,
    plainSessionRejected: true, tamperedProofRejected: true, expiredProofRejected: true, passwordPolicyEnforced: true, passwordChanged: true,
    linkSingleUse: true, codeReplayRejected: true, otherSessionsRevoked: true, oldPasswordRejected: true, newPasswordAccepted: true,
    noAccountEnumeration: true });
});
