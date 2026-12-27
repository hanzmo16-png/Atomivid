import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { MUSIC_MANIFEST } from "@/lib/providers/music/manifest";
import {
  DEFAULT_DOCUMENTARY_MIX_PROFILE,
  auditPerceptualMix,
  resolveMixProfile,
} from "./audio-engineering";
import {
  DEFAULT_AMBIENCE_TRACK_ID,
  extractDramaticSilenceWindows,
  prepareHybridMixInputs,
  resolveAmbienceTrackEntry,
} from "./hybrid-audio-mix";
import { buildSwapAudioArgs } from "./hybrid-render";
import {
  evaluateStockVideoQuality,
  parseFreezedetectOutput,
} from "./stock-quality";

const THIS_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(THIS_DIR, "../../../..");

test("Fase 11 paridad: produce.ts y certificación comparten prepareHybridMixInputs()", async () => {
  const produceSrc = await fs.readFile(path.join(REPO_ROOT, "src/lib/video/long-form/produce.ts"), "utf8");
  const certSrc = await fs.readFile(path.join(REPO_ROOT, "scripts/v6-fase9-hybrid-cert.ts"), "utf8");
  assert.ok(produceSrc.includes("prepareHybridMixInputs("), "produce.ts debe usar prepareHybridMixInputs()");
  assert.ok(produceSrc.includes("DEFAULT_AMBIENCE_TRACK_ID"), "produce.ts debe garantizar la pista de ambiente por defecto");
  assert.ok(certSrc.includes("prepareHybridMixInputs("), "v6-fase9-hybrid-cert.ts debe usar prepareHybridMixInputs()");
  assert.ok(!certSrc.includes("ambience-bed.wav"), "la construcción manual de ambience-bed.wav no debe duplicarse en el cert");
  assert.ok(!produceSrc.includes("buildNormalizedMusicBed("), "produce.ts no debe llamar buildNormalizedMusicBed() por separado");
});

test("Fase 11 ambiente: resolveAmbienceTrackEntry prioriza elevenlabs-minimal-1 y cae a tono minimal", () => {
  const allIds = new Set(MUSIC_MANIFEST.map((t) => t.id));
  const picked = resolveAmbienceTrackEntry(allIds);
  assert.ok(picked, "debe encontrar una pista ambiental licenciada");
  assert.equal(picked.id, DEFAULT_AMBIENCE_TRACK_ID);

  const withoutDefault = new Set([...allIds].filter((id) => id !== DEFAULT_AMBIENCE_TRACK_ID));
  const fallback = resolveAmbienceTrackEntry(withoutDefault);
  if (fallback) {
    assert.ok(fallback.tones.includes("minimal"));
  }
  assert.equal(resolveAmbienceTrackEntry(new Set()), null);
});

test("Fase 11 silencios: extractDramaticSilenceWindows deduplica y ordena narrativa_silence", () => {
  const windows = extractDramaticSilenceWindows(
    [
      { startSeconds: 120, endSeconds: 122, kind: "narrative_silence", trackId: null, sourceStartSeconds: 0 },
      { startSeconds: 10, endSeconds: 20, kind: "music", trackId: "t1", sourceStartSeconds: 0 },
      { startSeconds: 40, endSeconds: 41.5, kind: "narrative_silence", trackId: null, sourceStartSeconds: 0 },
    ],
    [{ startSeconds: 40.01, endSeconds: 41.51 }, { startSeconds: 200, endSeconds: 201.5 }],
  );
  assert.equal(windows.length, 3);
  assert.equal(windows[0].startSeconds, 40);
  assert.equal(windows[1].startSeconds, 120);
  assert.equal(windows[2].startSeconds, 200);
});

test("Fase 11 prepareHybridMixInputs: inyecta ambiencePath y ventanas de silencio idénticas", async () => {
  const profile = resolveMixProfile(DEFAULT_DOCUMENTARY_MIX_PROFILE);
  const trackPathsById = new Map<string, string>([
    [DEFAULT_AMBIENCE_TRACK_ID, "/tmp/amb.mp3"],
    ["track-a", "/tmp/a.mp3"],
  ]);
  const res = await prepareHybridMixInputs({
    decisions: [
      { startSeconds: 0, endSeconds: 60, kind: "music", trackId: "track-a", sourceStartSeconds: 0 },
      { startSeconds: 60, endSeconds: 62, kind: "narrative_silence", trackId: null, sourceStartSeconds: 0 },
    ],
    trackPathsById,
    narrationPath: "/tmp/voice.wav",
    totalDurationSeconds: 120,
    profile,
    narrationGaps: [{ startSeconds: 60, endSeconds: 62 }],
    shortRepeatCount: 0,
    workDir: "/tmp/fase11-mix",
    buildMusicBed: async () => ({ normalizedTracks: 2, cueSegments: 2 }),
    buildAmbienceBed: async ({ outputWavPath }) => outputWavPath,
  });
  assert.equal(res.ambienceTrackId, DEFAULT_AMBIENCE_TRACK_ID);
  assert.equal(res.audioInputs.ambiencePath, "/tmp/fase11-mix/ambience-bed.wav");
  assert.equal(res.audioInputs.musicBedPath, "/tmp/fase11-mix/music-bed.wav");
  assert.equal(res.dramaticSilenceWindows.length, 1);
  assert.equal(res.audioInputs.shortRepeatCount, 0);
});

test("Fase 11 audio Perfil B: calibrado para separación real 18–24 dB (~20 dB) y pumping/fatiga bajos", () => {
  const profile = resolveMixProfile("equilibrado");
  assert.equal(profile.musicUnderVoiceDb, -22.5);
  assert.equal(profile.ambienceUnderVoiceDb, -26.0);
  assert.equal(profile.targetSeparationDbMin, 18);
  assert.equal(profile.targetSeparationDbMax, 24);
  assert.equal(profile.masterTargetLufs, -15.5);
  assert.equal(profile.masterMaxTruePeakDbtp, -1.5);

  const audit = auditPerceptualMix(
    {
      narrationMeanDb: -22.8,
      narrationLufs: null,
      musicUnderVoiceMeanDb: -42.6,
      musicInPauseMeanDb: -42.4,
      masterIntegratedLufs: -15.5,
      masterTruePeakDbtp: -1.7,
      masterLra: 5.5,
      shortRepeatCount: 0,
    },
    profile,
  );
  assert.equal(audit.passed, true);
  assert.equal(audit.voiceOverMusicSeparationDb, 19.8);
  assert.ok(audit.voiceOverMusicSeparationDb! >= 18 && audit.voiceOverMusicSeparationDb! <= 24);
  assert.equal(audit.pumpingRisk, "low");
  assert.equal(audit.fatigueRisk, "low");
});

test("Fase 11 stock quality: detecta congelados, duplicados, baja resolución, aspecto y respeta planos estáticos intencionales", () => {
  const parsed = parseFreezedetectOutput(
    "[freezedetect @ 0x1] lavfi.freezedetect.freeze_start: 1.25\n[freezedetect @ 0x1] lavfi.freezedetect.freeze_duration: 3.10\n",
  );
  assert.equal(parsed.length, 1);
  assert.equal(parsed[0].start, 1.25);
  assert.equal(parsed[0].duration, 3.1);

  const frozen = evaluateStockVideoQuality(
    { width: 1920, height: 1080, durationSeconds: 8, fps: 30, freezeIntervals: parsed, duplicateFrameRatio: 0.1, effectiveMotionScore: 0.05 },
    { minDurationSeconds: 4 },
  );
  assert.equal(frozen.ok, false);
  assert.ok(frozen.reasons.some((r) => r.includes("freezedetect")));

  const staticIntentional = evaluateStockVideoQuality(
    { width: 1920, height: 1080, durationSeconds: 8, fps: 30, freezeIntervals: parsed, duplicateFrameRatio: 0.9, effectiveMotionScore: 0.0005 },
    { minDurationSeconds: 4, intentAllowsStatic: true },
  );
  assert.equal(staticIntentional.ok, true);

  const badAspectAndRes = evaluateStockVideoQuality(
    { width: 720, height: 1280, durationSeconds: 2.5, fps: 30, freezeIntervals: [], duplicateFrameRatio: 0.6, effectiveMotionScore: 0.05 },
    { minDurationSeconds: 4 },
  );
  assert.equal(badAspectAndRes.ok, false);
  assert.ok(badAspectAndRes.reasons.some((r) => r.includes("resolución")));
  assert.ok(badAspectAndRes.reasons.some((r) => r.includes("aspecto")));
  assert.ok(badAspectAndRes.reasons.some((r) => r.includes("duración")));
  assert.ok(badAspectAndRes.reasons.some((r) => r.includes("duplicados")));
});

test("Fase 12 muxing: buildSwapAudioArgs acota la duración con -t o -shortest (evita estirar MP4 con audio largo)", () => {
  const withDur = buildSwapAudioArgs({
    sourceVideoPath: "/tmp/v.mp4",
    newAudioPath: "/tmp/a.m4a",
    outputVideoPath: "/tmp/out.mp4",
    durationSeconds: 10.5,
  });
  const tIdx = withDur.indexOf("-t");
  assert.ok(tIdx > 0, "debe incluir -t cuando durationSeconds está definido");
  assert.equal(withDur[tIdx + 1], "10.500");

  const withoutDur = buildSwapAudioArgs({
    sourceVideoPath: "/tmp/v.mp4",
    newAudioPath: "/tmp/a.m4a",
    outputVideoPath: "/tmp/out.mp4",
  });
  assert.ok(withoutDur.includes("-shortest"), "debe incluir -shortest cuando falta durationSeconds");
});
