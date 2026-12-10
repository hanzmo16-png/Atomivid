/**
 * El proxy de Next (antes middleware) corre en CADA ruta salvo estáticos. Los webhooks de Meta no llevan sesión y no
 * deben pasar por Supabase Auth. Sin variables de Supabase, updateSession lanza: si el webhook pasara por ahí, fallaría.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { NextRequest } from "next/server";
import { proxy } from "./proxy";

const SUPA = ["NEXT_PUBLIC_SUPABASE_URL", "NEXT_PUBLIC_SUPABASE_ANON_KEY", "SUPABASE_URL", "SUPABASE_ANON_KEY"];

test("proxy: /api/webhooks/* se deja pasar sin tocar Supabase Auth (GET de verificación y POST de estados)", async () => {
  const saved = SUPA.map(k => [k, process.env[k]] as const);
  for (const k of SUPA) delete process.env[k];
  try {
    for (const method of ["GET", "POST"]) {
      const res = await proxy(new NextRequest("https://atomicvid.app/api/webhooks/whatsapp?hub.mode=subscribe", { method }));
      assert.equal(res.headers.get("x-middleware-next"), "1", `${method} continúa a la ruta`);
      assert.equal(res.status, 200);
    }
    // Contraste: una ruta normal SÍ pasa por updateSession (aquí lanza por falta de variables).
    await assert.rejects(async () => proxy(new NextRequest("https://atomicvid.app/dashboard")));
  } finally {
    for (const [k, v] of saved) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
  }
});
