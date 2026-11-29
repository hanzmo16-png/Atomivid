/**
 * Certificación D (orden t988u): «Cerrar sesión» es exclusivamente local.
 * Corre contra un GoTrue real aislado (scripts/mystery-shopper/isolated/auth-stack.sh), sin producción,
 * sin clientes, sin proveedores, USD 0. Si no hay entorno aislado, la prueba se SALTA (nunca PASS falso).
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { adminCreateConfirmedUser, anonKey, client, isolatedAuthEnv } from "./gotrue";
import { endThisDeviceSession } from "../../../src/lib/auth/sign-out";
import { recordEvidence } from "./evidence";

const env = isolatedAuthEnv();

test("cierre local: revoca solo la sesión actual y conserva las demás; el global (anterior) las revocaba todas", { skip: !env && "sin GoTrue aislado" }, async () => {
  const e = env!; const key = anonKey(e.secret);
  const email = `qa-logout-${randomUUID()}@isolated.local`, password = `pw-${randomUUID()}`;
  await adminCreateConfirmedUser(e, email, password);
  const deviceA = client(e.url, key), deviceB = client(e.url, key);
  const a = await deviceA.signInWithPassword({ email, password }); assert.ifError(a.error);
  const b = await deviceB.signInWithPassword({ email, password }); assert.ifError(b.error);
  assert.notEqual(a.data.session!.refresh_token, b.data.session!.refresh_token);

  // Exactamente el helper de producción (src/lib/auth/sign-out.ts) con el cliente auth real.
  const out = await endThisDeviceSession(deviceA as never);
  assert.equal(out.ok, true);
  const aRefresh = await client(e.url, key).refreshSession({ refresh_token: a.data.session!.refresh_token });
  assert.ok(aRefresh.error, "la sesión cerrada no debe poder renovarse");
  const bRefresh = await deviceB.refreshSession({ refresh_token: b.data.session!.refresh_token });
  assert.ifError(bRefresh.error);
  const bUser = await deviceB.getUser(bRefresh.data.session!.access_token);
  assert.equal(bUser.data.user?.email, email);

  // Control negativo: el comportamiento anterior (signOut() = global) sí invalidaba la otra sesión.
  const c = client(e.url, key), d = client(e.url, key);
  const cs = await c.signInWithPassword({ email, password }), ds = await d.signInWithPassword({ email, password });
  assert.ifError(cs.error); assert.ifError(ds.error);
  await c.signOut(); // alcance por defecto
  const dRefresh = await client(e.url, key).refreshSession({ refresh_token: ds.data.session!.refresh_token });
  assert.ok(dRefresh.error, "control: el global anterior revoca todas las sesiones");

  recordEvidence("logout-action", { scope: "local", revokedCurrent: true, otherSessionRefreshed: true, otherSessionUserVerified: true, negativeControlGlobalRevokedOthers: true });
});
