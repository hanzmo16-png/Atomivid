import { test } from "node:test";
import assert from "node:assert/strict";
import { MUSIC_MANIFEST } from "../../providers/music/manifest";
import {
  DOCUMENTARY_EMOTIONS,
  acousticSimilarityScore,
  analyzeBeatEmotionLocal,
  detectSimilarTracks,
  enrichManifestTrack,
  planDocumentaryMusicTimeline,
  type ExtendedMusicTrackEntry,
} from "./music-intelligence";
import {
  AUDIO_MIX_PROFILES,
  auditPerceptualMix,
  build5BusFilterComplex,
  classifyNarrationPause,
  dbToLinear,
  linearToDb,
} from "./audio-engineering";

test("Fase 6A: define las 20 emociones documentales requeridas", () => {
  assert.equal(DOCUMENTARY_EMOTIONS.length, 20);
  for (const required of [
    "mystery",
    "curiosity",
    "suspense",
    "psychological_suspense",
    "threat",
    "scientific_tension",
    "discovery",
    "revelation",
    "awe",
    "grandeur",
    "epic",
    "melancholy",
    "reflection",
    "hope",
    "uncertainty",
    "contemplation",
    "calm",
    "resolution",
    "emotional_close",
    "narrative_silence",
  ] as const) {
    assert.ok(DOCUMENTARY_EMOTIONS.includes(required), `missing emotion ${required}`);
  }
});

test("Fase 6A: analizador semántico local NO convierte cualquier pregunta en suspenso", () => {
  const q = analyzeBeatEmotionLocal(
    { id: "b1", type: "setup", narration: "¿En qué año se planteó esta idea por primera vez?", startSeconds: 0, endSeconds: 60 },
    2,
    20,
  );
  assert.equal(q.emotion, "curiosity");

  const sci = analyzeBeatEmotionLocal(
    { id: "b2", type: "escalation", narration: "La medida de dispersión y la frecuencia de mil cuatrocientos veinte megahercios permitieron verificar la hipótesis.", startSeconds: 60, endSeconds: 120 },
    5,
    20,
  );
  assert.equal(sci.emotion, "scientific_tension");

  const close = analyzeBeatEmotionLocal(
    { id: "b20", type: "payoff", narration: "El cielo nocturno sigue esperando nuestra próxima escucha y nos recuerda nuestra pequeñez.", startSeconds: 1800, endSeconds: 1860 },
    19,
    20,
  );
  assert.equal(close.emotion, "emotional_close");
});

test("Fase 6A: detecta duplicados SHA-256 y similitud acústica ignorando nombres y sourceStartSeconds", () => {
  const base = enrichManifestTrack(MUSIC_MANIFEST[0], { sha256: "abc123", durationSeconds: 180 });
  const clone: ExtendedMusicTrackEntry = { ...base, id: "renamed-duplicate", title: "Completely Different Name", storagePath: "other.mp3" };
  assert.equal(acousticSimilarityScore(base, clone), 1);

  const pairs = detectSimilarTracks([base, clone], 0.9);
  assert.equal(pairs.length, 1);
  assert.match(pairs[0].reason, /sha256/);
});

test("Fase 6A: memoria global impone cooldown >= 8 min y prefiere descanso/ambiente ante catálogo pequeño", () => {
  const tinyCatalog = MUSIC_MANIFEST.filter((t) => ["elevenlabs-tension-1", "elevenlabs-cinematic-1", "elevenlabs-reflective-1"].includes(t.id))
    .map((t) => enrichManifestTrack(t, { durationSeconds: 120 }));
  const beats = Array.from({ length: 12 }, (_, i) => ({
    id: `b${i + 1}`,
    type: i === 0 ? "hook" : i === 11 ? "payoff" : "escalation",
    narration: i % 3 === 0 ? "El magnetar violento liberó una tormenta cataclísmica." : "Los datos de frecuencia se analizaron con calma.",
    startSeconds: i * 90,
    endSeconds: (i + 1) * 90,
  }));
  const plan = planDocumentaryMusicTimeline({
    beats,
    catalog: tinyCatalog,
    totalDurationSeconds: 1080,
    niche: "science_universe",
  });
  assert.equal(plan.diversity.cooldownViolations, 0, "never violate 8-min cooldown when preferRestOverRepeat=true");
  assert.ok(plan.diversity.ambienceRestSeconds > 0, "must fall back to ambience rest instead of repeating early");
  if (plan.diversity.minTrackReuseGapSeconds !== null) {
    assert.ok(plan.diversity.minTrackReuseGapSeconds >= 480);
  }
  assert.ok(plan.diversity.catalogGapToTarget > 0, "honestly reports gap toward 30-track target");
});

test("Fase 6B: perfiles A/B/C reducen música 4.5–8 dB respecto de Fase 5 (-15 dB) y mantienen TP <= -1.5 dBTP", () => {
  assert.equal(AUDIO_MIX_PROFILES.sobrio.musicUnderVoiceDb, -23.0);
  assert.equal(AUDIO_MIX_PROFILES.equilibrado.musicUnderVoiceDb, -21.0);
  assert.equal(AUDIO_MIX_PROFILES.inmersivo.musicUnderVoiceDb, -19.5);
  for (const p of Object.values(AUDIO_MIX_PROFILES)) {
    assert.ok(p.musicUnderVoiceDb <= -19.5 && p.musicUnderVoiceDb >= -24.0);
    assert.ok(p.masterMaxTruePeakDbtp <= -1.5);
    assert.ok(p.masterTargetLufs >= -16.0 && p.masterTargetLufs <= -14.0);
  }
  assert.ok(Math.abs(linearToDb(dbToLinear(-21)) + 21) < 0.2);
});

test("Fase 6B: clasificador de 6 pausas NUNCA eleva música en respiraciones ni pausas gramaticales", () => {
  const breath = classifyNarrationPause({ startSeconds: 10, endSeconds: 10.35, totalDurationSeconds: 1800 });
  assert.equal(breath.kind, "breath");
  assert.equal(breath.maxMusicLiftDb, 0);

  const gram = classifyNarrationPause({ startSeconds: 20, endSeconds: 20.72, totalDurationSeconds: 1800 });
  assert.equal(gram.kind, "grammatical_pause");
  assert.equal(gram.maxMusicLiftDb, 0);

  const dram = classifyNarrationPause({ startSeconds: 30, endSeconds: 31.4, totalDurationSeconds: 1800 });
  assert.equal(dram.kind, "dramatic_pause");
  assert.ok(dram.maxMusicLiftDb > 0 && dram.maxMusicLiftDb <= 2.5);

  const chap = classifyNarrationPause({ startSeconds: 120, endSeconds: 121.2, totalDurationSeconds: 1800, isChapterBoundary: true });
  assert.equal(chap.kind, "chapter_transition");

  const close = classifyNarrationPause({ startSeconds: 1798.2, endSeconds: 1800, totalDurationSeconds: 1800 });
  assert.equal(close.kind, "narrative_close");
});

test("Fase 6B: generador FFmpeg 5 buses incluye EQ vocal, sidechain sin pumping y limitador", () => {
  const graph = build5BusFilterComplex({
    profile: AUDIO_MIX_PROFILES.equilibrado,
    hasAmbience: true,
    hasSfx: true,
    durationSeconds: 90,
  });
  assert.match(graph.filterComplex, /equalizer=f=1200/);
  assert.match(graph.filterComplex, /equalizer=f=2800/);
  assert.match(graph.filterComplex, /sidechaincompress=/);
  assert.match(graph.filterComplex, /alimiter=/);
  assert.match(graph.filterComplex, /volume=-21dB/);
  assert.match(graph.filterComplex, /\[amb_bus\]/);
  assert.match(graph.filterComplex, /\[sfx_bus\]/);
});

test("Fase 6B: auditor perceptual rechaza teóricos sin stems, detecta pumping y valida mezclas reales limpias", () => {
  const unmeasured = auditPerceptualMix({
    narrationMeanDb: null,
    narrationLufs: null,
    musicUnderVoiceMeanDb: null,
    musicInPauseMeanDb: null,
    masterIntegratedLufs: -15.5,
    masterTruePeakDbtp: -1.8,
    masterLra: 4.5,
    shortRepeatCount: 0,
  }, AUDIO_MIX_PROFILES.equilibrado);
  assert.equal(unmeasured.passed, false);
  assert.equal(unmeasured.source, "partial_unverified");

  const badPumping = auditPerceptualMix({
    narrationMeanDb: -18.3,
    narrationLufs: -16.5,
    musicUnderVoiceMeanDb: -32.0,
    musicInPauseMeanDb: -22.0,
    masterIntegratedLufs: -15.8,
    masterTruePeakDbtp: -1.8,
    masterLra: 4.0,
    shortRepeatCount: 3,
  }, AUDIO_MIX_PROFILES.equilibrado);
  assert.equal(badPumping.passed, false);
  assert.equal(badPumping.pumpingRisk, "high");
  assert.equal(badPumping.fatigueRisk, "high");

  const clean = auditPerceptualMix({
    narrationMeanDb: -18.2,
    narrationLufs: -16.0,
    musicUnderVoiceMeanDb: -38.8,
    musicInPauseMeanDb: -36.2,
    masterIntegratedLufs: -15.6,
    masterTruePeakDbtp: -1.8,
    masterLra: 4.2,
    shortRepeatCount: 0,
  }, AUDIO_MIX_PROFILES.equilibrado);
  assert.equal(clean.passed, true);
  assert.equal(clean.pumpingRisk, "low");
  assert.equal(clean.fatigueRisk, "low");
  assert.equal(clean.voiceOverMusicSeparationDb, 20.6);
});
