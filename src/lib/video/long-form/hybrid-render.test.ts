import { test } from "node:test";
import assert from "node:assert/strict";
import {
  AUDIO_MIX_PROFILES,
  DEFAULT_DOCUMENTARY_MIX_PROFILE,
  resolveMixProfile,
} from "./audio-engineering";
import {
  buildFfmpegShotArgs,
  buildSwapAudioArgs,
  canUseFfmpegFastPath,
  partitionRenderScenes,
  preAacTruePeakTarget,
} from "./hybrid-render";
import type { LongFormShotScene } from "../../../../remotion/LongFormDoc";

test("Perfil B (equilibrado) queda fijado como default comercial oficial", () => {
  assert.equal(DEFAULT_DOCUMENTARY_MIX_PROFILE, "equilibrado");
  assert.equal(resolveMixProfile().id, "equilibrado");
  assert.equal(resolveMixProfile(null).id, "equilibrado");
  assert.equal(resolveMixProfile().musicUnderVoiceDb, -21.0);
  assert.equal(resolveMixProfile("sobrio").id, AUDIO_MIX_PROFILES.sobrio.id);
  assert.equal(resolveMixProfile("inmersivo").id, AUDIO_MIX_PROFILES.inmersivo.id);
});

test("partitionRenderScenes enruta planos estándar a FFmpeg y composiciones complejas a Remotion", () => {
  const scenes: LongFormShotScene[] = [
    { id: "v1", startSeconds: 0, endSeconds: 5, asset: { kind: "media", mediaType: "video", url: "file:///a.mp4" }, motion: "cut", provenance: "stock_illustrative" },
    { id: "i1", startSeconds: 5, endSeconds: 10, asset: { kind: "media", mediaType: "image", url: "file:///b.webp" }, motion: "ken_burns", provenance: "ai_recreation" },
    {
      id: "doc1",
      startSeconds: 10,
      endSeconds: 15,
      asset: { kind: "media", mediaType: "image", url: "file:///c.png" },
      motion: "ken_burns",
      provenance: "archival_documentary",
      direction: { document: { regions: [{ label: "headline", x: 0.1, y: 0.1, w: 0.5, h: 0.2 }], sourceWidth: 1600, sourceHeight: 1200 } },
    },
    {
      id: "card1",
      startSeconds: 15,
      endSeconds: 20,
      asset: { kind: "graphic", graphic: { kind: "text", title: "1977", body: "Big Ear, Ohio", isFixture: false } },
      motion: "cut",
      provenance: "data_graphic",
    },
  ];
  assert.equal(canUseFfmpegFastPath(scenes[0]).ok, true);
  assert.equal(canUseFfmpegFastPath(scenes[1]).ok, true);
  assert.equal(canUseFfmpegFastPath(scenes[2]).ok, false);
  assert.equal(canUseFfmpegFastPath(scenes[3]).ok, false);

  const part = partitionRenderScenes(scenes);
  assert.equal(part.ffmpegScenes.length, 2);
  assert.equal(part.remotionScenes.length, 2);
  assert.equal(part.ffmpegShare, 0.5);
});

test("buildFfmpegShotArgs fuerza 1920x1080, 30 fps, BT.709, yuv420p y zoompan para imágenes", () => {
  const imgArgs = buildFfmpegShotArgs({
    sourcePath: "/tmp/hero.webp",
    outputPath: "/tmp/out.mp4",
    mediaType: "image",
    durationSeconds: 5,
    camera: "push",
    contrast: 1.06,
    saturation: 1.05,
  });
  assert.ok(imgArgs.includes("bt709"));
  assert.ok(imgArgs.includes("yuv420p"));
  const vf = imgArgs[imgArgs.indexOf("-vf") + 1];
  assert.match(vf, /zoompan=/);
  assert.match(vf, /s=1920x1080:fps=30/);
  assert.match(vf, /contrast=1\.060/);

  const vidArgs = buildFfmpegShotArgs({
    sourcePath: "/tmp/clip.mp4",
    outputPath: "/tmp/out-v.mp4",
    mediaType: "video",
    durationSeconds: 7.5,
    mediaStartSeconds: 1.5,
    preset: "superfast",
  });
  assert.ok(vidArgs.includes("superfast"));
  assert.ok(vidArgs.includes("1.500"));
  assert.ok(vidArgs.includes("-an"));
});

test("buildSwapAudioArgs preserva video sin re-codificar (-c:v copy) y soporta SRT opcional", () => {
  const args = buildSwapAudioArgs({
    sourceVideoPath: "/tmp/orig.mp4",
    newAudioPath: "/tmp/remix.m4a",
    outputVideoPath: "/tmp/out.mp4",
    subtitleSrtPath: "/tmp/subs.srt",
  });
  const cIdx = args.indexOf("-c:v");
  assert.ok(cIdx >= 0 && args[cIdx + 1] === "copy");
  assert.ok(args.includes("mov_text"));
  assert.ok(args.includes("+faststart"));
});

test("preAacTruePeakTarget aplica margen de seguridad para mantener post-AAC <= -1.5 dBTP", () => {
  assert.ok(preAacTruePeakTarget(-1.5) <= -2.2);
  assert.ok(preAacTruePeakTarget(-1.0) <= -2.2);
});
