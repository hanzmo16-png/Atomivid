import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  AUDIO_MIX_PROFILES,
  DEFAULT_DOCUMENTARY_MIX_PROFILE,
  resolveMixProfile,
} from "./audio-engineering";
import {
  buildFfmpegShotArgs,
  buildSwapAudioArgs,
  canUseFfmpegFastPath,
  computeHybridVideoBitrateBudget,
  groupRenderSegments,
  HYBRID_DEFAULT_XFADE_CHUNK_SIZE,
  HYBRID_TARGET_STORAGE_RATIO,
  mapSceneCameraToFfmpeg,
  partitionRenderScenes,
  planXfadeChunks,
  preAacTruePeakTarget,
  selectActiveSpeechWindows,
  selectComparablePauseWindows,
} from "./hybrid-render";
import {
  BRIAN_VOICE_REFERENCE,
  evaluateCreativeCommercialGate,
} from "./entertainment-mode";
import { LONG_FORM_OUTPUT_POLICY } from "./output-policy";
import type { LongFormShotScene } from "../../../../remotion/LongFormDoc";

const THIS_DIR = path.dirname(fileURLToPath(import.meta.url));

test("Perfil B (equilibrado) queda fijado como default comercial oficial", () => {
  assert.equal(DEFAULT_DOCUMENTARY_MIX_PROFILE, "equilibrado");
  assert.equal(resolveMixProfile().id, "equilibrado");
  assert.equal(resolveMixProfile(null).id, "equilibrado");
  assert.equal(resolveMixProfile().musicUnderVoiceDb, -21.0);
  assert.equal(resolveMixProfile().targetSeparationDbMin, 18);
  assert.equal(resolveMixProfile().targetSeparationDbMax, 24);
  assert.equal(resolveMixProfile().masterMaxTruePeakDbtp, -1.5);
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

test("groupRenderSegments agrupa tramos contiguos y fija escena 0 en Remotion cuando hay portada", () => {
  const scenes: LongFormShotScene[] = [
    { id: "s1", startSeconds: 0, endSeconds: 5, asset: { kind: "media", mediaType: "video", url: "file:///1.mp4" }, motion: "cut", provenance: "stock_illustrative" },
    { id: "s2", startSeconds: 5, endSeconds: 12, asset: { kind: "media", mediaType: "image", url: "file:///2.webp" }, motion: "ken_burns", provenance: "ai_recreation" },
    {
      id: "s3",
      startSeconds: 12,
      endSeconds: 17,
      asset: { kind: "graphic", graphic: { kind: "text", title: "1977", body: "Big Ear", isFixture: false } },
      motion: "cut",
      provenance: "data_graphic",
    },
    { id: "s4", startSeconds: 17, endSeconds: 24, asset: { kind: "media", mediaType: "video", url: "file:///4.mp4" }, motion: "cut", provenance: "stock_illustrative" },
  ];

  const noOpening = groupRenderSegments(scenes);
  assert.equal(noOpening.length, 3);
  assert.deepEqual(noOpening.map((g) => g.engine), ["ffmpeg", "remotion", "ffmpeg"]);
  assert.equal(noOpening[0].scenes.length, 2);
  assert.equal(noOpening[0].durationSeconds, 12);

  const withOpening = groupRenderSegments(scenes, { hasOpening: true });
  assert.equal(withOpening.length, 4);
  assert.deepEqual(withOpening.map((g) => g.engine), ["remotion", "ffmpeg", "remotion", "ffmpeg"]);
  assert.equal(withOpening[0].scenes[0].id, "s1");
});

test("planXfadeChunks acota decodificadores simultáneos para documentales de 250+ planos", () => {
  const chunks = planXfadeChunks(250, HYBRID_DEFAULT_XFADE_CHUNK_SIZE);
  assert.ok(chunks.length > 1);
  assert.equal(chunks[0].start, 0);
  assert.equal(chunks.at(-1)?.end, 250);
  for (const ch of chunks) {
    assert.ok(ch.end - ch.start <= HYBRID_DEFAULT_XFADE_CHUNK_SIZE);
    assert.ok(ch.end > ch.start);
  }
  assert.deepEqual(planXfadeChunks(0), []);
});

test("computeHybridVideoBitrateBudget respeta el techo de Storage de 900 MiB a 30 min", () => {
  const budget = computeHybridVideoBitrateBudget(1867.797);
  assert.equal(budget.ceilingBytes, LONG_FORM_OUTPUT_POLICY.demonstratedStorageMaxBytes);
  assert.ok(budget.maxVideoKbps > 1000 && budget.maxVideoKbps <= 5000);
  assert.equal(budget.bufferKbps, budget.maxVideoKbps * 2);
  // Peor caso sostenido (video + 192k audio) debe quedar bajo el techo de 900 MiB.
  const projectedMaxBytes = ((budget.maxVideoKbps + 192) * 1000 * 1867.797) / 8;
  assert.ok(projectedMaxBytes < budget.ceilingBytes, `projected ${projectedMaxBytes} must stay < ${budget.ceilingBytes}`);
});

test("buildFfmpegShotArgs fuerza 1920x1080, 30 fps, BT.709 rango TV, yuv420p, zoompan y maxrate", () => {
  const imgArgs = buildFfmpegShotArgs({
    sourcePath: "/tmp/hero.webp",
    outputPath: "/tmp/out.mp4",
    mediaType: "image",
    durationSeconds: 5,
    camera: mapSceneCameraToFfmpeg("push"),
    contrast: 1.06,
    saturation: 1.05,
    maxVideoKbps: 3600,
  });
  assert.ok(imgArgs.includes("bt709"));
  assert.ok(imgArgs.includes("tv"));
  assert.ok(imgArgs.includes("yuv420p"));
  assert.ok(imgArgs.includes("3600k"));
  assert.ok(imgArgs.includes("7200k"));
  assert.ok(imgArgs.includes("30000"));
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

test("evaluateCreativeCommercialGate reconcilia Perfil B (-21 dB, 18-24 dB sep, TP <= -1.5 dBTP)", () => {
  const base = {
    technicalPass: true,
    durationSeconds: 1867,
    trueMotionSeconds: 1300,
    presentationMotionSeconds: 540,
    staticSeconds: 20,
    cardSeconds: 7,
    openingTrueMotionSeconds: 25,
    openingDurationSeconds: 30,
    uniqueAssetCount: 230,
    totalVisualSceneCount: 260,
    openingNarration: "¿Y si la primera señal de una civilización ya estuviera aquí y nadie supiera leerla?",
    title: "¿Ya Nos Contactaron? La Señal Que Nadie Supo Leer",
    titleThumbnailHookAligned: true,
    curiosityEventCount: 38,
    scenesWithIntentCount: 250,
    totalSceneCount: 260,
    voiceId: BRIAN_VOICE_REFERENCE.voiceId,
    integratedLufs: -15.55,
    effectCueCount: 10,
    dramaticSilenceCount: 4,
    distinctMusicTrackCount: 12,
    ambienceCoverageShare: 0.92,
    measuredMusicGapDb: -28.0,
    unintendedSilenceSeconds: 0,
    mixProfile: "equilibrado" as const,
  };

  const approved = evaluateCreativeCommercialGate({
    ...base,
    truePeakDbtp: -1.93,
    effectiveMusicDbUnderVoice: -21.0,
    measuredVoiceOverMusicSeparationDb: 20.1,
    musicPauseJumpDb: 0.8,
  });
  assert.equal(approved.verdict, "APPROVED");
  assert.equal(approved.blockers.length, 0);

  // Frontera exacta de unicidad visual mínima (85 %): 220/260 = 84.6 % rechaza, 221/260 = 85.0 % aprueba.
  const rejectedUniqueness = evaluateCreativeCommercialGate({
    ...base,
    uniqueAssetCount: 220,
    truePeakDbtp: -1.93,
    effectiveMusicDbUnderVoice: -21.0,
    measuredVoiceOverMusicSeparationDb: 20.1,
    musicPauseJumpDb: 0.8,
  });
  assert.equal(rejectedUniqueness.verdict, "REJECTED_CREATIVE");
  assert.ok(rejectedUniqueness.blockers.some((b) => b.includes("85%")));

  const boundaryUniqueness = evaluateCreativeCommercialGate({
    ...base,
    uniqueAssetCount: 221,
    truePeakDbtp: -1.93,
    effectiveMusicDbUnderVoice: -21.0,
    measuredVoiceOverMusicSeparationDb: 20.1,
    musicPauseJumpDb: 0.8,
  });
  assert.equal(boundaryUniqueness.verdict, "APPROVED");
  assert.equal(boundaryUniqueness.blockers.length, 0);

  const rejectedTp = evaluateCreativeCommercialGate({
    ...base,
    truePeakDbtp: -1.2,
    effectiveMusicDbUnderVoice: -21.0,
    measuredVoiceOverMusicSeparationDb: 20.1,
    musicPauseJumpDb: 0.8,
  });
  assert.equal(rejectedTp.verdict, "REJECTED_CREATIVE");
  assert.ok(rejectedTp.blockers.some((b) => b.includes("-1.5 dBTP")));

  const rejectedSep = evaluateCreativeCommercialGate({
    ...base,
    truePeakDbtp: -1.9,
    effectiveMusicDbUnderVoice: -21.0,
    measuredVoiceOverMusicSeparationDb: 12.0,
    musicPauseJumpDb: 0.8,
  });
  assert.equal(rejectedSep.verdict, "REJECTED_CREATIVE");
  assert.ok(rejectedSep.blockers.some((b) => b.includes("Separación voz/música")));
});

test("produce.ts cablea efectivamente el ensamblador híbrido, Perfil B y planificador musical global", () => {
  const produceSrc = fs.readFileSync(path.join(THIS_DIR, "produce.ts"), "utf8");
  assert.ok(produceSrc.includes("renderHybridTimeline("));
  assert.ok(produceSrc.includes("buildNormalizedMusicBed("));
  assert.ok(produceSrc.includes("DEFAULT_DOCUMENTARY_MIX_PROFILE"));
  assert.ok(produceSrc.includes("resolveMixProfile(runtime.mixProfileId ?? DEFAULT_DOCUMENTARY_MIX_PROFILE)"));
  assert.ok(produceSrc.includes("planDocumentaryMusicTimeline("));
  assert.ok(produceSrc.includes("mixProfile: effectiveMixProfile.id"));
  assert.ok(produceSrc.includes("measuredVoiceOverMusicSeparationDb:"));
});

test("Fase 10: presupuesto dinámico apunta a ~800-830 MiB y sidechain Perfil B evita pumping", () => {
  assert.ok(HYBRID_TARGET_STORAGE_RATIO <= 0.9 && HYBRID_TARGET_STORAGE_RATIO >= 0.85);
  const budget = computeHybridVideoBitrateBudget(1867.797);
  const projectedMiB = (((budget.maxVideoKbps + 192) * 1000 * 1867.797) / 8) / (1024 * 1024);
  assert.ok(projectedMiB <= 830, `projected ${projectedMiB.toFixed(1)} MiB should leave strong headroom under 900 MiB`);

  const p = resolveMixProfile("equilibrado");
  assert.ok(p.sidechain.ratio <= 2.5, "ratio suave evita bombeo");
  assert.ok(p.sidechain.releaseMs >= 800, "release progresivo elimina saltos bruscos");
  assert.ok(p.sidechain.threshold >= 0.06, "umbral natural para narración de Brian");
});

test("Fase 10: ventanas de narración activa y selector unificado de 6 pausas válidas", () => {
  const gaps = [
    { startSeconds: 10, endSeconds: 10.4 }, // < 0.6s ignorado
    { startSeconds: 30, endSeconds: 31.2 }, // 1.2s válido
    { startSeconds: 60, endSeconds: 62.5 }, // excluido por silencio dramático
    { startSeconds: 100, endSeconds: 101.8 }, // 1.8s válido
  ];
  const dramatic = [{ startSeconds: 59.5, endSeconds: 63.0 }];
  const speech = selectActiveSpeechWindows(150, gaps, 8);
  assert.ok(speech.length >= 3);
  assert.equal(speech[0].startSeconds, 0);
  assert.equal(speech[0].endSeconds, 10);

  const pauses = selectComparablePauseWindows(gaps, dramatic, 6);
  assert.equal(pauses.length, 2);
  assert.equal(pauses[0].startSeconds, 100.12);
  assert.equal(pauses[0].endSeconds, 101.68);
  assert.equal(pauses[1].startSeconds, 30.12);
});
