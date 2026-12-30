/**
 * ATOMIVID — Ejecutor comercial reproducible de CINEMA ULTRA (Runway Gen-4.5 + Veo 3.1 Fast).
 *
 * Unifica la planificación de tomas generativas reales y el ciclo de ejecución seguro
 * para los tres productos visuales:
 *   - Reels (30 s): 40 s de video IA (3× Veo 3.1 Fast c/audio nativo + 4× Runway Gen-4.5 = $5.40).
 *   - YouTube Long Form (30 min): exactamente 120 s hero distribuidos en apertura, giros de acto y clímax.
 *   - Video Podcast (30 min): exactamente 60 s B-roll cinematográfico preservando los minutos de presentador.
 *
 * SEGURIDAD:
 * - Cero degradación silenciosa a Motion Studio ni a stock.
 * - Comprobación estricta de tope (`hardCapUsd`) y gancho `beforeNewPaidCall` ANTES de cada llamada.
 * - Idempotencia por clave de toma: un reintento reutiliza tomas ya completadas con costo $0.
 * - Conciliación exacta del gasto real frente al presupuesto reservado.
 */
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
  durationSeconds: number;
  audio: boolean;
  estimatedCostUsd: number;
  placementRatio: number;
};

export type CinemaUltraShotPlan = {
  product: CommercialVisualProductId;
  durationSeconds: number;
  presenterMinutesPreserved: number;
  totalAiVideoSeconds: number;
  veoSeconds: number;
  gen45Seconds: number;
  estimatedVideoCostUsd: number;
  shots: CinemaUltraShotSpec[];
};

const round4 = (n: number) => Math.round(n * 10_000) / 10_000;

function shotCost(model: CinemaUltraModel, durationSeconds: number): number {
  const rate =
    model === "veo3.1_fast"
      ? COMMERCIAL_UNIT_COSTS.veo31FastAudioUsdPerSecond
      : COMMERCIAL_UNIT_COSTS.runwayGen45UsdPerSecond;
  return round4(rate * durationSeconds);
}

/**
 * Construye el plan determinista de tomas generativas reales para CINEMA ULTRA.
 * Garantiza exactamente:
 *   - Reels 30 s → 40 s (20 s Veo 3.1 Fast + 20 s Runway Gen-4.5)
 *   - Long Form 30 min → 120 s hero (60 s Veo + 60 s Gen-4.5)
 *   - Video Podcast 30 min → 60 s B-roll (30 s Veo + 30 s Gen-4.5), preservando presenterMinutes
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

  const totalAiVideoSeconds = plannedCinemaUltraVideoSeconds(input.product, safeDuration);
  const shots: CinemaUltraShotSpec[] = [];

  if (input.product === "reels" && safeDuration === 30) {
    // Paridad exacta con el piloto V7 aprobado (Artifact 18173010555: $5.40 video).
    const v7Layout: Array<{ id: string; model: CinemaUltraModel; sec: number; ratio: number }> = [
      { id: "c0-opening", model: "veo3.1_fast", sec: 8, ratio: 0.0 },
      { id: "c1-escalation", model: "gen4.5", sec: 5, ratio: 0.16 },
      { id: "c2-human-scale", model: "gen4.5", sec: 5, ratio: 0.32 },
      { id: "c3-mid-twist", model: "veo3.1_fast", sec: 6, ratio: 0.48 },
      { id: "c4-impact", model: "gen4.5", sec: 5, ratio: 0.64 },
      { id: "c5-tension", model: "gen4.5", sec: 5, ratio: 0.78 },
      { id: "c6-finale", model: "veo3.1_fast", sec: 6, ratio: 0.9 },
    ];
    for (const s of v7Layout) {
      shots.push({
        id: s.id,
        slot: "trailer_cut",
        model: s.model,
        durationSeconds: s.sec,
        audio: s.model === "veo3.1_fast",
        estimatedCostUsd: shotCost(s.model, s.sec),
        placementRatio: s.ratio,
      });
    }
  } else {
    // Distribución 50/50 exacta entre Veo 3.1 Fast (audio nativo) y Runway Gen-4.5.
    const veoTarget = Math.round(totalAiVideoSeconds / 2);
    const gen45Target = Math.max(0, totalAiVideoSeconds - veoTarget);

    const slotSequence: CinemaUltraSlot[] =
      input.product === "long_form"
        ? ["opening_hook", "act_1_turn", "act_2_turn", "act_3_turn", "climax", "epilogue"]
        : ["broll_chapter", "broll_chapter", "broll_chapter", "broll_chapter", "broll_chapter", "broll_chapter"];

    const pushModelShots = (model: CinemaUltraModel, targetSec: number, prefix: string) => {
      let remaining = targetSec;
      let i = 0;
      while (remaining > 0) {
        const chunk = remaining >= 10 ? 10 : remaining;
        const slot = slotSequence[i % slotSequence.length];
        shots.push({
          id: `${prefix}-${i + 1}`,
          slot,
          model,
          durationSeconds: chunk,
          audio: model === "veo3.1_fast",
          estimatedCostUsd: shotCost(model, chunk),
          placementRatio: Number(((i + 0.5) / Math.max(1, Math.ceil(totalAiVideoSeconds / 10))).toFixed(3)),
        });
        remaining -= chunk;
        i += 1;
      }
    };

    pushModelShots("veo3.1_fast", veoTarget, "veo");
    pushModelShots("gen4.5", gen45Target, "g45");
  }

  const veoSeconds = shots
    .filter((s) => s.model === "veo3.1_fast")
    .reduce((acc, s) => acc + s.durationSeconds, 0);
  const gen45Seconds = shots
    .filter((s) => s.model === "gen4.5")
    .reduce((acc, s) => acc + s.durationSeconds, 0);
  const estimatedVideoCostUsd = round4(
    shots.reduce((acc, s) => acc + s.estimatedCostUsd, 0),
  );

  return {
    product: input.product,
    durationSeconds: safeDuration,
    presenterMinutesPreserved,
    totalAiVideoSeconds: veoSeconds + gen45Seconds,
    veoSeconds,
    gen45Seconds,
    estimatedVideoCostUsd,
    shots,
  };
}

export type CinemaUltraClipResult = {
  id: string;
  model: CinemaUltraModel;
  assetUrl: string;
  actualCostUsd: number;
  cached: boolean;
};

export type CinemaUltraAdapters = {
  loadCached?: (shotId: string) => Promise<CinemaUltraClipResult | null>;
  saveCached?: (clip: CinemaUltraClipResult) => Promise<void>;
  generateVeo: (shot: CinemaUltraShotSpec) => Promise<{ assetUrl: string; actualCostUsd: number }>;
  generateRunway: (shot: CinemaUltraShotSpec) => Promise<{ assetUrl: string; actualCostUsd: number }>;
};

export type CinemaUltraExecutionReport = {
  engineId: ResolvedEngineRoute["engineId"];
  profileId: "cinema_ultra";
  product: CommercialVisualProductId;
  plannedAiVideoSeconds: number;
  executedAiVideoSeconds: number;
  presenterMinutesPreserved: number;
  clips: CinemaUltraClipResult[];
  clipsGenerated: number;
  clipsReusedFromCache: number;
  spentUsd: number;
  hardCapUsd: number;
  reconciled: boolean;
};

/**
 * Ejecuta un plan CINEMA ULTRA respetando tope estricto, idempotencia por toma,
 * cancelación previa a cada llamada pagada y cero degradación silenciosa.
 */
export async function runCinemaUltraWithAdapters(input: {
  route: ResolvedEngineRoute;
  plan: CinemaUltraShotPlan;
  hardCapUsd: number;
  adapters: CinemaUltraAdapters;
  beforeNewPaidCall?: () => Promise<void>;
}): Promise<CinemaUltraExecutionReport> {
  if (input.route.profileId !== "cinema_ultra") {
    throw new Error(`INVALID_ENGINE_PROFILE: runCinemaUltraWithAdapters exige cinema_ultra, recibió ${input.route.profileId}`);
  }
  if (input.route.product !== input.plan.product) {
    throw new Error(`ENGINE_PLAN_MISMATCH: ruta=${input.route.product}, plan=${input.plan.product}`);
  }

  const clips: CinemaUltraClipResult[] = [];
  let spentUsd = 0;
  let clipsGenerated = 0;
  let clipsReusedFromCache = 0;

  for (const shot of input.plan.shots) {
    // 1. Idempotencia: reutiliza tomas ya completadas con costo $0.
    const cached = input.adapters.loadCached ? await input.adapters.loadCached(shot.id) : null;
    if (cached) {
      clips.push({ ...cached, cached: true, actualCostUsd: 0 });
      clipsReusedFromCache += 1;
      continue;
    }

    // 2. Cancelación / vigencia del intento antes de cada llamada pagada.
    if (input.beforeNewPaidCall) {
      await input.beforeNewPaidCall();
    }

    // 3. Guarda estricta de presupuesto antes de enviar al proveedor.
    if (round4(spentUsd + shot.estimatedCostUsd) > round4(input.hardCapUsd) + 1e-6) {
      throw new Error(
        `CINEMA_ULTRA_BUDGET_CAP_EXCEEDED: toma=${shot.id} proyecta $${round4(spentUsd + shot.estimatedCostUsd).toFixed(4)} > tope $${round4(input.hardCapUsd).toFixed(4)}. No se envió la llamada.`,
      );
    }

    // 4. Despacho estricto al adaptador correspondiente (jamás degrada a Motion Studio / stock).
    const res =
      shot.model === "veo3.1_fast"
        ? await input.adapters.generateVeo(shot)
        : await input.adapters.generateRunway(shot);

    const clip: CinemaUltraClipResult = {
      id: shot.id,
      model: shot.model,
      assetUrl: res.assetUrl,
      actualCostUsd: round4(Math.max(0, res.actualCostUsd)),
      cached: false,
    };
    spentUsd = round4(spentUsd + clip.actualCostUsd);
    clipsGenerated += 1;
    if (input.adapters.saveCached) {
      await input.adapters.saveCached(clip);
    }
    clips.push(clip);
  }

  return {
    engineId: input.route.engineId,
    profileId: "cinema_ultra",
    product: input.plan.product,
    plannedAiVideoSeconds: input.plan.totalAiVideoSeconds,
    executedAiVideoSeconds: input.plan.shots.reduce((acc, s) => acc + s.durationSeconds, 0),
    presenterMinutesPreserved: input.plan.presenterMinutesPreserved,
    clips,
    clipsGenerated,
    clipsReusedFromCache,
    spentUsd,
    hardCapUsd: round4(input.hardCapUsd),
    reconciled: spentUsd <= round4(input.hardCapUsd) + 1e-6,
  };
}
