/**
 * ATOMIVID — Ejecutor comercial reproducible de CINEMA ULTRA (Runway Gen-4.5 + Veo 3.1 Fast).
 *
 * Unifica la planificación de tomas generativas reales y el ciclo de ejecución seguro
 * para los tres productos visuales:
 *   - Reels (30 s): 40 s facturados (3× Veo 3.1 Fast c/audio nativo + 4× Runway Gen-4.5 = $5.40) / 30 s editados.
 *   - YouTube Long Form (30 min): exactamente 120 s hero (60 s Veo en 4/6/8s + 60 s Gen-4.5 = $16.20).
 *   - Video Podcast (30 min): exactamente 60 s B-roll (30 s Veo en 4/6/8s + 30 s Gen-4.5 = $8.10)
 *     preservando íntegramente los minutos de presentador.
 *
 * SEGURIDAD:
 * - Duraciones validadas directamente contra `RUNWAY_MODEL_SPECS` (Veo: 4 | 6 | 8 s; Gen-4.5: 2..10 s).
 * - Distingue duración facturada (`billedDurationSeconds`) de duración editada (`editedDurationSeconds`).
 * - Idempotencia persistente por `(requestId, planId, attempt, shotId, model, billedDurationSeconds)`.
 * - Rechaza caché manipulada/incorrecta (`CACHE_IDENTITY_MISMATCH`).
 * - Retiene estados inciertos (`CINEMA_ULTRA_UNCERTAIN_CHARGE`) sin reenviar ni duplicar cargos.
 * - Recupera trabajos en vuelo vía `providerJobId` (`pollExistingJob`) sin volver a pagar.
 * - Conciliación acumulada (`priorSpentUsd + spentUsd <= hardCapUsd`) antes de cada llamada pagada.
 * - Cero degradación silenciosa a Motion Studio ni a stock.
 */
import { RUNWAY_MODEL_SPECS } from "@/lib/providers/video-gen/runway";
import { COMMERCIAL_UNIT_COSTS, plannedCinemaUltraVideoSeconds, type CommercialVisualProductId } from "./quality-profiles";
import type { ResolvedEngineRoute } from "./engine-router";

export type CinemaUltraModel = "veo3.1_fast" | "gen4.5";

export type CinemaUltraSlot =
  | "opening_hook"
  | "act_1_turn"
  | "act_2_turn"
  | "act_3_turn"
  | "climax"
  | "epilogue"
  | "broll_chapter"
  | "trailer_cut";

export type CinemaUltraShotSpec = {
  id: string;
  slot: CinemaUltraSlot;
  model: CinemaUltraModel;
  /** Duración enviada y facturada por el proveedor (valida contra RUNWAY_MODEL_SPECS). */
  billedDurationSeconds: number;
  /** Duración final utilizada en montaje/edición (puede ser <= billedDurationSeconds). */
  editedDurationSeconds: number;
  audio: boolean;
  estimatedCostUsd: number;
  placementRatio: number;
};

export type CinemaUltraShotPlan = {
  product: CommercialVisualProductId;
  durationSeconds: number;
  presenterMinutesPreserved: number;
  /** Suma total de segundos facturados al proveedor. */
  totalBilledAiVideoSeconds: number;
  /** Suma total de segundos editados en la línea de tiempo final. */
  totalEditedAiVideoSeconds: number;
  /** Alias retrocompatible (= totalBilledAiVideoSeconds). */
  totalAiVideoSeconds: number;
  veoSeconds: number;
  gen45Seconds: number;
  estimatedVideoCostUsd: number;
  shots: CinemaUltraShotSpec[];
};

const round4 = (n: number) => Math.round(n * 10_000) / 10_000;

function shotCost(model: CinemaUltraModel, billedDurationSeconds: number): number {
  const rate =
    model === "veo3.1_fast"
      ? COMMERCIAL_UNIT_COSTS.veo31FastAudioUsdPerSecond
      : COMMERCIAL_UNIT_COSTS.runwayGen45UsdPerSecond;
  return round4(rate * billedDurationSeconds);
}

/**
 * Divide una duración total en fragmentos 100% válidos para el modelo según `RUNWAY_MODEL_SPECS`:
 *   - `veo3.1_fast`: estrictamente {4, 6, 8} s (nunca 10 s!).
 *   - `gen4.5`: enteros {2..10} s.
 */
export function splitDurationForModel(model: CinemaUltraModel, targetSeconds: number): number[] {
  const total = Math.max(4, Math.round(targetSeconds));
  const out: number[] = [];

  if (model === "veo3.1_fast") {
    // Programación determinista greedy + ajuste exacto para usar solo 8, 6 y 4 s.
    let rem = total;
    while (rem > 0) {
      if (rem >= 12 || rem === 8) {
        out.push(8);
        rem -= 8;
      } else if (rem === 10) {
        out.push(6, 4);
        rem = 0;
      } else if (rem >= 6) {
        out.push(6);
        rem -= 6;
      } else {
        out.push(4);
        rem = 0;
      }
    }
  } else {
    let rem = total;
    while (rem > 0) {
      if (rem >= 10) {
        out.push(10);
        rem -= 10;
      } else if (rem === 1) {
        // Evita fragmento inválido de 1 s ajustando el anterior si existe.
        if (out.length > 0 && out[out.length - 1] >= 3) {
          out[out.length - 1] -= 1;
          out.push(2);
        } else {
          out.push(2);
        }
        rem = 0;
      } else {
        out.push(rem);
        rem = 0;
      }
    }
  }

  for (const d of out) {
    if (!RUNWAY_MODEL_SPECS[model].validDuration(d)) {
      throw new Error(`INVALID_SHOT_DURATION: ${model} no admite ${d}s según RUNWAY_MODEL_SPECS`);
    }
  }
  return out;
}

/**
 * Construye el plan determinista de tomas generativas reales para CINEMA ULTRA.
 * Garantiza exactamente:
 *   - Reels 30 s → 40 s facturados (20 s Veo + 20 s Gen-4.5) / 30 s editados.
 *   - Long Form 30 min → 120 s hero facturados (60 s Veo en 4/6/8s + 60 s Gen-4.5).
 *   - Video Podcast 30 min → 60 s B-roll facturados (30 s Veo en 4/6/8s + 30 s Gen-4.5), preservando presenterMinutes.
 */
export function buildCinemaUltraShotPlan(input: {
  product: CommercialVisualProductId;
  durationSeconds: number;
  presenterMinutes?: number;
}): CinemaUltraShotPlan {
  const safeDuration = Math.max(15, Math.min(3600, Math.round(input.durationSeconds)));
  const maxPresenter = Math.round((safeDuration / 60) * 100) / 100;
  const presenterMinutesPreserved =
    input.product === "video_podcast"
      ? Math.max(0, Math.min(maxPresenter, Number(input.presenterMinutes ?? Math.min(2, maxPresenter * 0.25))))
      : 0;

  const totalTargetSeconds = plannedCinemaUltraVideoSeconds(input.product, safeDuration);
  const shots: CinemaUltraShotSpec[] = [];

  if (input.product === "reels" && safeDuration === 30) {
    // Paridad exacta con el piloto V7 aprobado (Artifact 18173010555: 40s facturados, 30s editados, $5.40 video).
    const v7Layout: Array<{ id: string; model: CinemaUltraModel; billed: number; edited: number; ratio: number }> = [
      { id: "c0-opening", model: "veo3.1_fast", billed: 8, edited: 4.5, ratio: 0.0 },
      { id: "c1-escalation", model: "gen4.5", billed: 5, edited: 4.0, ratio: 0.16 },
      { id: "c2-human-scale", model: "gen4.5", billed: 5, edited: 4.0, ratio: 0.32 },
      { id: "c3-mid-twist", model: "veo3.1_fast", billed: 6, edited: 4.5, ratio: 0.48 },
      { id: "c4-impact", model: "gen4.5", billed: 5, edited: 4.2, ratio: 0.64 },
      { id: "c5-tension", model: "gen4.5", billed: 5, edited: 4.3, ratio: 0.78 },
      { id: "c6-finale", model: "veo3.1_fast", billed: 6, edited: 4.5, ratio: 0.9 },
    ];
    for (const s of v7Layout) {
      if (!RUNWAY_MODEL_SPECS[s.model].validDuration(s.billed)) {
        throw new Error(`INVALID_SHOT_DURATION: ${s.model} no admite ${s.billed}s`);
      }
      shots.push({
        id: s.id,
        slot: "trailer_cut",
        model: s.model,
        billedDurationSeconds: s.billed,
        editedDurationSeconds: s.edited,
        audio: s.model === "veo3.1_fast",
        estimatedCostUsd: shotCost(s.model, s.billed),
        placementRatio: s.ratio,
      });
    }
  } else {
    const veoTarget = Math.round(totalTargetSeconds / 2);
    const gen45Target = Math.max(0, totalTargetSeconds - veoTarget);

    const slotSequence: CinemaUltraSlot[] =
      input.product === "long_form"
        ? ["opening_hook", "act_1_turn", "act_2_turn", "act_3_turn", "climax", "epilogue"]
        : ["broll_chapter", "broll_chapter", "broll_chapter", "broll_chapter", "broll_chapter", "broll_chapter"];

    const pushModelShots = (model: CinemaUltraModel, targetSec: number, prefix: string) => {
      const durations = splitDurationForModel(model, targetSec);
      durations.forEach((billed, i) => {
        const slot = slotSequence[i % slotSequence.length];
        shots.push({
          id: `${prefix}-${i + 1}`,
          slot,
          model,
          billedDurationSeconds: billed,
          editedDurationSeconds: billed,
          audio: model === "veo3.1_fast",
          estimatedCostUsd: shotCost(model, billed),
          placementRatio: Number(((i + 0.5) / Math.max(1, durations.length)).toFixed(3)),
        });
      });
    };

    pushModelShots("veo3.1_fast", veoTarget, "veo");
    pushModelShots("gen4.5", gen45Target, "g45");
  }

  const veoSeconds = shots
    .filter((s) => s.model === "veo3.1_fast")
    .reduce((acc, s) => acc + s.billedDurationSeconds, 0);
  const gen45Seconds = shots
    .filter((s) => s.model === "gen4.5")
    .reduce((acc, s) => acc + s.billedDurationSeconds, 0);
  const totalBilledAiVideoSeconds = veoSeconds + gen45Seconds;
  const totalEditedAiVideoSeconds = Math.round(
    shots.reduce((acc, s) => acc + s.editedDurationSeconds, 0) * 100,
  ) / 100;
  const estimatedVideoCostUsd = round4(
    shots.reduce((acc, s) => acc + s.estimatedCostUsd, 0),
  );

  return {
    product: input.product,
    durationSeconds: safeDuration,
    presenterMinutesPreserved,
    totalBilledAiVideoSeconds,
    totalEditedAiVideoSeconds,
    totalAiVideoSeconds: totalBilledAiVideoSeconds,
    veoSeconds,
    gen45Seconds,
    estimatedVideoCostUsd,
    shots,
  };
}

export type CinemaUltraClipStatus = "completed" | "running" | "uncertain";

export type CinemaUltraClipResult = {
  id: string;
  idempotencyKey?: string;
  requestId?: string;
  planId?: string;
  attempt?: number;
  model: CinemaUltraModel;
  billedDurationSeconds?: number;
  status?: CinemaUltraClipStatus;
  providerJobId?: string;
  assetUrl: string;
  actualCostUsd: number;
  cached: boolean;
};

export function buildShotIdempotencyKey(ctx: {
  requestId: string;
  planId: string;
  attempt: number;
  shot: CinemaUltraShotSpec;
}): string {
  return `${ctx.requestId}:${ctx.planId}:attempt-${ctx.attempt}:${ctx.shot.id}:${ctx.shot.model}:${ctx.shot.billedDurationSeconds}s`;
}

export type CinemaUltraAdapters = {
  loadCached?: (keyOrShotId: string) => Promise<CinemaUltraClipResult | null>;
  saveCached?: (clip: CinemaUltraClipResult) => Promise<void>;
  /** Recuperación de trabajo ya enviado al proveedor sin volver a facturar. */
  pollExistingJob?: (
    providerJobId: string,
    shot: CinemaUltraShotSpec,
  ) => Promise<{ assetUrl: string; actualCostUsd: number }>;
  generateVeo: (shot: CinemaUltraShotSpec) => Promise<{ assetUrl: string; actualCostUsd: number; providerJobId?: string }>;
  generateRunway: (shot: CinemaUltraShotSpec) => Promise<{ assetUrl: string; actualCostUsd: number; providerJobId?: string }>;
};

export type CinemaUltraExecutionReport = {
  engineId: ResolvedEngineRoute["engineId"];
  profileId: "cinema_ultra";
  product: CommercialVisualProductId;
  plannedBilledAiVideoSeconds: number;
  executedBilledAiVideoSeconds: number;
  editedAiVideoSeconds: number;
  plannedAiVideoSeconds: number;
  executedAiVideoSeconds: number;
  presenterMinutesPreserved: number;
  clips: CinemaUltraClipResult[];
  clipsGenerated: number;
  clipsReusedFromCache: number;
  clipsRecoveredFromProviderJob: number;
  priorSpentUsd: number;
  newSpentUsd: number;
  spentUsd: number;
  hardCapUsd: number;
  reconciled: boolean;
};

/**
 * Ejecuta un plan CINEMA ULTRA respetando:
 *   - Identidad estricta de caché (`requestId`, `planId`, `model`, `billedDurationSeconds`).
 *   - Retención de estados `uncertain` sin reintento ni doble cobro.
 *   - Recuperación de `providerJobId` en curso sin volver a llamar al proveedor.
 *   - Tope acumulado (`priorSpentUsd + newSpentUsd + estimatedCostUsd <= hardCapUsd`).
 *   - Gancho de cancelación (`beforeNewPaidCall`) antes de cada nueva llamada pagada.
 *   - Cero degradación silenciosa a Motion Studio ni a stock.
 */
export async function runCinemaUltraWithAdapters(input: {
  route: ResolvedEngineRoute;
  plan: CinemaUltraShotPlan;
  hardCapUsd: number;
  adapters: CinemaUltraAdapters;
  requestId?: string;
  planId?: string;
  attempt?: number;
  priorSpentUsd?: number;
  beforeNewPaidCall?: () => Promise<void>;
}): Promise<CinemaUltraExecutionReport> {
  if (input.route.profileId !== "cinema_ultra") {
    throw new Error(`INVALID_ENGINE_PROFILE: runCinemaUltraWithAdapters exige cinema_ultra, recibió ${input.route.profileId}`);
  }
  if (input.route.product !== input.plan.product) {
    throw new Error(`ENGINE_PLAN_MISMATCH: ruta=${input.route.product}, plan=${input.plan.product}`);
  }

  const requestId = input.requestId ?? "default-request";
  const planId = input.planId ?? "default-plan";
  const attempt = input.attempt ?? 1;
  const priorSpentUsd = round4(Math.max(0, input.priorSpentUsd ?? 0));

  const clips: CinemaUltraClipResult[] = [];
  let newSpentUsd = 0;
  let clipsGenerated = 0;
  let clipsReusedFromCache = 0;
  let clipsRecoveredFromProviderJob = 0;

  for (const shot of input.plan.shots) {
    // 0. Valida duración contra la especificación real del adaptador antes de cualquier acción.
    if (!RUNWAY_MODEL_SPECS[shot.model].validDuration(shot.billedDurationSeconds)) {
      throw new Error(`INVALID_SHOT_DURATION: ${shot.model} no admite ${shot.billedDurationSeconds}s`);
    }

    const idempotencyKey = buildShotIdempotencyKey({ requestId, planId, attempt, shot });

    // 1. Idempotencia + validación de identidad de caché + retención uncertain + recuperación providerJobId.
    const cached = input.adapters.loadCached
      ? (await input.adapters.loadCached(idempotencyKey)) ?? (await input.adapters.loadCached(shot.id))
      : null;

    if (cached) {
      // Verifica que la entrada de caché no pertenezca a otra solicitud, plan, modelo o duración.
      if (
        (cached.requestId !== undefined && cached.requestId !== requestId) ||
        (cached.planId !== undefined && cached.planId !== planId) ||
        cached.model !== shot.model ||
        (cached.billedDurationSeconds !== undefined && cached.billedDurationSeconds !== shot.billedDurationSeconds)
      ) {
        throw new Error(
          `CACHE_IDENTITY_MISMATCH: entrada de caché incompatible para toma=${shot.id} (${cached.model}/${cached.billedDurationSeconds ?? "?"}s ≠ ${shot.model}/${shot.billedDurationSeconds}s).`,
        );
      }

      if (cached.status === "uncertain") {
        throw new Error(
          `CINEMA_ULTRA_UNCERTAIN_CHARGE: toma=${shot.id} tiene un cargo incierto previo (job=${cached.providerJobId ?? "desconocido"}). Se retiene para conciliación manual; no se reenvía.`,
        );
      }

      if (cached.status === "running" && cached.providerJobId) {
        if (!input.adapters.pollExistingJob) {
          throw new Error(
            `CINEMA_ULTRA_JOB_IN_PROGRESS: toma=${shot.id} sigue en curso (job=${cached.providerJobId}) y no hay adaptador de recuperación.`,
          );
        }
        const recovered = await input.adapters.pollExistingJob(cached.providerJobId, shot);
        const recoveredClip: CinemaUltraClipResult = {
          id: shot.id,
          idempotencyKey,
          requestId,
          planId,
          attempt,
          model: shot.model,
          billedDurationSeconds: shot.billedDurationSeconds,
          status: "completed",
          providerJobId: cached.providerJobId,
          assetUrl: recovered.assetUrl,
          actualCostUsd: round4(Math.max(0, recovered.actualCostUsd)),
          cached: true,
        };
        if (input.adapters.saveCached) {
          await input.adapters.saveCached(recoveredClip);
        }
        clipsRecoveredFromProviderJob += 1;
        clips.push(recoveredClip);
        continue;
      }

      clips.push({ ...cached, status: "completed", cached: true, actualCostUsd: 0 });
      clipsReusedFromCache += 1;
      continue;
    }

    // 2. Cancelación / vigencia del intento antes de cada llamada pagada.
    if (input.beforeNewPaidCall) {
      await input.beforeNewPaidCall();
    }

    // 3. Guarda estricta de presupuesto acumulado antes de enviar al proveedor.
    const projectedCumulative = round4(priorSpentUsd + newSpentUsd + shot.estimatedCostUsd);
    if (projectedCumulative > round4(input.hardCapUsd) + 1e-6) {
      throw new Error(
        `CINEMA_ULTRA_BUDGET_CAP_EXCEEDED: toma=${shot.id} proyecta acumulado $${projectedCumulative.toFixed(4)} > tope $${round4(input.hardCapUsd).toFixed(4)}. No se envió la llamada.`,
      );
    }

    // 4. Despacho estricto al adaptador correspondiente (jamás degrada a Motion Studio / stock).
    const res =
      shot.model === "veo3.1_fast"
        ? await input.adapters.generateVeo(shot)
        : await input.adapters.generateRunway(shot);

    const clip: CinemaUltraClipResult = {
      id: shot.id,
      idempotencyKey,
      requestId,
      planId,
      attempt,
      model: shot.model,
      billedDurationSeconds: shot.billedDurationSeconds,
      status: "completed",
      ...(res.providerJobId ? { providerJobId: res.providerJobId } : {}),
      assetUrl: res.assetUrl,
      actualCostUsd: round4(Math.max(0, res.actualCostUsd)),
      cached: false,
    };
    newSpentUsd = round4(newSpentUsd + clip.actualCostUsd);
    clipsGenerated += 1;
    if (input.adapters.saveCached) {
      await input.adapters.saveCached(clip);
    }
    clips.push(clip);
  }

  const totalSpentUsd = round4(priorSpentUsd + newSpentUsd);
  const executedBilled = input.plan.shots.reduce((acc, s) => acc + s.billedDurationSeconds, 0);

  return {
    engineId: input.route.engineId,
    profileId: "cinema_ultra",
    product: input.plan.product,
    plannedBilledAiVideoSeconds: input.plan.totalBilledAiVideoSeconds,
    executedBilledAiVideoSeconds: executedBilled,
    editedAiVideoSeconds: input.plan.totalEditedAiVideoSeconds,
    plannedAiVideoSeconds: input.plan.totalBilledAiVideoSeconds,
    executedAiVideoSeconds: executedBilled,
    presenterMinutesPreserved: input.plan.presenterMinutesPreserved,
    clips,
    clipsGenerated,
    clipsReusedFromCache,
    clipsRecoveredFromProviderJob,
    priorSpentUsd,
    newSpentUsd,
    spentUsd: totalSpentUsd,
    hardCapUsd: round4(input.hardCapUsd),
    reconciled: totalSpentUsd <= round4(input.hardCapUsd) + 1e-6,
  };
}
