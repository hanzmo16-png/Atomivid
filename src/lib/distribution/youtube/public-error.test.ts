import test from "node:test";
import assert from "node:assert/strict";
import { OAuthConfigError } from "./oauth";
import { publicOAuthError } from "./public-error";

test("publicOAuthError conserva los mensajes propios de configuración", () => {
  assert.equal(publicOAuthError(new OAuthConfigError("OAuth state expired"), "connection failed"), "OAuth state expired");
});

test("publicOAuthError oculta el texto crudo de la base de datos", () => {
  const raw = new Error('duplicate key value violates unique constraint "youtube_channels_pkey"');
  assert.equal(publicOAuthError(raw, "connection failed"), "connection failed");
  assert.equal(publicOAuthError("boom", "connect failed"), "connect failed");
});
