import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { RUNWAY_MODEL_SPECS } from "@/lib/providers/video-gen/runway";
import {
  buildCinemaUltraShotPlan,
  buildShotIdempotencyKey,
  runCinemaUltraWithAdapters,
  splitDurationForModel,
  type CinemaUltraClipResult,
} from "./cinema-ultra-executor";
import { assertProductionEngineRoute } from "./engine-router";

const FULL_ENV = {
  CINEMA_ULTRA_WORKER_ENABLED: "true",
  CINEMA_ULTRA_ALL_PRODUCTS_VERIFIED: "true",
  RUNWAY_API_KEY: "rw-test-placeholder",
  GEMINI_API_KEY: "gm-test-placeholder",
};

test("splitDurationForModel: cada fragmento cumple estrictamente RUNWAY_MODEL_SPECS (Veo nunca usa 10s)", () => {
  for (const target of [4, 6, 8, 10, 12, 14, 20, 30, 60]) {
    const veoParts = splitDurationForModel("veo3.1_fast", target);
    assert.equal(veoParts.reduce((a, b) => a + b, 0), target);
    for (const d of veoParts) {
      assert.ok(RUNWAY_MODEL_SPECS["veo3.1_fast"].validDuration(d), `Veo inválido: ${d}s para ${target}s`);
      assert.notEqual(d, 10, "Veo 3.1 Fast jamás debe emitir tomas de 10s");
    }

    const g45Parts = splitDurationForModel("gen4.5", target);
    assert.equal(g45Parts.reduce((a, b) => a + b, 0), target);
    for (const d of g45Parts) {
      assert.ok(RUNWAY_MODEL_SPECS["gen4.5"].validDuration(d), `Gen-4.5 inválido: ${d}s para ${target}s`);
    }
  }
});

test("buildCinemaUltraShotPlan: distingue duración facturada vs editada y valida contra adaptador real", () => {
  const reels = buildCinemaUltraShotPlan({ product: "reels", durationSeconds: 30 });
  assert.equal(reels.totalBilledAiVideoSeconds, 40);
  assert.equal(reels.totalEditedAiVideoSeconds, 30);
  assert.equal(reels.veoSeconds, 20);
  assert.equal(reels.gen45Seconds, 20);
  assert.equal(reels.shots.length, 7);
  assert.equal(reels.estimatedVideoCostUsd, 5.4);
  assert.equal(reels.shots.filter((s) => s.audio).length, 3);

  const longForm = buildCinemaUltraShotPlan({ product: "long_form", durationSeconds: 1800 });
  assert.equal(longForm.totalBilledAiVideoSeconds, 120);
  assert.equal(longForm.veoSeconds, 60);
  assert.equal(longForm.gen45Seconds, 60);
  assert.equal(longForm.estimatedVideoCostUsd, 16.2);
  assert.ok(longForm.shots.some((s) => s.slot === "opening_hook"));
  assert.ok(longForm.shots.some((s) => s.slot === "climax"));
  for (const s of longForm.shots) {
    assert.ok(RUNWAY_MODEL_SPECS[s.model].validDuration(s.billedDurationSeconds));
  }

  const podcast = buildCinemaUltraShotPlan({
    product: "video_podcast",
    durationSeconds: 1800,
    presenterMinutes: 7.5,
  });
  assert.equal(podcast.totalBilledAiVideoSeconds, 60);
  assert.equal(podcast.veoSeconds, 30);
  assert.equal(podcast.gen45Seconds, 30);
  assert.equal(podcast.estimatedVideoCostUsd, 8.1);
  assert.equal(podcast.presenterMinutesPreserved, 7.5);
  for (const s of podcast.shots) {
    assert.ok(RUNWAY_MODEL_SPECS[s.model].validDuration(s.billedDurationSeconds));
  }
});

test("runCinemaUltraWithAdapters: idempotencia por clave completa, conciliación acumulada y recuperación de providerJobId", async () => {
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
    requestId: "req-v7",
    planId: "plan-1",
    attempt: 1,
    priorSpentUsd: 0.1,
    hardCapUsd: 5.8,
    adapters: {
      loadCached: async (k) => cache.get(k) ?? null,
      saveCached: async (clip) => { if (clip.idempotencyKey) cache.set(clip.idempotencyKey, clip); },
      generateVeo: async (shot) => {
        veoCalls += 1;
        return { assetUrl: `https://example.test/${shot.id}.mp4`, actualCostUsd: shot.estimatedCostUsd, providerJobId: `veo-${veoCalls}` };
      },
      generateRunway: async (shot) => {
        runwayCalls += 1;
        return { assetUrl: `https://example.test/${shot.id}.mp4`, actualCostUsd: shot.estimatedCostUsd, providerJobId: `rw-${runwayCalls}` };
      },
    },
  });

  assert.equal(first.clipsGenerated, 7);
  assert.equal(first.priorSpentUsd, 0.1);
  assert.equal(first.newSpentUsd, 5.4);
  assert.equal(first.spentUsd, 5.5);
  assert.equal(first.reconciled, true);

  // Reanudación con caché válida: 0 nuevas llamadas pagadas.
  const second = await runCinemaUltraWithAdapters({
    route,
    plan,
    requestId: "req-v7",
    planId: "plan-1",
    attempt: 1,
    priorSpentUsd: 5.5,
    hardCapUsd: 5.8,
    adapters: {
      loadCached: async (k) => cache.get(k) ?? null,
      generateVeo: async () => { throw new Error("No debe volver a llamar Veo"); },
      generateRunway: async () => { throw new Error("No debe volver a llamar Runway"); },
    },
  });
  assert.equal(second.clipsReusedFromCache, 7);
  assert.equal(second.newSpentUsd, 0);
  assert.equal(second.spentUsd, 5.5);

  // Recuperación de un trabajo en curso vía providerJobId sin volver a facturar.
  const shot0 = plan.shots[0];
  const key0 = buildShotIdempotencyKey({ requestId: "req-rec", planId: "plan-r", attempt: 1, shot: shot0 });
  let polled = "";
  const recCache = new Map<string, CinemaUltraClipResult>([
    [key0, {
      id: shot0.id,
      idempotencyKey: key0,
      requestId: "req-rec",
      planId: "plan-r",
      attempt: 1,
      model: shot0.model,
      billedDurationSeconds: shot0.billedDurationSeconds,
      status: "running",
      providerJobId: "job-in-flight-42",
      assetUrl: "",
      actualCostUsd: 0,
      cached: false,
    }],
  ]);
  const recovered = await runCinemaUltraWithAdapters({
    route,
    plan: { ...plan, shots: [shot0] },
    requestId: "req-rec",
    planId: "plan-r",
    attempt: 1,
    hardCapUsd: 2.0,
    adapters: {
      loadCached: async (k) => recCache.get(k) ?? null,
      pollExistingJob: async (jobId) => {
        polled = jobId;
        return { assetUrl: "https://example.test/recovered.mp4", actualCostUsd: 0 };
      },
      generateVeo: async () => { throw new Error("No debe reenviar trabajo en curso"); },
      generateRunway: async () => { throw new Error("No debe reenviar trabajo en curso"); },
    },
  });
  assert.equal(polled, "job-in-flight-42");
  assert.equal(recovered.clipsRecoveredFromProviderJob, 1);
  assert.equal(recovered.clipsGenerated, 0);
});

test("runCinemaUltraWithAdapters: rechaza caché incompatible, retiene estado incierto y bloquea sobrecostos acumulados", async () => {
  const plan = buildCinemaUltraShotPlan({ product: "reels", durationSeconds: 30 });
  const route = assertProductionEngineRoute({
    product: "reels",
    profileId: "cinema_ultra",
    durationSeconds: 30,
    env: FULL_ENV,
  });
  const shot0 = plan.shots[0];
  let paidCalls = 0;

  // 1. Caché incompatible (distinto modelo/plan).
  await assert.rejects(
    () =>
      runCinemaUltraWithAdapters({
        route,
        plan: { ...plan, shots: [shot0] },
        requestId: "req-1",
        planId: "plan-new",
        attempt: 1,
        hardCapUsd: 10,
        adapters: {
          loadCached: async () => ({
            id: shot0.id,
            requestId: "req-1",
            planId: "plan-old",
            model: "gen4.5",
            billedDurationSeconds: 5,
            status: "completed",
            assetUrl: "https://example.test/wrong.mp4",
            actualCostUsd: 0.6,
            cached: true,
          }),
          generateVeo: async () => { paidCalls += 1; return { assetUrl: "x", actualCostUsd: 1 }; },
          generateRunway: async () => { paidCalls += 1; return { assetUrl: "y", actualCostUsd: 1 }; },
        },
      }),
    /CACHE_IDENTITY_MISMATCH/,
  );
  assert.equal(paidCalls, 0);

  // 2. Estado incierto se retiene sin reenviar.
  await assert.rejects(
    () =>
      runCinemaUltraWithAdapters({
        route,
        plan: { ...plan, shots: [shot0] },
        requestId: "req-1",
        planId: "plan-1",
        attempt: 1,
        hardCapUsd: 10,
        adapters: {
          loadCached: async () => ({
            id: shot0.id,
            requestId: "req-1",
            planId: "plan-1",
            model: shot0.model,
            billedDurationSeconds: shot0.billedDurationSeconds,
            status: "uncertain",
            providerJobId: "job-uncertain-7",
            assetUrl: "",
            actualCostUsd: 0,
            cached: false,
          }),
          generateVeo: async () => { paidCalls += 1; return { assetUrl: "x", actualCostUsd: 1 }; },
          generateRunway: async () => { paidCalls += 1; return { assetUrl: "y", actualCostUsd: 1 }; },
        },
      }),
    /CINEMA_ULTRA_UNCERTAIN_CHARGE/,
  );
  assert.equal(paidCalls, 0);

  // 3. Tope acumulado (priorSpentUsd + shot0 > hardCapUsd) bloquea antes de llamar.
  await assert.rejects(
    () =>
      runCinemaUltraWithAdapters({
        route,
        plan: { ...plan, shots: [shot0] },
        priorSpentUsd: 5.0,
        hardCapUsd: 5.5,
        adapters: {
          generateVeo: async () => { paidCalls += 1; return { assetUrl: "x", actualCostUsd: 1.2 }; },
          generateRunway: async () => { paidCalls += 1; return { assetUrl: "y", actualCostUsd: 1 }; },
        },
      }),
    /CINEMA_ULTRA_BUDGET_CAP_EXCEEDED/,
  );
  assert.equal(paidCalls, 0);
});

test("proyecciones BD: run-job.ts y render/route.ts seleccionan production_quality_profile", () => {
  const runJob = readFileSync("src/lib/video/run-job.ts", "utf8");
  assert.match(runJob, /\.select\(\s*"[^"]*\bproduction_quality_profile\b[^"]*"/);
  const renderRoute = readFileSync("src/app/api/generate/[id]/render/route.ts", "utf8");
  assert.match(renderRoute, /\.select\("[^"]*\bproduction_quality_profile\b[^"]*"\)/);
  assert.match(renderRoute, /resolveProductionEngine\(/);
});
