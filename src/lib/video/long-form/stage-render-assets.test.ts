import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { stageRenderAssets } from "./local-asset-server";

test("stageRenderAssets downloads synthetic signed URLs once, rewrites all props to token-free loopback URLs, serves Range 206, and cleans up", async () => {
  const localDir = await fs.mkdtemp(path.join(os.tmpdir(), "atomivid-stage-src-"));
  const localWav = path.join(localDir, "sfx.wav");
  await fs.writeFile(localWav, Buffer.from("RIFF_SYNTH_WAV_DATA"));

  const synthJwt = "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiJzeW50aCJ9.SYNTH_STAGE_SIG";
  const voiceRemote = `https://example.invalid/storage/v1/object/sign/videos/voice.wav?token=${synthJwt}`;
  const musicRemote = `https://example.invalid/storage/v1/object/sign/videos/music.mp3?token=${synthJwt}`;
  const clipRemote = `https://example.invalid/storage/v1/object/sign/videos/clip.mp4?token=${synthJwt}`;
  const alreadyLocal = "http://127.0.0.1:41234/fixture.png";
  const fetches: string[] = [];

  const staged = await stageRenderAssets(
    {
      audioUrl: voiceRemote,
      soundCues: [
        { src: musicRemote, role: "music" },
        { src: musicRemote, role: "music" }, // duplicate URL — MUST be fetched only once even under Promise.all!
        { src: `file://${localWav}`, role: "effect" },
      ],
      scenes: [
        { asset: { kind: "media", mediaType: "video", url: clipRemote } },
        { asset: { kind: "media", mediaType: "image", url: alreadyLocal } },
        { asset: { kind: "card", text: "ignored" } },
      ],
    },
    {
      fetchImpl: async (url) => {
        const s = String(url);
        fetches.push(s);
        await new Promise((r) => setTimeout(r, 15));
        if (s.includes("voice.wav")) return new Response("VOICE_BYTES_0123456789", { status: 200, headers: { "content-type": "audio/wav" } });
        if (s.includes("music.mp3")) return new Response("MUSIC_BYTES_ABCDEF", { status: 200, headers: { "content-type": "audio/mpeg" } });
        return new Response("CLIP_BYTES_9876543210", { status: 200, headers: { "content-type": "video/mp4" } });
      },
    },
  );

  try {
    // Every remote URL was fetched EXACTLY ONCE (concurrent duplicate music URL deduplicated).
    assert.equal(fetches.length, 3);
    assert.equal(staged.stats.downloadedCount, 3);
    assert.equal(staged.stats.reusedCount, 1);
    assert.equal(staged.stats.localFileCount, 1);
    assert.equal(staged.stats.skippedLoopbackCount, 1);

    // Zero signed URLs, tokens, or remote hosts remain in Remotion inputProps.
    const serialized = JSON.stringify(staged.input);
    assert.ok(!serialized.includes("SYNTH_STAGE_SIG"), serialized);
    assert.ok(!serialized.includes("token="), serialized);
    assert.ok(!serialized.includes("example.invalid"), serialized);
    assert.ok(!serialized.includes("file://"), serialized);
    assert.ok(staged.input.audioUrl.startsWith("http://127.0.0.1:"));
    assert.equal(staged.input.soundCues?.[0].src, staged.input.soundCues?.[1].src);
    assert.equal(staged.input.scenes[1].asset.url, alreadyLocal);

    // Verify staged clip responds with HTTP 206 Partial Content for Chromium seeking.
    const rangeRes = await fetch(staged.input.scenes[0].asset.url!, { headers: { Range: "bytes=0-9" } });
    assert.equal(rangeRes.status, 206);
    assert.equal(await rangeRes.text(), "CLIP_BYTES");
  } finally {
    await staged.close();
    await fs.rm(localDir, { recursive: true, force: true });
  }
});

test("stageRenderAssets redacts synthetic signed URL tokens on HTTP download failure", async () => {
  const synthJwt = "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiJzeW50aCJ9.SYNTH_FAIL_SIG";
  await assert.rejects(
    () =>
      stageRenderAssets(
        {
          audioUrl: `https://example.invalid/storage/v1/object/sign/videos/voice.wav?token=${synthJwt}`,
          scenes: [],
        },
        {
          fetchImpl: async () => new Response("nope", { status: 403 }),
        },
      ),
    (err: unknown) =>
      err instanceof Error &&
      err.message.includes("HTTP 403") &&
      !err.message.includes("SYNTH_FAIL_SIG") &&
      err.message.includes("<redacted>"),
  );
});
