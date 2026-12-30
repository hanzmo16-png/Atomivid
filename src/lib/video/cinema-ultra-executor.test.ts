import test from "node:test";
import assert from "node:assert/strict";
import {
  buildCinemaUltraShotPlan,
  runCinemaUltraWithAdapters,
  type CinemaUltraClipResult,
} from "./cinema-ultra-executor";
import { assertProductionEngineRoute } from "./engine-router";

const FULL_ENV = {
  CINEMA_ULTRA_WORKER_ENABLED: "true",
  CINEMA_ULTRA_ALL_PRODUCTS_VERIFIED: "true",
  RUNWAY_API_KEY: "rw-test-placeholder",
  GEMINI_API_KEY: "gm-test-placeholder",
};

test("buildCinemaUltraShotPlan: paridad exacta V7 Reels (40s/$5.40), Long Form (120s hero) y Video Podcast (60s + presenterMinutes)", () => {
  const reels = buildCinemaUltraShotPlan({ product: "reels", durationSeconds: 30 });
  assert.equal(reels.totalAiVideoSeconds, 40);
  assert.equal(reels.veoSeconds, 20);
  assert.equal(reels.gen45Seconds, 20);
  assert.equal(reels.shots.length, 7);
  assert.equal(reels.estimatedVideoCostUsd, 5.4);
  assert.equal(reels.shots.filter((s) => s.audio).length, 3);

  const longForm = buildCinemaUltraShotPlan({ product: "long_form", durationSeconds: 1800 });
  assert.equal(longForm.totalAiVideoSeconds, 120);
  assert.equal(longForm.veoSeconds, 60);
  assert.equal(longForm.gen45Seconds, 60);
  assert.equal(longForm.estimatedVideoCostUsd, 16.2);
  assert.ok(longForm.shots.some((s) => s.slot === "opening_hook"));
  assert.ok(longForm.shots.some((s) => s.slot === "climax"));

  const podcast = buildCinemaUltraShotPlan({
    product: "video_podcast",
    durationSeconds: 1800,
    presenterMinutes: 7.5,
  });
  assert.equal(podcast.totalAiVideoSeconds, 60);
  assert.equal(podcast.veoSeconds, 30);
  assert.equal(podcast.gen45Seconds, 30);
  assert.equal(podcast.estimatedVideoCostUsd, 8.1);
  assert.equal(podcast.presenterMinutesPreserved, 7.5);
});

test("runCinemaUltraWithAdapters: ejecuta Veo+Runway, concilia costos y reutiliza caché sin doble cobro", async () => {
  const plan = buildCinemaUltraShotPlan({ product: "reels", durationSeconds: 30 });
  const route = assertProductionEngineRoute({
    product: "reels",
    profileId: "cinema_ultra",
    durationSeconds: 30,
    env: FULL_ENV,
  });
  const cache = new Map<string, CinemaUltraClipResult>();
  let veoCalls = 0;
  let runwayCalls = 0;

  const first = await runCinemaUltraWithAdapters({
    route,
    plan,
    hardCapUsd: 5.8,
    adapters: {
      loadCached: async (id) => cache.get(id) ?? null,
      saveCached: async (clip) => { cache.set(clip.id, clip); },
      generateVeo: async (shot) => {
        veoCalls += 1;
        return { assetUrl: `https://example.test/${shot.id}.mp4`, actualCostUsd: shot.estimatedCostUsd };
      },
      generateRunway: async (shot) => {
        runwayCalls += 1;
        return { assetUrl: `https://example.test/${shot.id}.mp4`, actualCostUsd: shot.estimatedCostUsd };
      },
    },
  });

  assert.equal(first.engineId, "reels_v7_t2v_hybrid");
  assert.equal(first.clipsGenerated, 7);
  assert.equal(first.clipsReusedFromCache, 0);
  assert.equal(veoCalls, 3);
  assert.equal(runwayCalls, 4);
  assert.equal(first.spentUsd, 5.4);
  assert.equal(first.reconciled, true);

  // Reintento / reanudación idempotente: 0 llamadas nuevas pagadas y gasto adicional $0.
  const second = await runCinemaUltraWithAdapters({
    route,
    plan,
    hardCapUsd: 5.8,
    adapters: {
      loadCached: async (id) => cache.get(id) ?? null,
      saveCached: async (clip) => { cache.set(clip.id, clip); },
      generateVeo: async () => { veoCalls += 1; throw new Error("No debe volver a llamar Veo"); },
      generateRunway: async () => { runwayCalls += 1; throw new Error("No debe volver a llamar Runway"); },
    },
  });
  assert.equal(second.clipsGenerated, 0);
  assert.equal(second.clipsReusedFromCache, 7);
  assert.equal(second.spentUsd, 0);
  assert.equal(veoCalls, 3);
  assert.equal(runwayCalls, 4);
});

test("runCinemaUltraWithAdapters: bloquea sobrecostos y cancelación ANTES de enviar la llamada pagada", async () => {
  const plan = buildCinemaUltraShotPlan({ product: "long_form", durationSeconds: 1800 });
  const route = assertProductionEngineRoute({
    product: "long_form",
    profileId: "cinema_ultra",
    durationSeconds: 1800,
    env: FULL_ENV,
  });

  // Tope insuficiente: rechaza antes de cualquier llamada.
  let paidCalls = 0;
  await assert.rejects(
    () =>
      runCinemaUltraWithAdapters({
        route,
        plan,
        hardCapUsd: 0.5,
        adapters: {
          generateVeo: async () => { paidCalls += 1; return { assetUrl: "x", actualCostUsd: 1 }; },
          generateRunway: async () => { paidCalls += 1; return { assetUrl: "y", actualCostUsd: 1 }; },
        },
      }),
    /CINEMA_ULTRA_BUDGET_CAP_EXCEEDED/,
  );
  assert.equal(paidCalls, 0);

  // Cancelación previa: aborta antes de llamar al proveedor.
  await assert.rejects(
    () =>
      runCinemaUltraWithAdapters({
        route,
        plan,
        hardCapUsd: 20,
        beforeNewPaidCall: async () => { throw new Error("ATTEMPT_CANCELLED"); },
        adapters: {
          generateVeo: async () => { paidCalls += 1; return { assetUrl: "x", actualCostUsd: 1 }; },
          generateRunway: async () => { paidCalls += 1; return { assetUrl: "y", actualCostUsd: 1 }; },
        },
      }),
    /ATTEMPT_CANCELLED/,
  );
  assert.equal(paidCalls, 0);

  // Rechaza usar un plan de Motion Studio dentro del ejecutor Cinema Ultra.
  const msRoute = assertProductionEngineRoute({ product: "reels", profileId: "motion_studio", env: {} });
  await assert.rejects(
    () =>
      runCinemaUltraWithAdapters({
        route: msRoute,
        plan: buildCinemaUltraShotPlan({ product: "reels", durationSeconds: 30 }),
        hardCapUsd: 10,
        adapters: {
          generateVeo: async () => ({ assetUrl: "x", actualCostUsd: 1 }),
          generateRunway: async () => ({ assetUrl: "y", actualCostUsd: 1 }),
        },
      }),
    /INVALID_ENGINE_PROFILE/,
  );
});
