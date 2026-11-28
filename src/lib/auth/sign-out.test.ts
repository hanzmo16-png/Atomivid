import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DASHBOARD_SIGN_OUT_SCOPE, endThisDeviceSession } from "./sign-out";

test("el cierre de sesión del panel pide alcance local, nunca global", async () => {
  const calls: unknown[] = [];
  const r = await endThisDeviceSession({ signOut: async (o) => { calls.push(o); return { error: null }; } });
  assert.deepEqual(calls, [{ scope: "local" }]);
  assert.equal(DASHBOARD_SIGN_OUT_SCOPE, "local");
  assert.equal(r.ok, true);
});

test("un error del proveedor se informa sin lanzar (la salida continúa)", async () => {
  const r = await endThisDeviceSession({ signOut: async () => ({ error: new Error("network") }) });
  assert.equal(r.ok, false);
});

test("la Server Action del panel usa el helper local y no llama a signOut() sin alcance", () => {
  const src = readFileSync(new URL("../../app/auth/actions.ts", import.meta.url), "utf8");
  assert.match(src, /endThisDeviceSession\(supabase\.auth\)/);
  assert.doesNotMatch(src, /auth\.signOut\(\s*\)/);
  assert.doesNotMatch(src, /scope:\s*["']global["']/);
});

test("el restablecimiento de contraseña conserva el cierre global (fuera de este cambio)", () => {
  const src = readFileSync(new URL("../../app/reset-password/actions.ts", import.meta.url), "utf8");
  assert.match(src, /scope:\s*"global"/);
});
