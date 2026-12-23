import test from "node:test";
import assert from "node:assert/strict";
import { DeliverableUnverifiedError, verifyDeliverableMp4 } from "./deliverable-check";

const validProbe = (overrides: Partial<{
  duration: string;
  width: number;
  height: number;
  codec_name: string;
  avg_frame_rate: string;
  nb_frames: string;
  includeAudio: boolean;
}> = {}) => {
  const {
    duration = "30.04",
    width = 1080,
    height = 1920,
    codec_name = "h264",
    avg_frame_rate = "30/1",
    nb_frames = "900",
    includeAudio = true,
  } = overrides;
  const streams: Record<string, unknown>[] = [
    { codec_type: "video", codec_name, width, height, nb_frames, duration, avg_frame_rate, r_frame_rate: avg_frame_rate },
  ];
  if (includeAudio) streams.push({ codec_type: "audio", codec_name: "aac", duration });
  return JSON.stringify({ format: { duration }, streams });
};

const REEL_CONTRACT = {
  width: 1080,
  height: 1920,
  fps: 30,
  durationSeconds: 30,
  requireAudio: true,
  videoCodec: "h264",
};

test("verifyDeliverableMp4 accepts a compliant 1080x1920@30 H.264 Reel with audio and passing decode", async () => {
  let decoded = false;
  const res = await verifyDeliverableMp4("reel.mp4", {
    minSeconds: 15,
    probe: async () => validProbe(),
    expected: REEL_CONTRACT,
    decode: async () => { decoded = true; },
  });
  assert.equal(decoded, true);
  assert.equal(res.width, 1080);
  assert.equal(res.height, 1920);
  assert.equal(res.videoCodec, "h264");
  assert.equal(res.hasAudio, true);
});

test("verifyDeliverableMp4 rejects missing audio, wrong resolution, fps, codec, duration, and decode failures", async () => {
  const cases: { name: string; probe: string; decode?: () => Promise<void>; reason: string }[] = [
    { name: "missing audio", probe: validProbe({ includeAudio: false }), reason: "no audio stream" },
    { name: "wrong resolution", probe: validProbe({ width: 720, height: 1280 }), reason: "resolution mismatch" },
    { name: "wrong fps", probe: validProbe({ avg_frame_rate: "24/1" }), reason: "frame rate mismatch" },
    { name: "wrong codec", probe: validProbe({ codec_name: "hevc" }), reason: "codec mismatch" },
    { name: "duration drift > 0.25s", probe: validProbe({ duration: "29.40" }), reason: "duration mismatch" },
    {
      name: "black interval or decode error",
      probe: validProbe(),
      decode: async () => { throw new Error("black interval"); },
      reason: "full decode or black interval check failed",
    },
  ];
  for (const c of cases) {
    await assert.rejects(
      verifyDeliverableMp4("reel.mp4", {
        probe: async () => c.probe,
        expected: REEL_CONTRACT,
        decode: c.decode ?? (async () => {}),
      }),
      (err: unknown) => err instanceof DeliverableUnverifiedError && err.reason === c.reason,
      c.name,
    );
  }
});

test("verifyDeliverableMp4 rejects invalid delivery contracts", async () => {
  await assert.rejects(
    verifyDeliverableMp4("reel.mp4", {
      probe: async () => validProbe(),
      expected: { ...REEL_CONTRACT, fps: 0 },
      decode: async () => {},
    }),
    (err: unknown) => err instanceof DeliverableUnverifiedError && err.reason === "invalid delivery contract",
  );
});

test("verifyDeliverableMp4 remains backwards compatible without expected contract", async () => {
  const res = await verifyDeliverableMp4("avatar.mp4", {
    probe: async () => validProbe({ width: 720, height: 1280, includeAudio: false }),
  });
  assert.equal(res.width, 720);
  assert.equal(res.hasAudio, false);
});
