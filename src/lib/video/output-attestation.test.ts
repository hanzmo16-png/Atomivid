import assert from "node:assert/strict";
import test from "node:test";
import { attestOutput, attestationPath } from "./output-attestation";

test("attestation records the exact sha256 and byte length of the uploaded buffer", () => {
  const a = attestOutput("u/r/final.mp4", Buffer.from("abc"), "video/mp4");
  assert.deepEqual(a, { version: 1, algorithm: "sha256", sha256: "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad", bytes: 3, contentType: "video/mp4", object: "u/r/final.mp4" });
  assert.equal(attestationPath("u/r/final.mp4"), "u/r/final.mp4.sha256.json");
});
test("any byte change changes the digest", () => {
  assert.notEqual(attestOutput("x", Buffer.from("abc"), "video/mp4").sha256, attestOutput("x", Buffer.from("abd"), "video/mp4").sha256);
});
