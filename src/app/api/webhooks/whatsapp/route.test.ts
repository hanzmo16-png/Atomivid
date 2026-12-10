/** Ruta Next.js del webhook de WhatsApp: inerte sin secretos; verifica suscripción y firma. Sin Supabase real. */
import { createHmac } from "node:crypto";
import { test } from "node:test";
import assert from "node:assert/strict";
import { GET, POST } from "./route";

const KEYS = ["WHATSAPP_VERIFY_TOKEN", "WHATSAPP_APP_SECRET", "WHATSAPP_PHONE_NUMBER_ID"];
async function withEnv(vars: Record<string, string>, fn: () => Promise<void>) {
  const orig = KEYS.map(k => [k, process.env[k]] as const);
  for (const k of KEYS) delete process.env[k];
  Object.assign(process.env, vars);
  try { await fn(); } finally { for (const [k, v] of orig) { if (v === undefined) delete process.env[k]; else process.env[k] = v; } }
}
const URL_ = "https://atomivid.example/api/webhooks/whatsapp";

test("ruta: sin secretos responde 404 a GET y POST (inerte hasta la activación)", async () => {
  await withEnv({}, async () => {
    assert.equal((await GET(new Request(`${URL_}?hub.mode=subscribe&hub.verify_token=x&hub.challenge=1`))).status, 404);
    assert.equal((await POST(new Request(URL_, { method: "POST", body: "{}" }))).status, 404);
  });
});

test("ruta: GET devuelve hub.challenge con el token correcto; POST con firma mala = 401; sin estados = 200 sin tocar la BD", async () => {
  await withEnv({ WHATSAPP_VERIFY_TOKEN: "vt-FAKE", WHATSAPP_APP_SECRET: "sec-FAKE", WHATSAPP_PHONE_NUMBER_ID: "1234567890" }, async () => {
    const g = await GET(new Request(`${URL_}?hub.mode=subscribe&hub.verify_token=vt-FAKE&hub.challenge=987654`));
    assert.equal(g.status, 200); assert.equal(await g.text(), "987654");
    assert.equal((await GET(new Request(`${URL_}?hub.mode=subscribe&hub.verify_token=otro&hub.challenge=1`))).status, 403);
    const body = JSON.stringify({ object: "whatsapp_business_account", entry: [] });
    assert.equal((await POST(new Request(URL_, { method: "POST", body, headers: { "x-hub-signature-256": "sha256=" + "0".repeat(64) } }))).status, 401);
    const sig = "sha256=" + createHmac("sha256", "sec-FAKE").update(body).digest("hex");
    const ok = await POST(new Request(URL_, { method: "POST", body, headers: { "x-hub-signature-256": sig } }));
    assert.equal(ok.status, 200); assert.deepEqual(await ok.json(), { received: 0, stored: 0, duplicates: 0, invalid: 0, applied: 0, ignored: 0, orphan: 0, conflict: 0, errors: 0 });
  });
});

test("codex#429-F1 (ruta): estado firmado sin poder guardar (Supabase no disponible) → 503 reintentable, nunca 200", async () => {
  const SB = ["NEXT_PUBLIC_SUPABASE_URL", "SUPABASE_SERVICE_ROLE_KEY", "SUPABASE_URL"];
  const saved = SB.map(k => [k, process.env[k]] as const);
  for (const k of SB) delete process.env[k];
  try {
    await withEnv({ WHATSAPP_APP_SECRET: "sec-FAKE", WHATSAPP_PHONE_NUMBER_ID: "1234567890" }, async () => {
      const body = JSON.stringify({ object: "whatsapp_business_account", entry: [{ id: "W", changes: [{ field: "messages", value: { metadata: { phone_number_id: "1234567890" }, statuses: [{ id: "wamid.ROUTE00001", status: "delivered", timestamp: "1765292400" }] } }] }] });
      const sig = "sha256=" + createHmac("sha256", "sec-FAKE").update(body).digest("hex");
      const r = await POST(new Request(URL_, { method: "POST", body, headers: { "x-hub-signature-256": sig } }));
      assert.equal(r.status, 503); assert.equal(await r.text(), "retry");
    });
  } finally { for (const [k, v] of saved) { if (v === undefined) delete process.env[k]; else process.env[k] = v; } }
});

test("codex#429-F6 (ruta): con secreto pero SIN WHATSAPP_PHONE_NUMBER_ID el POST firmado falla cerrado (404)", async () => {
  await withEnv({ WHATSAPP_APP_SECRET: "sec-FAKE" }, async () => {
    const body = JSON.stringify({ object: "whatsapp_business_account", entry: [] });
    const sig = "sha256=" + createHmac("sha256", "sec-FAKE").update(body).digest("hex");
    assert.equal((await POST(new Request(URL_, { method: "POST", body, headers: { "x-hub-signature-256": sig } }))).status, 404);
  });
});
