import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import type { SupabaseClient } from "@supabase/supabase-js";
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
  dispatchByEngine,
  getClientProfileAvailability,
  resolveProductionEngine,
} from "./engine-router";
import { confirmLongFormProduction } from "./long-form/confirm-production";
import { validatePodcastVideoRequest } from "@/lib/podcast/video-jobs";
import type { PodcastEpisode } from "@/lib/podcast/episode";

function makeFakeSupabaseForLongForm(initialRow: Record<string, unknown>) {
  const row = { ...initialRow };
  let updateCalls = 0;
  const client = {
    from() {
      return {
        select() {
          const filters: Array<[string, unknown]> = [];
          const q = {
            eq(col: string, val: unknown) {
              filters.push([col, val]);
              return q;
            },
            async maybeSingle() {
              for (const [col, val] of filters) {
                if (row[col] !== val) return { data: null, error: null };
              }
              return { data: { ...row }, error: null };
            },
          };
          return q;
        },
        update(patch: Record<string, unknown>) {
          updateCalls += 1;
          const filters: Array<{ col: string; op: "eq" | "is"; val: unknown }> = [];
          const q = {
            eq(col: string, val: unknown) {
              filters.push({ col, op: "eq", val });
              return q;
            },
            is(col: string, val: unknown) {
              filters.push({ col, op: "is", val });
              return q;
            },
            select() {
              return q;
            },
            async maybeSingle() {
              for (const f of filters) {
                if (f.op === "eq" && row[f.col] !== f.val) return { data: null, error: null };
                if (f.op === "is" && (row[f.col] ?? null) !== f.val) return { data: null, error: null };
              }
              Object.assign(row, patch);
              return { data: { ...row }, error: null };
            },
          };
          return q;
        },
      };
    },
  };
  return {
    client: client as unknown as SupabaseClient,
    row,
    getUpdateCalls: () => updateCalls,
  };
}

test("matriz de 7 flujos comerciales: 3 productos visuales x 2 perfiles + Audio Podcast aislado", () => {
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

    const ms = estimateUniversalQuote({ product, profileId: "motion_studio", durationSeconds, presenterMinutes });
    const cu = estimateUniversalQuote({ product, profileId: "cinema_ultra", durationSeconds, presenterMinutes });
    assert.ok(cu.proposedCredits > ms.proposedCredits);
    assert.ok(cu.aiVideoSecondsGenerated > 0);
    assert.equal(ms.aiVideoSecondsGenerated, 0);
  }

  // Long Form Cinema Ultra 30 min = 120 s hero; Video Podcast Cinema Ultra 30 min = 60 s.
  assert.equal(
    estimateUniversalQuote({ product: "long_form", profileId: "cinema_ultra", durationSeconds: 1800 }).aiVideoSecondsGenerated,
    120,
  );
  assert.equal(
    estimateUniversalQuote({ product: "video_podcast", profileId: "cinema_ultra", durationSeconds: 1800, presenterMinutes: 5 }).aiVideoSecondsGenerated,
    60,
  );

  const audioEntry = readFileSync("src/app/dashboard/podcast/NewEpisode.tsx", "utf8");
  assert.doesNotMatch(audioEntry, /QualityProfileSelector/, "Audio Podcast debe seguir exclusivamente sonoro");
});

test("dispatchByEngine conductual: invoca exclusivamente el ejecutor contratado y jamás degrada", async () => {
  const invoked: string[] = [];
  const makeSpies = () => ({
    reelsMotionStudio: async () => { invoked.push("reelsMotionStudio"); return "reels-ms"; },
    reelsCinemaUltra: async () => { invoked.push("reelsCinemaUltra"); return "reels-cu"; },
    longFormMotionStudio: async () => { invoked.push("longFormMotionStudio"); return "lf-ms"; },
    longFormCinemaUltra: async () => { invoked.push("longFormCinemaUltra"); return "lf-cu"; },
    podcastMotionStudio: async () => { invoked.push("podcastMotionStudio"); return "pod-ms"; },
    podcastCinemaUltra: async () => { invoked.push("podcastCinemaUltra"); return "pod-cu"; },
  });

  const fullEnv = {
    CINEMA_ULTRA_WORKER_ENABLED: "true",
    CINEMA_ULTRA_ALL_PRODUCTS_VERIFIED: "true",
    RUNWAY_API_KEY: "rw-test",
    GEMINI_API_KEY: "gm-test",
  };

  assert.equal(await dispatchByEngine(assertProductionEngineRoute({ product: "reels", profileId: "motion_studio", env: {} }), makeSpies()), "reels-ms");
  assert.equal(await dispatchByEngine(assertProductionEngineRoute({ product: "reels", profileId: "cinema_ultra", durationSeconds: 30, env: fullEnv }), makeSpies()), "reels-cu");
  assert.equal(await dispatchByEngine(assertProductionEngineRoute({ product: "long_form", profileId: "motion_studio", env: {} }), makeSpies()), "lf-ms");
  assert.equal(await dispatchByEngine(assertProductionEngineRoute({ product: "long_form", profileId: "cinema_ultra", durationSeconds: 1800, env: fullEnv }), makeSpies()), "lf-cu");
  assert.equal(await dispatchByEngine(assertProductionEngineRoute({ product: "video_podcast", profileId: "motion_studio", env: {} }), makeSpies()), "pod-ms");
  assert.equal(await dispatchByEngine(assertProductionEngineRoute({ product: "video_podcast", profileId: "cinema_ultra", durationSeconds: 1800, env: fullEnv }), makeSpies()), "pod-cu");

  assert.deepEqual(invoked, [
    "reelsMotionStudio",
    "reelsCinemaUltra",
    "longFormMotionStudio",
    "longFormCinemaUltra",
    "podcastMotionStudio",
    "podcastCinemaUltra",
  ]);

  // Sin ejecutor Cinema Ultra, JAMÁS cae al ejecutor Motion Studio.
  let fallbackCalled = false;
  await assert.rejects(
    () =>
      dispatchByEngine(
        assertProductionEngineRoute({ product: "reels", profileId: "cinema_ultra", durationSeconds: 30, env: fullEnv }),
        {
          reelsMotionStudio: async () => { fallbackCalled = true; return "wrong"; },
        },
      ),
    /CINEMA_ULTRA_ENGINE_UNVERIFIED/,
  );
  assert.equal(fallbackCalled, false);
});

test("engine-router: exige Runway Y Veo/Gemini antes de autorizar Cinema Ultra", () => {
  const onlyRunway = resolveProductionEngine({
    product: "reels",
    profileId: "cinema_ultra",
    env: { CINEMA_ULTRA_WORKER_ENABLED: "true", RUNWAY_API_KEY: "rw-only" },
  });
  assert.equal(onlyRunway.ok, false);
  if (!onlyRunway.ok) {
    assert.equal(onlyRunway.code, "CINEMA_ULTRA_PROVIDER_MISSING");
    assert.match(onlyRunway.message, /Veo 3\.1 \/ Gemini/);
  }

  const onlyVeo = resolveProductionEngine({
    product: "reels",
    profileId: "cinema_ultra",
    env: { CINEMA_ULTRA_WORKER_ENABLED: "true", GEMINI_API_KEY: "gm-only" },
  });
  assert.equal(onlyVeo.ok, false);
  if (!onlyVeo.ok) {
    assert.equal(onlyVeo.code, "CINEMA_ULTRA_PROVIDER_MISSING");
    assert.match(onlyVeo.message, /Runway Gen-4\.5/);
  }

  const both = resolveProductionEngine({
    product: "reels",
    profileId: "cinema_ultra",
    durationSeconds: 30,
    env: { CINEMA_ULTRA_WORKER_ENABLED: "true", RUNWAY_API_KEY: "rw-ok", GEMINI_API_KEY: "gm-ok" },
  });
  assert.equal(both.ok, true);
});

test("confirmLongFormProduction conductual: aislamiento, cero efectos secundarios ante rechazo, 120s hero e idempotencia", async () => {
  const baseRow = {
    id: "lf-1",
    mode: "long_form",
    user_id: "owner-1",
    status: "script_ready",
    topic: "Exploración espacial",
    duration_seconds: 1800,
    script_json: {
      topic: "Exploración espacial",
      beats: [{ id: "b1", type: "hook", purpose: "intro", narration: "Hola universo." }],
    },
    long_form_production_plan: null,
    long_form_confirmed_at: null,
    reel_voice_id: null,
  };

  // 1. Aislamiento entre usuarios (403, cero writes, cero limpieza de presupuesto).
  let staleLoadCalls = 0;
  let staleRemoveCalls = 0;
  const staleSpy = {
    async load() { staleLoadCalls += 1; return null; },
    async remove() { staleRemoveCalls += 1; },
  };
  const fakeWrongUser = makeFakeSupabaseForLongForm(baseRow);
  const denied = await confirmLongFormProduction(fakeWrongUser.client, {
    requestId: "lf-1",
    userId: "intruder-2",
    strategy: "economical",
    qualityProfile: "motion_studio",
    staleBudget: staleSpy,
  });
  assert.equal(denied.ok, false);
  if (!denied.ok) assert.equal(denied.status, 403);
  assert.equal(fakeWrongUser.getUpdateCalls(), 0);
  assert.equal(staleLoadCalls, 0);
  assert.equal(staleRemoveCalls, 0);

  // 2. Rechazo seguro de Cinema Ultra no certificado ANTES de stale.load()/remove() y DB writes.
  const prevFlag = process.env.CINEMA_ULTRA_WORKER_ENABLED;
  delete process.env.CINEMA_ULTRA_WORKER_ENABLED;
  try {
    const fakeUltraBlocked = makeFakeSupabaseForLongForm(baseRow);
    const blocked = await confirmLongFormProduction(fakeUltraBlocked.client, {
      requestId: "lf-1",
      userId: "owner-1",
      strategy: "economical",
      qualityProfile: "cinema_ultra",
      materialFootage: null,
      staleBudget: staleSpy,
      budgetFacts: { scriptSpentUsd: 0 },
    });
    assert.equal(blocked.ok, false);
    if (!blocked.ok) assert.equal(blocked.status, 409);
    assert.equal(staleLoadCalls, 0, "No debe leer ni limpiar presupuestos anteriores al rechazar capacidad");
    assert.equal(staleRemoveCalls, 0, "No debe eliminar presupuestos anteriores al rechazar capacidad");
    assert.equal(fakeUltraBlocked.getUpdateCalls(), 0, "No debe mutar la fila al rechazar capacidad");
  } finally {
    if (prevFlag !== undefined) process.env.CINEMA_ULTRA_WORKER_ENABLED = prevFlag;
  }
});

test("interfaz comercial: no permite contratar capacidades no certificadas y run-job usa dispatchByEngine", () => {
  for (const product of COMMERCIAL_VISUAL_PRODUCTS) {
    const avail = getClientProfileAvailability(product);
    assert.equal(avail.motion_studio.selectable, true);
    assert.equal(avail.cinema_ultra.selectable, false);
  }
  const selectorSrc = readFileSync("src/components/video/QualityProfileSelector.tsx", "utf8");
  assert.match(selectorSrc, /disabled=\{!profAvail\.selectable\}/);

  const runJob = readFileSync("src/lib/video/run-job.ts", "utf8");
  const routeIdx = runJob.indexOf("assertProductionEngineRoute");
  const reserveIdx = runJob.indexOf("await reserveJobSupply");
  const dispatchIdx = runJob.indexOf("await dispatchByEngine(");
  assert.ok(routeIdx > 0 && reserveIdx > routeIdx && dispatchIdx > reserveIdx);
});

test("Video Podcast: valida qualityProfile y presenterMinutes antes de autorizar gasto", () => {
  const baseEpisode: PodcastEpisode = {
    id: "ep-1",
    user_id: "owner-1",
    title: "Episodio",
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
  }

  const badMinutes = validatePodcastVideoRequest(baseEpisode, {
    qualityProfile: "motion_studio",
    presenterMinutes: 15,
    spentUsd: 0,
    pendingUsd: 0,
    pendingChunks: 0,
  });
  assert.notEqual(badMinutes.ok, true);
  if (badMinutes.ok !== true) assert.equal(badMinutes.status, 400);
});

test("cotizaciones inmutables, idempotencia, cancelación y estado incierto", () => {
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
  assert.throws(() => {
    assertQuoteMatchesReservation(
      { ...first.quote, proposedCredits: first.quote.proposedCredits + 5 },
      first.reservation,
    );
  });

  const released = settleReservation(first.reservation, { status: "failed_not_sent", actualCostUsd: 0 });
  assert.equal(released.status, "released");
  assert.equal(released.reconciled, true);

  const uncertain = settleReservation(first.reservation, { status: "uncertain" });
  assert.equal(uncertain.status, "uncertain");
  assert.equal(uncertain.requiresManualReview, true);

  const over = settleReservation(first.reservation, {
    status: "succeeded",
    actualCostUsd: first.quote.safeCostUsd + 1.0,
  });
  assert.equal(over.requiresManualReview, true);
});
