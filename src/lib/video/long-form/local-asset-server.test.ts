import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { startLocalAssetServer } from "./local-asset-server";

test("local asset server serves opaque token-free loopback URLs with Range 206 and confines paths", async () => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "atomivid-local-assets-"));
  const outsideDir = await fs.mkdtemp(path.join(os.tmpdir(), "atomivid-outside-"));
  const payload = Buffer.from("0123456789abcdefghijklmnopqrstuvwxyz");
  const sampleMp4 = path.join(tmp, "shot 13.mp4");
  const outsideFile = path.join(outsideDir, "secret.txt");
  const escapeLink = path.join(tmp, "escape.mp4");
  await fs.writeFile(sampleMp4, payload);
  await fs.writeFile(outsideFile, "do-not-serve");
  await fs.symlink(outsideFile, escapeLink);

  const srv = await startLocalAssetServer(tmp);
  try {
    assert.ok(srv.baseUrl.startsWith("http://127.0.0.1:"));
    const url = await srv.registerFile(sampleMp4);
    assert.ok(url.startsWith(`${srv.baseUrl}/a/`));
    assert.ok(!url.includes("?"), "opaque URL must not contain query strings");
    assert.ok(!/token=/i.test(url), "opaque URL must never carry tokens");

    // GET 200
    const res = await fetch(url);
    assert.equal(res.status, 200);
    assert.equal(res.headers.get("content-type"), "video/mp4");
    assert.equal(res.headers.get("accept-ranges"), "bytes");
    assert.equal(res.headers.get("cache-control"), "no-store");
    assert.equal(Buffer.from(await res.arrayBuffer()).toString(), payload.toString());

    // HEAD 200
    const head = await fetch(url, { method: "HEAD" });
    assert.equal(head.status, 200);
    assert.equal(head.headers.get("content-length"), String(payload.length));

    // Range 206 (explicit slice)
    const r1 = await fetch(url, { headers: { Range: "bytes=2-6" } });
    assert.equal(r1.status, 206);
    assert.equal(r1.headers.get("content-range"), `bytes 2-6/${payload.length}`);
    assert.equal(await r1.text(), "23456");

    // Suffix Range 206
    const r2 = await fetch(url, { headers: { Range: "bytes=-4" } });
    assert.equal(r2.status, 206);
    assert.equal(await r2.text(), "wxyz");

    // Out-of-bounds Range 416
    const r3 = await fetch(url, { headers: { Range: "bytes=999-1000" } });
    assert.equal(r3.status, 416);

    // Reject query strings, normalized/raw traversal, and unregistered routes
    assert.equal((await fetch(`${url}?token=SYNTHETIC`)).status, 400);
    assert.equal((await fetch(`${srv.baseUrl}/a/%2e%2e/secret.txt`)).status, 404);
    const http = await import("node:http");
    const rawStatus = await new Promise<number>((resolve, reject) => {
      const req = http.request({ host: "127.0.0.1", port: srv.port, path: "/a/%2e%2e/secret.txt", method: "GET" }, (res) => {
        res.resume();
        resolve(res.statusCode ?? 0);
      });
      req.on("error", reject);
      req.end();
    });
    assert.equal(rawStatus, 400);
    assert.equal((await fetch(`${srv.baseUrl}/unregistered.mp4`)).status, 404);

    // Reject escaping paths & symlinks at registration time
    await assert.rejects(() => srv.registerFile(outsideFile), /escapes assetsDir/);
    await assert.rejects(() => srv.registerFile(escapeLink), /escapes assetsDir/);
  } finally {
    await srv.close();
    await fs.rm(tmp, { recursive: true, force: true });
    await fs.rm(outsideDir, { recursive: true, force: true });
  }
});
