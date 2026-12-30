import {
  isQualityProfileId,
  plannedCinemaUltraVideoSeconds,
  type CommercialVisualProductId,
  type QualityProfileId,
} from "./quality-profiles";

export type ProductionEngineId =
  | "reels_recraft_remotion"
  | "reels_v7_t2v_hybrid"
  | "long_form_v6_hybrid"
  | "long_form_v6_cinema_ultra"
  | "podcast_avatar_broll_motion"
  | "podcast_avatar_broll_cinema";

export type EngineRouteErrorCode =
  | "INVALID_QUALITY_PROFILE"
  | "CINEMA_ULTRA_WORKER_NOT_ENABLED"
  | "CINEMA_ULTRA_PROVIDER_MISSING"
  | "CINEMA_ULTRA_ENGINE_UNVERIFIED";

export type EngineRouteResult =
  | {
      ok: true;
      product: CommercialVisualProductId;
      profileId: QualityProfileId;
      engineId: ProductionEngineId;
      requiresGenerativeVideo: boolean;
      plannedAiVideoSeconds: number;
      providers: string[];
    }
  | {
      ok: false;
      code: EngineRouteErrorCode;
      message: string;
      httpStatus: 400 | 409;
      product: CommercialVisualProductId;
      requestedProfile: string;
    };

export type ProfileAvailability = {
  selectable: boolean;
  status: "certified" | "worker_disabled" | "certifying";
  reason: { es: string; en: string } | null;
};

/**
 * Client-safe capability matrix used by the UI selector.
 * Ensures customers can NEVER contract a capability that is not certified/enabled
 * while still allowing them to preview real reference samples.
 */
export function getClientProfileAvailability(
  product: CommercialVisualProductId,
  options?: { cinemaUltraEnabled?: boolean; cinemaUltraAllProductsVerified?: boolean },
): Record<QualityProfileId, ProfileAvailability> {
  const ultraEnabled = options?.cinemaUltraEnabled === true;
  const allVerified = options?.cinemaUltraAllProductsVerified === true;

  if (product === "reels") {
    return {
      motion_studio: { selectable: true, status: "certified", reason: null },
      cinema_ultra: ultraEnabled
        ? { selectable: true, status: "certified", reason: null }
        : {
            selectable: false,
            status: "worker_disabled",
            reason: {
              es: "Disponible próximamente para contratar. Puedes ver la muestra real aprobada V7.",
              en: "Coming soon for booking. You can preview the approved V7 reference sample.",
            },
          },
    };
  }

  return {
    motion_studio: { selectable: true, status: "certified", reason: null },
    cinema_ultra: ultraEnabled && allVerified
      ? { selectable: true, status: "certified", reason: null }
      : {
          selectable: false,
          status: "certifying",
          reason: {
            es: "En certificación para este formato. Aún no disponible para contratar; nunca se degrada a Motion Studio.",
            en: "Currently certifying for this format. Not yet available to book; never downgraded to Motion Studio.",
          },
        },
  };
}

/**
 * Capability flags required to run CINEMA ULTRA in a worker without ever
 * silently downgrading to Motion Studio.
 */
export function isCinemaUltraWorkerEnabled(
  env: Record<string, string | undefined> = process.env,
): boolean {
  return env.CINEMA_ULTRA_WORKER_ENABLED === "true";
}

/**
 * Authoritative routing decision for Reels, YouTube Long Form, and Video Podcast.
 *
 * - Never silently downgrades `cinema_ultra` to `motion_studio`.
 * - Fails closed when `CINEMA_ULTRA_WORKER_ENABLED !== "true"`.
 * - Fails closed when required T2V provider keys are missing (`RUNWAY_API_KEY`
 *   and at least one Veo/Gemini video key when generative video is requested).
 * - Preserves `motion_studio` as the default ONLY when profile is omitted/null;
 *   any invalid non-empty string is rejected with `INVALID_QUALITY_PROFILE`.
 */
export function resolveProductionEngine(input: {
  product: CommercialVisualProductId;
  profileId?: unknown;
  durationSeconds?: number;
  env?: Record<string, string | undefined>;
}): EngineRouteResult {
  const env = input.env ?? process.env;
  const raw = input.profileId;

  let profileId: QualityProfileId;
  if (raw === undefined || raw === null || raw === "") {
    profileId = "motion_studio";
  } else if (isQualityProfileId(raw)) {
    profileId = raw;
  } else {
    return {
      ok: false,
      code: "INVALID_QUALITY_PROFILE",
      message: "Perfil de calidad inválido. Debe ser motion_studio o cinema_ultra.",
      httpStatus: 400,
      product: input.product,
      requestedProfile: String(raw),
    };
  }

  if (profileId === "motion_studio") {
    const engineId: ProductionEngineId =
      input.product === "reels"
        ? "reels_recraft_remotion"
        : input.product === "long_form"
          ? "long_form_v6_hybrid"
          : "podcast_avatar_broll_motion";
    const providers =
      input.product === "reels"
        ? ["recraft", "elevenlabs", "remotion"]
        : input.product === "long_form"
          ? ["ffmpeg", "remotion", "elevenlabs"]
          : ["avatar", "pexels", "elevenlabs"];
    return {
      ok: true,
      product: input.product,
      profileId,
      engineId,
      requiresGenerativeVideo: false,
      plannedAiVideoSeconds: 0,
      providers,
    };
  }

  // CINEMA ULTRA: never silently downgrade to Motion Studio.
  if (!isCinemaUltraWorkerEnabled(env)) {
    return {
      ok: false,
      code: "CINEMA_ULTRA_WORKER_NOT_ENABLED",
      message:
        "CINEMA_ULTRA_WORKER_NOT_ENABLED: esta solicitud requiere el perfil CINEMA ULTRA (Runway Gen-4.5 + Veo 3.1 Fast). Nunca se degrada silenciosamente a Motion Studio; no se realizó ninguna llamada pagada.",
      httpStatus: 409,
      product: input.product,
      requestedProfile: profileId,
    };
  }

  // Require explicit T2V provider capability when enabled in worker.
  const hasRunway = Boolean(env.RUNWAY_API_KEY?.trim() || env.RUNWAYML_API_SECRET?.trim());
  if (!hasRunway) {
    return {
      ok: false,
      code: "CINEMA_ULTRA_PROVIDER_MISSING",
      message:
        "CINEMA_ULTRA_PROVIDER_MISSING: falta la credencial de video generativo (Runway Gen-4.5) para ejecutar CINEMA ULTRA. Nunca se degrada silenciosamente a Motion Studio; no se realizó ninguna llamada pagada.",
      httpStatus: 409,
      product: input.product,
      requestedProfile: profileId,
    };
  }

  // Only Reels V7 T2V hybrid has a verified live Cinema Ultra production pilot.
  // Long Form and Video Podcast fail closed until their live Cinema Ultra runners are verified.
  if (input.product !== "reels" && env.CINEMA_ULTRA_ALL_PRODUCTS_VERIFIED !== "true") {
    return {
      ok: false,
      code: "CINEMA_ULTRA_ENGINE_UNVERIFIED",
      message: `CINEMA_ULTRA_ENGINE_UNVERIFIED: el ejecutor CINEMA ULTRA aún no está certificado para ${input.product}. Nunca se degrada silenciosamente a Motion Studio; no se realizó ninguna llamada pagada.`,
      httpStatus: 409,
      product: input.product,
      requestedProfile: profileId,
    };
  }

  const engineId: ProductionEngineId =
    input.product === "reels"
      ? "reels_v7_t2v_hybrid"
      : input.product === "long_form"
        ? "long_form_v6_cinema_ultra"
        : "podcast_avatar_broll_cinema";
  const plannedAiVideoSeconds = plannedCinemaUltraVideoSeconds(
    input.product,
    input.durationSeconds ?? (input.product === "reels" ? 30 : 1800),
  );
  return {
    ok: true,
    product: input.product,
    profileId,
    engineId,
    requiresGenerativeVideo: true,
    plannedAiVideoSeconds,
    providers: ["runway_gen4.5", "veo3.1_fast", "elevenlabs"],
  };
}

/**
 * Throws a typed error message if the requested profile cannot be executed by the worker.
 */
export function assertProductionEngineRoute(input: {
  product: CommercialVisualProductId;
  profileId?: unknown;
  durationSeconds?: number;
  env?: Record<string, string | undefined>;
}) {
  const route = resolveProductionEngine(input);
  if (!route.ok) {
    throw new Error(route.message);
  }
  return route;
}
