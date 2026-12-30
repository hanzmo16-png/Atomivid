import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  createValidatedReservation,
  assertQuoteMatchesReservation,
  settleReservation,
} from "@/lib/billing/credit-ledger";
import {
  estimateUniversalQuote,
  COMMERCIAL_VISUAL_PRODUCTS,
  QUALITY_PROFILE_IDS,
} from "./quality-profiles";
import {
  assertProductionEngineRoute,
  getClientProfileAvailability,
  resolveProductionEngine,
} from "./engine-router";
import { validatePodcastVideoRequest } from "@/lib/podcast/video-jobs";
import type { PodcastEpisode } from "@/lib/podcast/episode";

test("matriz de 7 flujos comerciales: 3 productos visuales x 2 perfiles + Audio Podcast aislado", () => {
  // Flujos 1–6: Reels, YouTube Long Form y Video Podcast en Motion Studio y Cinema Ultra.
  for (const product of COMMERCIAL_VISUAL_PRODUCTS) {
    const durationSeconds = product === "reels" ? 30 : 1800;
    const presenterMinutes = product === "video_podcast" ? 5 : 0;

    for (const profileId of QUALITY_PROFILE_IDS) {
      const quote = estimateUniversalQuote({ product, profileId, durationSeconds, presenterMinutes });
      const { reservation } = createValidatedReservation({
        product,
        requestId: `${product}-${profileId}`,
        userId: "owner-1",
        profileId,
        durationSeconds,
        presenterMinutes,
      });

      assertQuoteMatchesReservation(quote, reservation);
      assert.equal(reservation.profileId, profileId);
      assert.equal(reservation.product, product);
      assert.equal(reservation.status, "reserved");

      const settled = settleReservation(reservation, {
        status: "succeeded",
        actualCostUsd: quote.baseCostUsd,
      });
      assert.equal(settled.reconciled, true);
      assert.equal(settled.requiresManualReview, false);
    }

    // Separación estricta de créditos y costos entre perfiles.
    const ms = estimateUniversalQuote({ product, profileId: "motion_studio", durationSeconds, presenterMinutes });
    const cu = estimateUniversalQuote({ product, profileId: "cinema_ultra", durationSeconds, presenterMinutes });
    assert.ok(cu.proposedCredits > ms.proposedCredits, `${product}: Cinema Ultra debe costar más créditos que Motion Studio`);
    assert.ok(cu.aiVideoSecondsGenerated > 0, `${product}: Cinema Ultra debe incluir video IA real`);
    assert.equal(ms.aiVideoSecondsGenerated, 0, `${product}: Motion Studio no debe generar video IA`);
  }

  // Requisito explícito: Long Form Cinema Ultra 30 min = exactamente 120 s hero.
  const lf30 = estimateUniversalQuote({
    product: "long_form",
    profileId: "cinema_ultra",
    durationSeconds: 1800,
  });
  assert.equal(lf30.aiVideoSecondsGenerated, 120);

  // Flujo 7: Audio Podcast conserva su flujo exclusivamente sonoro (sin selector de calidad visual).
  const audioEntry = readFileSync("src/app/dashboard/podcast/NewEpisode.tsx", "utf8");
  assert.doesNotMatch(audioEntry, /QualityProfileSelector/, "Audio Podcast debe seguir exclusivamente sonoro");
});

test("interfaz comercial: no permite contratar capacidades no certificadas y mantiene vistas previas", () => {
  for (const product of COMMERCIAL_VISUAL_PRODUCTS) {
    const defaultAvail = getClientProfileAvailability(product);
    assert.equal(defaultAvail.motion_studio.selectable, true);
    assert.equal(defaultAvail.cinema_ultra.selectable, false);
    assert.ok(defaultAvail.cinema_ultra.reason?.es);
    assert.ok(defaultAvail.cinema_ultra.reason?.en);
  }

  // Solo Reels se habilita cuando cinemaUltraEnabled=true.
  const reelsEnabled = getClientProfileAvailability("reels", { cinemaUltraEnabled: true });
  assert.equal(reelsEnabled.cinema_ultra.selectable, true);
  assert.equal(
    getClientProfileAvailability("long_form", { cinemaUltraEnabled: true }).cinema_ultra.selectable,
    false,
  );
  assert.equal(
    getClientProfileAvailability("video_podcast", { cinemaUltraEnabled: true }).cinema_ultra.selectable,
    false,
  );

  // Long Form y Video Podcast requieren bandera explícita multi-producto verificada.
  assert.equal(
    getClientProfileAvailability("long_form", {
      cinemaUltraEnabled: true,
      cinemaUltraAllProductsVerified: true,
    }).cinema_ultra.selectable,
    true,
  );

  const selectorSrc = readFileSync("src/components/video/QualityProfileSelector.tsx", "utf8");
  assert.match(selectorSrc, /getClientProfileAvailability/);
  assert.match(selectorSrc, /disabled=\{!profAvail\.selectable\}/);
});

test("engine-router: enruta Motion Studio y falla cerrado en Cinema Ultra sin degradar", () => {
  // Motion Studio funciona en los 3 productos sin flags ni claves de T2V.
  for (const product of COMMERCIAL_VISUAL_PRODUCTS) {
    const r = resolveProductionEngine({ product, profileId: "motion_studio", env: {} });
    assert.equal(r.ok, true);
    if (r.ok) {
      assert.equal(r.requiresGenerativeVideo, false);
      assert.equal(r.plannedAiVideoSeconds, 0);
    }
  }

  // Perfil inválido rechazado con HTTP 400.
  const invalid = resolveProductionEngine({ product: "reels", profileId: "ultra_fake", env: {} });
  assert.equal(invalid.ok, false);
  if (!invalid.ok) {
    assert.equal(invalid.code, "INVALID_QUALITY_PROFILE");
    assert.equal(invalid.httpStatus, 400);
  }

  // Cinema Ultra con worker deshabilitado → bloqueado antes de gastar (jamás degrada a Motion Studio).
  for (const product of COMMERCIAL_VISUAL_PRODUCTS) {
    const blocked = resolveProductionEngine({ product, profileId: "cinema_ultra", env: {} });
    assert.equal(blocked.ok, false);
    if (!blocked.ok) {
      assert.equal(blocked.code, "CINEMA_ULTRA_WORKER_NOT_ENABLED");
      assert.equal(blocked.httpStatus, 409);
      assert.match(blocked.message, /Nunca se degrada silenciosamente/);
    }
  }

  // Cinema Ultra con flag ON pero sin clave de Runway → bloqueado.
  const missingProvider = resolveProductionEngine({
    product: "reels",
    profileId: "cinema_ultra",
    env: { CINEMA_ULTRA_WORKER_ENABLED: "true" },
  });
  assert.equal(missingProvider.ok, false);
  if (!missingProvider.ok) {
    assert.equal(missingProvider.code, "CINEMA_ULTRA_PROVIDER_MISSING");
  }

  // Cinema Ultra para Reels con flag ON + Runway key → motor V7 T2V híbrido real.
  const reelsOk = assertProductionEngineRoute({
    product: "reels",
    profileId: "cinema_ultra",
    durationSeconds: 30,
    env: { CINEMA_ULTRA_WORKER_ENABLED: "true", RUNWAY_API_KEY: "rw-test-placeholder" },
  });
  assert.equal(reelsOk.engineId, "reels_v7_t2v_hybrid");
  assert.equal(reelsOk.requiresGenerativeVideo, true);
  assert.equal(reelsOk.plannedAiVideoSeconds, 40);

  // Long Form y Video Podcast fallan cerrado hasta verificar sus runners Cinema Ultra.
  for (const product of ["long_form", "video_podcast"] as const) {
    const unverified = resolveProductionEngine({
      product,
      profileId: "cinema_ultra",
      env: { CINEMA_ULTRA_WORKER_ENABLED: "true", RUNWAY_API_KEY: "rw-test-placeholder" },
    });
    assert.equal(unverified.ok, false);
    if (!unverified.ok) {
      assert.equal(unverified.code, "CINEMA_ULTRA_ENGINE_UNVERIFIED");
    }
  }

  // Con flag explícito de certificación multi-producto, Long Form 30 min = 120 s hero y Video Podcast 30 min = 60 s.
  const lfOk = resolveProductionEngine({
    product: "long_form",
    profileId: "cinema_ultra",
    durationSeconds: 1800,
    env: {
      CINEMA_ULTRA_WORKER_ENABLED: "true",
      CINEMA_ULTRA_ALL_PRODUCTS_VERIFIED: "true",
      RUNWAY_API_KEY: "rw-test-placeholder",
    },
  });
  assert.equal(lfOk.ok, true);
  if (lfOk.ok) {
    assert.equal(lfOk.engineId, "long_form_v6_cinema_ultra");
    assert.equal(lfOk.plannedAiVideoSeconds, 120);
  }
  const podOk = resolveProductionEngine({
    product: "video_podcast",
    profileId: "cinema_ultra",
    durationSeconds: 1800,
    env: {
      CINEMA_ULTRA_WORKER_ENABLED: "true",
      CINEMA_ULTRA_ALL_PRODUCTS_VERIFIED: "true",
      RUNWAY_API_KEY: "rw-test-placeholder",
    },
  });
  assert.equal(podOk.ok, true);
  if (podOk.ok) {
    assert.equal(podOk.engineId, "podcast_avatar_broll_cinema");
    assert.equal(podOk.plannedAiVideoSeconds, 60);
  }
});

test("worker run-job.ts: enruta, registra motor observable y bloquea antes de reserveJobSupply", () => {
  const runJob = readFileSync("src/lib/video/run-job.ts", "utf8");
  const guardIdx = runJob.indexOf("assertProductionEngineRoute");
  const logIdx = runJob.indexOf("[atomivid:engine]");
  const reserveIdx = runJob.indexOf("await reserveJobSupply");
  assert.ok(guardIdx > 0, "run-job.ts debe invocar assertProductionEngineRoute");
  assert.ok(logIdx > guardIdx, "run-job.ts debe emitir traza observable del motor efectivo");
  assert.ok(reserveIdx > guardIdx, "assertProductionEngineRoute debe ejecutarse ANTES de reserveJobSupply");
});

test("Long Form: quality_profile viaja en JSON y multipart, incluye heroVideoSecondsPlanned y valida antes de confirmar", () => {
  const ui = readFileSync("src/app/dashboard/long-form/configure/[id]/ConfigureProduction.tsx", "utf8");
  assert.match(ui, /body\.set\("quality_profile",\s*qualityProfile\)/, "multipart debe incluir quality_profile");
  assert.match(ui, /quality_profile:\s*qualityProfile/, "JSON debe incluir quality_profile");

  const route = readFileSync("src/app/api/generate/[id]/confirm-production/route.ts", "utf8");
  assert.match(route, /form\.get\("quality_profile"\)/, "API multipart debe leer quality_profile");
  assert.match(route, /body\?\.quality_profile/, "API JSON debe leer quality_profile");

  const server = readFileSync("src/lib/video/long-form/confirm-production.ts", "utf8");
  assert.match(server, /resolveProductionEngine\(/);
  assert.match(server, /engineId:\s*engineRoute\.engineId/);
  assert.match(server, /heroVideoSecondsPlanned:\s*commercialQuote\.aiVideoSecondsGenerated/);
  assert.match(server, /production_quality_profile:\s*qualityProfile/);
  assert.match(server, /quoted_credits:\s*commercialQuote\.proposedCredits/);
  assert.match(server, /quoted_safe_cost_usd:\s*commercialQuote\.safeCostUsd/);
  // Aislamiento de usuario y protección idempotente por CAS.
  assert.match(server, /data\.user_id !== input\.userId/);
  assert.match(server, /\.is\("long_form_confirmed_at",\s*null\)/);
  assert.match(server, /alreadyConfirmed:\s*true/);
});

test("Video Podcast: valida qualityProfile y presenterMinutes antes de autorizar gasto", () => {
  const route = readFileSync("src/app/api/podcast/[id]/video/route.ts", "utf8");
  assert.match(route, /qualityProfile/);
  assert.match(route, /presenterMinutes/);
  assert.ok(
    route.indexOf("validatePodcastVideoRequest") < route.indexOf("ensurePodcastSpendAuthorization"),
    "La validación debe ocurrir ANTES de abrir la autorización de gasto",
  );

  const baseEpisode: PodcastEpisode = {
    id: "ep-1",
    user_id: "owner-1",
    title: "Episodio de prueba",
    language: "es",
    source: "upload",
    script: null,
    voice_id: null,
    voice_name: null,
    characters: 0,
    estimated_usd: 0,
    status: "ready",
    run_token: null,
    run_started_at: null,
    audio_path: "owner-1/podcasts/ep-1/episode.m4a",
    audio_mime: "audio/mp4",
    duration_seconds: 600,
    audio_sha256: "abc",
    audio_bytes: 1000,
    loudness: null,
    cost_usd: 0,
    error: null,
    created_at: "2026-12-29T00:00:00Z",
    updated_at: "2026-12-29T00:00:00Z",
    video_status: "none",
    budget_usd: 10,
  };

  // Caso positivo Motion Studio con presenterMinutes válido.
  const ok = validatePodcastVideoRequest(baseEpisode, {
    qualityProfile: "motion_studio",
    presenterMinutes: 2.5,
    spentUsd: 0,
    pendingUsd: 0,
    pendingChunks: 0,
    runBudgetColumn: true,
  });
  assert.equal(ok.ok, true);
  if (ok.ok) {
    assert.equal(ok.qualityProfile, "motion_studio");
    assert.equal(ok.presenterMinutes, 2.5);
    assert.ok(ok.quotedCredits >= 2);
  }

  // Caso negativo: presenterMinutes excede duración del episodio (10 min).
  const badMinutes = validatePodcastVideoRequest(baseEpisode, {
    qualityProfile: "motion_studio",
    presenterMinutes: 15,
    spentUsd: 0,
    pendingUsd: 0,
    pendingChunks: 0,
  });
  assert.notEqual(badMinutes.ok, true);
  if (badMinutes.ok !== true) assert.equal(badMinutes.status, 400);

  // Caso negativo: presenterMinutes negativo.
  const negMinutes = validatePodcastVideoRequest(baseEpisode, {
    qualityProfile: "motion_studio",
    presenterMinutes: -1,
    spentUsd: 0,
    pendingUsd: 0,
    pendingChunks: 0,
  });
  assert.notEqual(negMinutes.ok, true);
  if (negMinutes.ok !== true) assert.equal(negMinutes.status, 400);

  // Caso negativo: Cinema Ultra bloqueado antes de cualquier gasto cuando worker no está habilitado.
  const prevFlag = process.env.CINEMA_ULTRA_WORKER_ENABLED;
  delete process.env.CINEMA_ULTRA_WORKER_ENABLED;
  try {
    const blocked = validatePodcastVideoRequest(baseEpisode, {
      qualityProfile: "cinema_ultra",
      presenterMinutes: 2,
      spentUsd: 0,
      pendingUsd: 0,
      pendingChunks: 0,
    });
    assert.notEqual(blocked.ok, true);
    if (blocked.ok !== true) assert.equal(blocked.status, 409);
  } finally {
    if (prevFlag !== undefined) process.env.CINEMA_ULTRA_WORKER_ENABLED = prevFlag;
  }
});

test("cotizaciones inmutables, idempotencia, cancelación y prevención de doble cobro", () => {
  const first = createValidatedReservation({
    product: "reels",
    requestId: "req-idem-1",
    userId: "owner-1",
    profileId: "motion_studio",
    durationSeconds: 30,
  });
  const second = createValidatedReservation({
    product: "reels",
    requestId: "req-idem-1",
    userId: "owner-1",
    profileId: "motion_studio",
    durationSeconds: 30,
  });
  assert.equal(first.reservation.idempotencyKey, second.reservation.idempotencyKey);
  assert.equal(first.quote.proposedCredits, second.quote.proposedCredits);

  // Cotización alterada debe rechazarse.
  assert.throws(() => {
    assertQuoteMatchesReservation(
      { ...first.quote, proposedCredits: first.quote.proposedCredits + 5 },
      first.reservation,
    );
  });

  // Cancelación / fallo antes de enviar libera la reserva sin cobrar.
  const released = settleReservation(first.reservation, {
    status: "failed_not_sent",
    actualCostUsd: 0,
  });
  assert.equal(released.status, "released");
  assert.equal(released.actualCostUsd, 0);
  assert.equal(released.reconciled, true);
  assert.equal(released.requiresManualReview, false);

  // Estado incierto retiene para revisión manual (jamás cobra ni libera a ciegas).
  const uncertain = settleReservation(first.reservation, {
    status: "uncertain",
  });
  assert.equal(uncertain.status, "uncertain");
  assert.equal(uncertain.reconciled, false);
  assert.equal(uncertain.requiresManualReview, true);

  // Reconciliación con sobrecosto marca revisión manual en lugar de cobrar a ciegas.
  const over = settleReservation(first.reservation, {
    status: "succeeded",
    actualCostUsd: first.quote.safeCostUsd + 1.0,
  });
  assert.equal(over.requiresManualReview, true);
});
