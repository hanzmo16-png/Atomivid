import assert from "node:assert/strict";
import test from "node:test";
import { auditCinemaUltraDirection, computeCompositionMetrics, type TimelineShotRecord } from "./cinema-ultra-direction";

test("rechaza Documental A original (8.92% movimiento, 25.5s por foto, 1 pista, audio nativo eliminado)", () => {
  const shots: TimelineShotRecord[] = [
    ...Array.from({ length: 12 }, (_, i) => ({
      id: `ai-${i}`,
      kind: "ai_video" as const,
      durationSeconds: 10,
      assetKey: `clips/${i}.mp4`,
      hasNativeAudio: i < 6,
    })),
    ...Array.from({ length: 48 }, (_, i) => ({
      id: `img-${i}`,
      kind: "still_image" as const,
      durationSeconds: 25.53,
      assetKey: `images/${i}.png`,
    })),
  ];

  const audit = auditCinemaUltraDirection({
    profile: "cinema_ultra",
    shots,
    uniqueMusicTracks: 1,
    nativeAudioClipsPreserved: 0,
  });

  assert.equal(audit.commercialApproved, false);
  assert.ok(audit.metrics.authenticMotionPct < 10);
  assert.ok(audit.issues.some((x) => x.startsWith("LOW_AUTHENTIC_MOTION")));
  assert.ok(audit.issues.some((x) => x.startsWith("STILL_HOLD_EXCEEDED")));
  assert.ok(audit.issues.some((x) => x.startsWith("MONOTONOUS_MUSIC")));
  assert.ok(audit.issues.some((x) => x.startsWith("NATIVE_VIDEO_AUDIO_STRIPPED")));
});

test("aprueba Cinema Ultra v2 con >= 70% movimiento real (IA + Pexels), fotos <= 7s, 4 pistas y audio Veo preservado", () => {
  const shots: TimelineShotRecord[] = [
    ...Array.from({ length: 12 }, (_, i) => ({
      id: `ai-${i}`,
      kind: "ai_video" as const,
      durationSeconds: 10,
      assetKey: `clips/${i}.mp4`,
      hasNativeAudio: i < 6,
    })),
    ...Array.from({ length: 180 }, (_, i) => ({
      id: `px-${i}`,
      kind: "stock_video" as const,
      durationSeconds: 5.5,
      assetKey: `pexels/${i}.mp4`,
    })),
    ...Array.from({ length: 48 }, (_, i) => ({
      id: `img-${i}`,
      kind: "still_image" as const,
      durationSeconds: 5.5,
      assetKey: `images/${i}.png`,
    })),
  ];

  const metrics = computeCompositionMetrics({
    shots,
    uniqueMusicTracks: 4,
    nativeAudioClipsPreserved: 6,
  });
  assert.ok(metrics.authenticMotionPct >= 75);
  assert.ok(metrics.aiVideoPct > 0);
  assert.ok(metrics.stockVideoPct > 65);
  assert.ok(metrics.maxStillHoldSeconds <= 7.0);

  const audit = auditCinemaUltraDirection({
    profile: "cinema_ultra",
    shots,
    uniqueMusicTracks: 4,
    nativeAudioClipsPreserved: 6,
  });
  assert.equal(audit.commercialApproved, true, audit.issues.join("; "));
  assert.deepEqual(audit.issues, []);
});

test("Motion Studio permite composición basada en imágenes con límite de 10s y 2+ pistas musicales", () => {
  const shots: TimelineShotRecord[] = Array.from({ length: 100 }, (_, i) => ({
    id: `img-${i}`,
    kind: "still_image" as const,
    durationSeconds: 8,
    assetKey: `images/${i}.png`,
  }));

  const audit = auditCinemaUltraDirection({
    profile: "motion_studio",
    shots,
    uniqueMusicTracks: 3,
    nativeAudioClipsPreserved: 0,
  });
  assert.equal(audit.commercialApproved, true, audit.issues.join("; "));
});
