/** Cliente mínimo para el GoTrue AISLADO (127.0.0.1). Nunca apunta a producción. */
import { createHmac, randomUUID } from "node:crypto";
import { GoTrueClient } from "@supabase/auth-js";

export function isolatedAuthEnv() {
  const url = process.env.ISOLATED_AUTH_URL, secret = process.env.ISOLATED_JWT_SECRET;
  if (!url || !secret) return null;
  const u = new URL(url);
  if (!["127.0.0.1", "localhost"].includes(u.hostname)) throw new Error("ISOLATED_AUTH_MUST_BE_LOCAL");
  return { url: u.origin, secret, mailpit: process.env.ISOLATED_MAILPIT_URL ?? "http://127.0.0.1:54324" };
}
const b64 = (v: string | Buffer) => Buffer.from(v).toString("base64url");
/** JWT HS256 firmado con el secreto aleatorio del entorno aislado (no es un secreto productivo). */
export function signLocalJwt(secret: string, claims: Record<string, unknown>) {
  const h = b64(JSON.stringify({ alg: "HS256", typ: "JWT" }));
  const p = b64(JSON.stringify({ iat: Math.floor(Date.now() / 1000), exp: Math.floor(Date.now() / 1000) + 600, ...claims }));
  return `${h}.${p}.${b64(createHmac("sha256", secret).update(`${h}.${p}`).digest())}`;
}
export function client(url: string, apikey: string) {
  return new GoTrueClient({ url, headers: { apikey }, persistSession: false, autoRefreshToken: false, storageKey: `iso-${randomUUID()}` });
}
export async function adminCreateConfirmedUser(env: { url: string; secret: string }, email: string, password: string) {
  const service = signLocalJwt(env.secret, { role: "service_role" });
  const r = await fetch(`${env.url}/admin/users`, { method: "POST", headers: { authorization: `Bearer ${service}`, apikey: service, "content-type": "application/json" },
    body: JSON.stringify({ email, password, email_confirm: true }) });
  if (!r.ok) throw new Error(`ADMIN_CREATE_${r.status}`);
  return (await r.json()) as { id: string };
}
export const anonKey = (secret: string) => signLocalJwt(secret, { role: "anon" });
