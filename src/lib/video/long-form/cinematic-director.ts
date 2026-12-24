/**
 * Cinematic Director V1 (solo planes v4): decide CÓMO se presenta cada escena
 * por razones narrativas y después MIDE el resultado. Puro y determinista,
 * sin proveedores, sin gasto.
 *
 * Orden de prioridades (manda en cualquier conflicto):
 *   identidad > verdad narrativa > calidad cinematográfica > QA de movimiento
 *   > densidad de movimiento > variedad > costo > velocidad.
 *
 * - Zonas: HERO 0–120 s, PREMIUM 120–180 s, STANDARD 180 s+. Una escena hereda
 *   la zona MÁS exigente que toca; las métricas cuentan por intersección.
 * - Clase de movimiento desde el tratamiento EJECUTABLE (lo que de verdad
 *   dibuja remotion/LongFormDoc.tsx), nunca desde un flag "motion": video →
 *   TRUE_MOTION; imagen con cámara → PRESENTATION_MOTION; resto → STATIC.
 * - Las metas de densidad (HERO 80 %, PREMIUM 65 %) son diagnóstico: nada aquí
 *   cambia un recurso para alcanzarlas. Si la verdad impide alcanzarlas, el
 *   resultado es BLOCKED_CINEMATIC_QUALITY, nunca un recurso falso.
 * - Época: decide qué tratamientos son apropiados (no un filtro cosmético).
 * - Entrega: la política de bloqueo está CONGELADA en DELIVERY_POLICY. Si el
 *   sistema sabe que un visual es narrativamente falso, no se renderiza.
 */
import type { DocumentDirection, DocumentRegion, SceneDirection, SceneLook } from "../../../../remotion/long-form-direction";
import type { AssetProvenanceKind } from "./durable-shot-assets";
import type { ShotType } from "./types";
import { requiresEvidence, requiresIdentity, type BeatVisual, type VisualBeatClass } from "./visual-intents";

// --------------------------------------------------------------------------
// Zonas
// --------------------------------------------------------------------------

export const CINEMATIC_TIERS = ["HERO", "PREMIUM", "STANDARD"] as const;
export type CinematicTier = (typeof CINEMATIC_TIERS)[number];
export const HERO_END_SEC = 120;
export const PREMIUM_END_SEC = 180;
const WINDOWS: Record<CinematicTier, [number, number]> = { HERO: [0, HERO_END_SEC], PREMIUM: [HERO_END_SEC, PREMIUM_END_SEC], STANDARD: [PREMIUM_END_SEC, Infinity] };

/** Metas de DIAGNÓSTICO (no instrucciones de asignación). STANDARD no tiene mínimo. */
export const MOTION_DENSITY_TARGET: Record<CinematicTier, number | null> = { HERO: 0.8, PREMIUM: 0.65, STANDARD: null };
/** Tope de reconstrucción (por segundos) dentro de HERO. */
export const HERO_RECONSTRUCTION_CAP = 0.3;
/** Un retrato VERIFICADO puede sostenerse quieto hasta este límite sin constituir por sí solo un STATIC_RUN. */
export const VERIFIED_PORTRAIT_STATIC_MAX_SEC = 8;
export const STATIC_RUN_MAX_SEC = 10;
/** Ritmo orientativo por zona (solo informe; nunca se corta una escena para cumplirlo). */
export const RHYTHM_GUIDANCE_SEC: Record<CinematicTier, [number, number] | null> = { HERO: [3, 7], PREMIUM: [4, 8], STANDARD: null };

function overlap(start: number, end: number, [a, b]: [number, number]): number {
  return Math.max(0, Math.min(end, b) - Math.max(start, a));
}

/** Segundos de la escena dentro de cada zona (intersección temporal real). */
export function tierSeconds(startSec: number, endSec: number): Record<CinematicTier, number> {
  return { HERO: overlap(startSec, endSec, WINDOWS.HERO), PREMIUM: overlap(startSec, endSec, WINDOWS.PREMIUM), STANDARD: overlap(startSec, endSec, WINDOWS.STANDARD) };
}

/** Zona de la escena: la más exigente de cualquier segundo que toque (la escena no se parte ni se duplica). */
export function shotTier(startSec: number, endSec: number): CinematicTier {
  const s = tierSeconds(startSec, endSec);
  return s.HERO > 0 ? "HERO" : s.PREMIUM > 0 ? "PREMIUM" : "STANDARD";
}

// --------------------------------------------------------------------------
// Movimiento y costo
// --------------------------------------------------------------------------

export type MotionClass = "TRUE_MOTION" | "PRESENTATION_MOTION" | "STATIC";

/** Clase de movimiento del tratamiento que se renderiza de verdad. */
export function motionClassOf(scene: { kind: "video" | "image" | "graphic"; camera?: SceneDirection["camera"] }): MotionClass {
  if (scene.kind === "video") return "TRUE_MOTION";
  if (scene.kind === "image" && scene.camera !== undefined && scene.camera !== "still") return "PRESENTATION_MOTION";
  return "STATIC";
}

export type CostClass = "ZERO_COST" | "LOW_COST" | "GENERATIVE_COST";

/** Clase de costo de la ESTRATEGIA (no del gasto de esta ejecución): una reconstrucción es generativa aunque una prueba la simule gratis. */
export function costClassOf(executedType: ShotType, provenance?: AssetProvenanceKind | "text_card"): CostClass {
  if (executedType === "generated_placeholder" || executedType === "ai_video" || provenance === "ai_recreation") return "GENERATIVE_COST";
  // Archivo verificado: puede requerir licencia; no se inventa un precio.
  if (provenance === "archival_documentary") return "LOW_COST";
  return "ZERO_COST";
}

// --------------------------------------------------------------------------
// Época
// --------------------------------------------------------------------------

export type EraPeriod = "ancient" | "pre_photographic" | "early_photographic" | "late_20th" | "contemporary" | "unspecified";

export type EraProfile = {
  period: EraPeriod;
  /** Existe archivo FILMADO auténtico de la época. */
  filmedArchive: boolean;
  /** Se permite movimiento generado fotorrealista (video IA) — nunca donde fabricaría metraje de época. */
  generatedMotion: boolean;
  /** La acción física (tropas, multitudes, trabajo) se representa de forma esquemática, nunca fotorrealista. */
  schematicAction: boolean;
  /** Tratamiento de color: solo se aplica a archivo verificado; nunca disfraza material moderno de época. */
  grade: "archival_monochrome" | "period_color" | "neutral";
  /** Cadencia de cámara sobre imágenes fijas. */
  cadence: "archival" | "contemporary";
};

const PROFILES: Record<EraPeriod, Omit<EraProfile, "period">> = {
  // Sin fotografía ni filmación: mapas, terreno, ruinas, artefactos, reconstrucción del entorno; acción en esquema.
  ancient: { filmedArchive: false, generatedMotion: false, schematicAction: true, grade: "neutral", cadence: "archival" },
  pre_photographic: { filmedArchive: false, generatedMotion: false, schematicAction: true, grade: "neutral", cadence: "archival" },
  // Fotografía/noticiero auténticos en B/N; generar metraje "de época" sería falso archivo.
  early_photographic: { filmedArchive: true, generatedMotion: false, schematicAction: false, grade: "archival_monochrome", cadence: "archival" },
  // Color de época, video/broadcast, arquitectura, autos, señalética; movimiento real o de entorno.
  late_20th: { filmedArchive: true, generatedMotion: true, schematicAction: false, grade: "period_color", cadence: "contemporary" },
  contemporary: { filmedArchive: true, generatedMotion: true, schematicAction: false, grade: "neutral", cadence: "contemporary" },
  unspecified: { filmedArchive: true, generatedMotion: true, schematicAction: false, grade: "neutral", cadence: "contemporary" },
};

/** Perfil de época a partir del campo estructurado `era` del planner (no de la narración). */
export function eraProfile(era: string | undefined): EraProfile {
  const text = (era ?? "").toLowerCase();
  let period: EraPeriod = "unspecified";
  const bc = /\b(bc|bce|a\.?\s?c\.?)\b/.test(text);
  const year = /\b(\d{3,4})s?\b/.exec(text);
  if (bc || /\b(ancient|antiquity|antigüedad|antiguo|antigua|classical|bronze age|iron age|neolithic)\b/.test(text)) period = "ancient";
  else if (year) {
    const y = Number(year[1]);
    period = y < 500 ? "ancient" : y < 1839 ? "pre_photographic" : y < 1950 ? "early_photographic" : y < 2000 ? "late_20th" : "contemporary";
  } else if (/\b(19th|18th|17th) century\b/.test(text)) period = /19th/.test(text) ? "early_photographic" : "pre_photographic";
  else if (/\b(modern|today|present|contemporary|actual)\b/.test(text)) period = "contemporary";
  return { period, ...PROFILES[period] };
}

// --------------------------------------------------------------------------
// Tratamientos permitidos (consultado por el asignador: nunca se reserva lo prohibido)
// --------------------------------------------------------------------------

export type GenerativeVerdict = { allowed: true } | { allowed: false; reason: string };

/**
 * ¿Puede esta escena usar una estrategia generativa? Restringe, nunca amplía:
 * - identidad requerida → nunca una figura generada (B2B);
 * - acción física en épocas sin registro → esquema, nunca fotorrealismo;
 * - video IA donde fabricaría metraje de época → no.
 */
export function generativeVerdict(visual: BeatVisual | undefined, type: "image" | "video"): GenerativeVerdict {
  if (!visual) return { allowed: true };
  if (requiresIdentity(visual)) return { allowed: false, reason: "la escena exige una persona real: una recreación IA no puede representarla" };
  if (requiresEvidence(visual)) return { allowed: false, reason: "la escena debe probar un hecho: una recreación IA no es una prueba" };
  const era = eraProfile(visual.era);
  if (era.schematicAction && visual.motion) return { allowed: false, reason: `acción física en época ${era.period}: representación esquemática, nunca fotorrealista` };
  if (type === "video" && !era.generatedMotion) return { allowed: false, reason: `época ${era.period}: un video IA fabricaría metraje de época` };
  return { allowed: true };
}

/** La acción física de una época sin registro no admite ninguna representación fotorrealista (ni archivo moderno de recreación). */
export function requiresSchematic(visual: BeatVisual | undefined): boolean {
  return !!visual && !requiresIdentity(visual) && visual.motion && eraProfile(visual.era).schematicAction;
}

// --------------------------------------------------------------------------
// Capacidades reales del renderer (remotion/LongFormDoc.tsx + long-form-direction.ts)
// --------------------------------------------------------------------------

export type RendererSupport = "SUPPORTED_NOW" | "PLANNED_NOT_SUPPORTED" | "NOT_APPLICABLE";

/**
 * Lo que el Director puede pedir y si el renderer lo ejecuta HOY. El QA solo
 * cuenta lo ejecutado: un tratamiento pedido y no soportado nunca se reporta
 * como hecho.
 */
export const RENDERER_CAPABILITIES = {
  "camera:still": "SUPPORTED_NOW",
  "camera:push": "SUPPORTED_NOW",
  "camera:pull": "SUPPORTED_NOW",
  "camera:left": "SUPPORTED_NOW",
  "camera:right": "SUPPORTED_NOW",
  "transition:cut": "SUPPORTED_NOW",
  "transition:dissolve": "SUPPORTED_NOW",
  "look:contrast": "SUPPORTED_NOW",
  // Reencuadre estático (scale + origin) — distinto encuadre al reutilizar un recurso verificado.
  "look:reframe": "SUPPORTED_NOW",
  "media:video_playback": "SUPPORTED_NOW",
  "card:passage": "SUPPORTED_NOW",
  // Monocromo EXPLÍCITO y acotado: preset "schematic_mono" (solo archivo verificado o SVG curado; validateDirection).
  "grade:archival_monochrome": "SUPPORTED_NOW",
  // Color documental de los 90: preset "documentary_1990s" (contraste/saturación dentro de los límites; sin sepia ni VHS).
  "grade:period_color": "SUPPORTED_NOW",
  "grade:neutral": "NOT_APPLICABLE",
  // El mapa existe como spec (diagram-map.ts) pero no hay datos cartográficos verificados que lo alimenten.
  "schematic_map": "PLANNED_NOT_SUPPORTED",
  "parallax": "PLANNED_NOT_SUPPORTED",
  // Solo prueba VERIFICADA con regiones CURADAS del registro (nunca OCR/LLM/texto del proveedor).
  "document_animation": "SUPPORTED_NOW",
  // Primitiva del renderer para UN trazo + UNA etiqueta de un SVG curado (registro verificado); el planner aún no la elige.
  "svg_reveal": "SUPPORTED_NOW",
  "map_animation": "PLANNED_NOT_SUPPORTED",
} as const satisfies Record<string, RendererSupport>;
export type Treatment = keyof typeof RENDERER_CAPABILITIES;

// --------------------------------------------------------------------------
// Dirección por escena
// --------------------------------------------------------------------------

export type DirectorInput = {
  startSec: number;
  endSec: number;
  durationSec: number;
  executedType: ShotType;
  kind: "video" | "image" | "graphic";
  provenance?: AssetProvenanceKind;
  visual?: BeatVisual;
  /** Vínculo de identidad confirmado por el verificador del servidor. */
  entityLink?: { name: string };
  /** Vínculo de prueba confirmado por el verificador del servidor. */
  evidenceLink?: { sourceIds: string[] };
  /** La escena quedó en carencia (ABSENT). */
  gap?: boolean;
  /** El recurso verificado ya ocupó otra escena (reutilización justificada). */
  reused?: boolean;
  /** Regiones CURADAS del registro verificado (solo llegan de él) y tamaño de la fuente. */
  documentRegions?: { label: string; x: number; y: number; w: number; h: number }[];
  sourceSize?: { width: number; height: number };
};

/** Por qué una escena es tarjeta: no es lo mismo abstenerse con verdad que un fallo del planner. */
export type CardReason = "TRUTHFUL_ABSTENTION" | "PLANNING_FAILURE" | "CLASSIFICATION_INTEGRITY_GAP" | "EDITORIAL_CARD";

export type CinematicDecision = {
  tier: CinematicTier;
  tierSeconds: Record<CinematicTier, number>;
  camera: NonNullable<SceneDirection["camera"]>;
  look?: SceneLook;
  /** Animación de documento (prueba verificada + regiones curadas). */
  document?: DocumentDirection;
  motionClass: MotionClass;
  beatClass?: VisualBeatClass;
  era: EraPeriod;
  grade: EraProfile["grade"];
  provenance: AssetProvenanceKind | "text_card";
  identityRequired: boolean;
  verifiedIdentity: boolean;
  evidenceRequired: boolean;
  verifiedEvidence: boolean;
  reconstruction: boolean;
  schematic: boolean;
  costClass: CostClass;
  cardReason?: CardReason;
  /** Tratamientos que el Director pidió y el renderer ejecuta hoy. */
  executed: Treatment[];
  /** Pedidos y NO ejecutables todavía (nunca cuentan como hechos). */
  unsupported: Treatment[];
  why: string;
};

const ARCHIVAL_MOVES: NonNullable<SceneDirection["camera"]>[] = ["push", "pull"];
const CONTEMPORARY_MOVES: NonNullable<SceneDirection["camera"]>[] = ["push", "left", "pull", "right"];

function cardReasonOf(s: DirectorInput): CardReason {
  const v = s.visual;
  if (v?.classificationGap) return "CLASSIFICATION_INTEGRITY_GAP";
  if (v && ((v.beatClass === "IDENTITY" && !v.identity) || (requiresEvidence(v) && !v.evidence))) return "PLANNING_FAILURE";
  if (s.gap || requiresSchematic(v)) return "TRUTHFUL_ABSTENTION";
  return "EDITORIAL_CARD";
}

/** Decisión de presentación de cada escena, por razones narrativas (no para alcanzar una métrica). */
const REUSE_FRAMES: SceneLook[] = [
  { scale: 1.18, originX: 0.5, originY: 0.35 },
  { scale: 1.15, originX: 0.35, originY: 0.4 },
  { scale: 1.15, originX: 0.65, originY: 0.4 },
];

export function directCinematic(scenes: DirectorInput[]): CinematicDecision[] {
  let still = 0;
  let reframe = 0;
  return scenes.map((s) => {
    const era = eraProfile(s.visual?.era);
    const identityRequired = !!s.visual && requiresIdentity(s.visual);
    const verifiedIdentity = identityRequired && !!s.entityLink && s.provenance === "archival_documentary";
    const evidenceRequired = !!s.visual && requiresEvidence(s.visual);
    const verifiedEvidence = evidenceRequired && !!s.evidenceLink && s.provenance === "archival_documentary";
    // Sin metadatos, la procedencia sale del tipo ejecutado (igual que el informe): lo generado es recreación.
    const provenance =
      s.kind === "graphic" ? "text_card" : (s.provenance ?? (s.executedType === "generated_placeholder" || s.executedType === "ai_video" ? "ai_recreation" : "stock_illustrative"));
    const schematic = requiresSchematic(s.visual);
    const requested: Treatment[] = [];
    let camera: NonNullable<SceneDirection["camera"]>;
    let look: SceneLook | undefined;
    let why: string;
    let cardReason: CardReason | undefined;
    if (s.kind === "video") {
      camera = "still";
      requested.push("media:video_playback");
      why = "movimiento propio del material: la cámara no añade nada";
    } else if (s.kind === "graphic") {
      camera = "still";
      cardReason = cardReasonOf(s);
      if (schematic) requested.push("schematic_map");
      requested.push("card:passage");
      why = {
        CLASSIFICATION_INTEGRITY_GAP: "clasificación incierta: falló cerrada (no es una abstención buena: el planner debe clasificar)",
        PLANNING_FAILURE: "fallo del planner: la escena exige identidad/prueba que no declaró",
        TRUTHFUL_ABSTENTION: schematic
          ? "acción física sin registro de la época: requiere esquema; sin datos cartográficos verificados se muestra el pasaje"
          : "ausencia: ningún recurso legal; se muestra el pasaje (mejor nada que algo falso)",
        EDITORIAL_CARD: "tarjeta editorial: quieta para que se lea",
      }[cardReason];
    } else if (verifiedIdentity) {
      // El retrato no se dramatiza: quieto mientras dure poco; si se prolonga, un acercamiento de presentación (nunca una acción del sujeto).
      camera = s.durationSec <= VERIFIED_PORTRAIT_STATIC_MAX_SEC ? "still" : "push";
      why = camera === "still" ? "retrato verificado: se sostiene quieto, sin inventar acción" : "retrato verificado prolongado: acercamiento de presentación, sin acción del sujeto";
    } else if (evidenceRequired) {
      camera = "push";
      why = "prueba verificada de la proposición: acercamiento de lectura";
    } else {
      const moves = era.cadence === "archival" ? ARCHIVAL_MOVES : CONTEMPORARY_MOVES;
      camera = moves[still++ % moves.length];
      why = s.visual?.beatClass === "PLACE" ? `lugar: recorrido de presentación (${era.cadence === "archival" ? "cadencia de archivo" : "cadencia actual"})` : `imagen fija: movimiento de presentación (${era.cadence === "archival" ? "cadencia de archivo" : "cadencia actual"})`;
    }
    requested.push(`camera:${camera}`);
    // Prueba verificada PRIMERO, animación DESPUÉS: solo con regiones curadas del registro (titular/fecha/detalle).
    let document: DocumentDirection | undefined;
    const regions = (s.documentRegions ?? []).filter((r): r is DocumentRegion => r.label === "headline" || r.label === "date" || r.label === "detail");
    if (verifiedEvidence && s.kind === "image" && regions.length > 0 && s.sourceSize) {
      document = { regions: regions.map((r) => ({ ...r })), sourceWidth: s.sourceSize.width, sourceHeight: s.sourceSize.height };
      requested.push("document_animation");
      why = `${why}; recorrido del documento por sus regiones curadas`;
    }
    // Reutilización verificada: otro encuadre estático del MISMO recurso (nunca una acción nueva).
    if (s.reused && s.kind === "image" && !document && (verifiedIdentity || verifiedEvidence)) {
      look = { ...REUSE_FRAMES[reframe++ % REUSE_FRAMES.length] };
      requested.push("look:reframe");
      why = `${why}; reutilización verificada con otro encuadre`;
    }
    // El grado de época solo sobre archivo verificado: nunca disfraza material moderno como antiguo.
    if (provenance === "archival_documentary" && s.kind !== "graphic") {
      requested.push(`grade:${era.grade}`);
      if (era.grade === "archival_monochrome") {
        // B/N auténtico de la época fotográfica temprana: preset explícito (saturación 0 solo aquí).
        look = { ...(look ?? {}), contrast: 1.1, preset: "schematic_mono" };
        requested.push("look:contrast");
      } else if (era.grade === "period_color") {
        look = { ...(look ?? {}), preset: "documentary_1990s" };
      }
    }
    const executed = requested.filter((t) => RENDERER_CAPABILITIES[t] === "SUPPORTED_NOW");
    const unsupported = requested.filter((t) => RENDERER_CAPABILITIES[t] === "PLANNED_NOT_SUPPORTED");
    return {
      tier: shotTier(s.startSec, s.endSec),
      tierSeconds: tierSeconds(s.startSec, s.endSec),
      camera,
      look,
      ...(document ? { document } : {}),
      // Solo lo que el renderer ejecuta mueve la escena.
      motionClass: executed.includes("media:video_playback") ? "TRUE_MOTION" : executed.some((t) => t.startsWith("camera:") && t !== "camera:still") && s.kind === "image" ? "PRESENTATION_MOTION" : "STATIC",
      beatClass: s.visual?.beatClass,
      era: era.period,
      grade: era.grade,
      provenance,
      identityRequired,
      verifiedIdentity,
      evidenceRequired,
      verifiedEvidence,
      reconstruction: provenance === "ai_recreation",
      schematic,
      costClass: costClassOf(s.executedType, provenance),
      ...(cardReason ? { cardReason } : {}),
      executed,
      unsupported,
      why,
    };
  });
}

/**
 * Deterministic, bounded monotony correction run BEFORE rendering:
 * Breaks preventable runs of 3+ consecutive identical non-`still` camera moves
 * strictly on unlocked `PRESENTATION_MOTION` images (never touches verified
 * portraits, verified evidence, curated document animations, videos, cards,
 * assets, or budget). Returns a cloned list plus the count of adjusted scenes.
 */
export function mitigateCameraMonotony<
  T extends Pick<
    CinematicDecision,
    "camera" | "motionClass" | "verifiedIdentity" | "verifiedEvidence" | "document" | "era" | "why"
  >,
>(decisions: T[]): { decisions: T[]; mitigatedCount: number } {
  const out = decisions.map((d) => ({ ...d }));
  let mitigatedCount = 0;
  for (let i = 2; i < out.length; i++) {
    const cur = out[i];
    if (cur.motionClass !== "PRESENTATION_MOTION" || cur.camera === "still") continue;
    if (cur.verifiedIdentity || cur.verifiedEvidence || cur.document) continue;
    const prev1 = out[i - 1];
    const prev2 = out[i - 2];
    if (prev1.camera === cur.camera && prev2.camera === cur.camera) {
      const palette =
        cur.era === "ancient" || cur.era === "pre_photographic" || cur.era === "early_photographic"
          ? ARCHIVAL_MOVES
          : CONTEMPORARY_MOVES;
      const idx = palette.indexOf(cur.camera);
      const nextCam = palette[(idx >= 0 ? idx + 1 : 0) % palette.length];
      if (nextCam !== cur.camera) {
        out[i] = {
          ...cur,
          camera: nextCam,
          why: `${cur.why}; monotonía mitigada (${cur.camera}→${nextCam})`,
        };
        mitigatedCount += 1;
      }
    }
  }
  return { decisions: out, mitigatedCount };
}

/**
 * Post-direction survival pass (runs AFTER `directSequenceScenes` + `directImpactScenes`):
 * `directSequenceScenes` resets WIDE shots to `camera: "still"`, which causes non-archival
 * `WIDE "bleed"` images in `LongFormDoc.tsx` to fall back to hardcoded `"pull"`.
 * When 3+ consecutive non-archival `WIDE "bleed"` images share the same effective camera,
 * this deterministically rotates ONLY those unlocked bleed scenes across
 * `["pull", "push", "right", "left"]` — leaving single/paired hooks, archival assets,
 * verified portraits, curated documents, WIDE "field", videos, and cards untouched.
 */
const BLEED_CAMERA_ROTATION: readonly ("pull" | "push" | "right" | "left")[] = ["pull", "push", "right", "left"];

export function mitigatePostDirectionCamera<
  T extends {
    asset: { kind: string; mediaType?: string };
    provenance?: string;
    direction?: {
      camera?: "still" | "push" | "pull" | "left" | "right";
      document?: unknown;
      shot?: { scale?: string; wide?: string };
    };
  },
>(scenes: T[]): { scenes: T[]; mitigatedCount: number } {
  const out = scenes.map((s) => (s.direction ? { ...s, direction: { ...s.direction } } : s));
  let mitigatedCount = 0;
  let runIndices: number[] = [];
  let runCam: string | null = null;

  const isEligibleBleed = (s: T): boolean =>
    s.asset.kind === "media" &&
    s.asset.mediaType === "image" &&
    s.provenance !== "archival_documentary" &&
    !s.direction?.document &&
    s.direction?.shot?.scale === "WIDE" &&
    s.direction?.shot?.wide === "bleed";

  const effectiveBleedCam = (s: T): "pull" | "push" | "right" | "left" | "still" =>
    s.direction?.camera && s.direction.camera !== "still" ? s.direction.camera : "pull";

  const flushRun = () => {
    if (runIndices.length >= 3) {
      for (let k = 1; k < runIndices.length; k++) {
        const idx = runIndices[k];
        const nextCam = BLEED_CAMERA_ROTATION[k % BLEED_CAMERA_ROTATION.length];
        if (nextCam !== effectiveBleedCam(out[idx])) {
          out[idx] = {
            ...out[idx],
            direction: { ...out[idx].direction!, camera: nextCam },
          };
          mitigatedCount += 1;
        }
      }
    }
    runIndices = [];
    runCam = null;
  };

  for (let i = 0; i < out.length; i++) {
    if (!isEligibleBleed(out[i])) {
      flushRun();
      continue;
    }
    const cam = effectiveBleedCam(out[i]);
    if (runCam === null || runCam === cam) {
      runCam = cam;
      runIndices.push(i);
    } else {
      flushRun();
      runCam = cam;
      runIndices.push(i);
    }
  }
  flushRun();
  return { scenes: out, mitigatedCount };
}

// --------------------------------------------------------------------------
// Política de entrega CONGELADA y QA cinematográfico (nunca gasta, nunca cambia un recurso)
// --------------------------------------------------------------------------

/**
 * Política de entrega (Visual Excellence release gate). BLOCK detiene la
 * entrega/render sin excepción; WARN es diagnóstico. No se decide caso a caso.
 */
export const DELIVERY_POLICY = {
  // Bloqueantes: el sistema SABE que el visual es falso.
  GENERIC_HUMAN_IMPERSONATION: "BLOCK",
  FALSE_FRIEND_IN_HERO: "BLOCK",
  FALSE_FRIEND_IN_IDENTITY: "BLOCK",
  FALSE_FRIEND_IN_EVIDENCE: "BLOCK",
  CLASSIFICATION_INTEGRITY_GAP_IN_HERO: "BLOCK",
  FABRICATED_ACTION: "BLOCK",
  FAKE_ARCHIVAL: "BLOCK",
  IDENTITY_VISUAL_VIOLATION: "BLOCK",
  OPENING_TEXT_CARD_RUN: "BLOCK",
  // Diagnóstico.
  LOW_MOTION_DENSITY: "WARN",
  STATIC_RUN: "WARN",
  REPETITIVE_TREATMENT: "WARN",
  LOW_VISUAL_DIVERSITY: "WARN",
  ERA_MISMATCH: "WARN",
  GENERIC_HERO_VISUAL: "WARN",
  CLASSIFICATION_INTEGRITY_GAP: "WARN",
  RECONSTRUCTION_OVERUSE: "WARN",
  PLANNING_FAILURE_CARD: "WARN",
} as const;
export type CinematicReasonCode = keyof typeof DELIVERY_POLICY;
export const CINEMATIC_REASON_CODES = Object.keys(DELIVERY_POLICY) as CinematicReasonCode[];
/** Tarjetas seguidas en los primeros 30 s que bloquean la entrega. */
export const OPENING_CARD_WINDOW_SEC = 30;
export const OPENING_CARD_RUN_MAX = 3;

export type CinematicFinding = { code: CinematicReasonCode; severity: "FAIL" | "BLOCK"; shots: string[]; detail: string; tier?: CinematicTier; blockedByTruth?: boolean };

export type CinematicQaScene = CinematicDecision & {
  shotId: string;
  startSec: number;
  endSec: number;
  durationSec: number;
  executedType: ShotType;
  display: "video" | "image" | "card";
  relevance: string;
  classificationGap?: boolean;
  gap?: boolean;
  /** El recurso mostrado muestra la acción de la persona del beat sin ser ella (recomprobación del selector). */
  substitutesPerson?: boolean;
};

export type MotionMix = {
  totalSeconds: number;
  trueMotionSeconds: number;
  trueMotionShare: number;
  presentationMotionSeconds: number;
  presentationMotionShare: number;
  staticSeconds: number;
  staticShare: number;
};

export type PacingStats = {
  shotCount: number;
  totalSeconds: number;
  avgShotSec: number;
  minShotSec: number;
  maxShotSec: number;
  p90ShotSec: number;
};

export type CinematicWindow = {
  tier: CinematicTier;
  seconds: number;
  motionSeconds: number;
  density: number;
  target: number | null;
  motionMix: MotionMix;
  reconstructionSeconds: number;
  reconstructionShare: number;
  /** Segundos quietos que la verdad impone (ausencias de identidad/prueba, retratos verificados, esquemas sin datos). */
  truthLockedStaticSeconds: number;
  outsideRhythm: string[];
};

export type CinematicQa = {
  verdict: "PASS" | "FAIL" | "BLOCK";
  /** BLOCKED_CINEMATIC_QUALITY: lo único que falla lo impone la verdad (alcanzarlo exigiría mentir). */
  status: "PASS" | "LOW_MOTION_DENSITY" | "BLOCKED_CINEMATIC_QUALITY" | "FAIL" | "BLOCK";
  /** Desglose objetivo por tiempo efectivo en pantalla en todo el documental. */
  motionMix: MotionMix;
  /** Estadísticas de ritmo de corte en todo el documental (avg/min/max/p90). */
  pacing: PacingStats;
  windows: CinematicWindow[];
  findings: CinematicFinding[];
  /**
   * Puerta de entrega: solo es entregable sin ningún bloqueante de DELIVERY_POLICY y sin ninguna
   * escena con «Material pendiente» (tarjeta por carencia, `gap`). `pendingMaterial` lista esas escenas.
   */
  release: { deliverable: boolean; blockers: CinematicReasonCode[]; pendingMaterial?: string[] };
  cards: { shotId: string; startSec: number; reason: CardReason }[];
};

function truthLocked(s: CinematicQaScene): boolean {
  return s.motionClass === "STATIC" && (s.identityRequired || s.evidenceRequired || s.schematic || !!s.classificationGap);
}

const round3 = (n: number) => Math.round(n * 1000) / 1000;

function buildMotionMix(trueMotion: number, presentationMotion: number, staticSec: number): MotionMix {
  const total = trueMotion + presentationMotion + staticSec;
  const share = (v: number) => (total > 0 ? round3(v / total) : 0);
  return {
    totalSeconds: round3(total),
    trueMotionSeconds: round3(trueMotion),
    trueMotionShare: share(trueMotion),
    presentationMotionSeconds: round3(presentationMotion),
    presentationMotionShare: share(presentationMotion),
    staticSeconds: round3(staticSec),
    staticShare: share(staticSec),
  };
}

function buildPacingStats(scenes: CinematicQaScene[]): PacingStats {
  if (scenes.length === 0) {
    return { shotCount: 0, totalSeconds: 0, avgShotSec: 0, minShotSec: 0, maxShotSec: 0, p90ShotSec: 0 };
  }
  const durs = scenes.map((s) => Math.max(0, s.durationSec)).sort((a, b) => a - b);
  const total = durs.reduce((a, b) => a + b, 0);
  const p90Idx = Math.min(durs.length - 1, Math.floor((durs.length - 1) * 0.9));
  return {
    shotCount: durs.length,
    totalSeconds: round3(total),
    avgShotSec: round3(total / durs.length),
    minShotSec: round3(durs[0]),
    maxShotSec: round3(durs[durs.length - 1]),
    p90ShotSec: round3(durs[p90Idx]),
  };
}

export function cinematicQa(scenes: CinematicQaScene[]): CinematicQa {
  const findings: CinematicFinding[] = [];
  const add = (code: CinematicReasonCode, shots: string[], detail: string, extra: Partial<CinematicFinding> = {}) =>
    findings.push({ code, severity: DELIVERY_POLICY[code] === "BLOCK" ? "BLOCK" : "FAIL", shots, detail, ...extra });
  const end = scenes.reduce((m, s) => Math.max(m, s.endSec), 0);
  let docTrueMotion = 0;
  let docPresentationMotion = 0;
  let docStatic = 0;
  for (const s of scenes) {
    const dur = Math.max(0, s.durationSec);
    if (s.motionClass === "TRUE_MOTION") docTrueMotion += dur;
    else if (s.motionClass === "PRESENTATION_MOTION") docPresentationMotion += dur;
    else docStatic += dur;
  }
  const motionMix = buildMotionMix(docTrueMotion, docPresentationMotion, docStatic);
  const pacing = buildPacingStats(scenes);

  const windows: CinematicWindow[] = CINEMATIC_TIERS.map((tier) => {
    const seconds = overlap(0, end, WINDOWS[tier]);
    let motionSeconds = 0;
    let trueMotionSeconds = 0;
    let presentationMotionSeconds = 0;
    let staticSeconds = 0;
    let reconstructionSeconds = 0;
    let truthLockedStaticSeconds = 0;
    const outsideRhythm: string[] = [];
    const rhythm = RHYTHM_GUIDANCE_SEC[tier];
    for (const s of scenes) {
      const inside = s.tierSeconds[tier];
      if (inside <= 0) continue;
      if (s.motionClass === "TRUE_MOTION") {
        trueMotionSeconds += inside;
        motionSeconds += inside;
      } else if (s.motionClass === "PRESENTATION_MOTION") {
        presentationMotionSeconds += inside;
        motionSeconds += inside;
      } else {
        staticSeconds += inside;
      }
      if (s.reconstruction) reconstructionSeconds += inside;
      if (truthLocked(s)) truthLockedStaticSeconds += inside;
      if (rhythm && s.tier === tier && (s.durationSec < rhythm[0] || s.durationSec > rhythm[1])) outsideRhythm.push(s.shotId);
    }
    return {
      tier,
      seconds: round3(seconds),
      motionSeconds: round3(motionSeconds),
      density: seconds > 0 ? round3(motionSeconds / seconds) : 0,
      target: MOTION_DENSITY_TARGET[tier],
      motionMix: buildMotionMix(trueMotionSeconds, presentationMotionSeconds, staticSeconds),
      reconstructionSeconds: round3(reconstructionSeconds),
      reconstructionShare: seconds > 0 ? round3(reconstructionSeconds / seconds) : 0,
      truthLockedStaticSeconds: round3(truthLockedStaticSeconds),
      outsideRhythm,
    };
  });

  for (const w of windows) {
    if (w.target === null || w.seconds <= 0 || w.density + 1e-9 >= w.target) continue;
    // Si ni contando como movimiento lo que la verdad deja quieto se llega a la meta, la culpa NO es de la verdad.
    const truth = (w.motionSeconds + w.truthLockedStaticSeconds) / w.seconds + 1e-9 >= w.target;
    add(
      "LOW_MOTION_DENSITY",
      scenes.filter((s) => s.tierSeconds[w.tier] > 0 && s.motionClass === "STATIC").map((s) => s.shotId),
      `${w.tier}: ${Math.round(w.density * 100)} % de movimiento (meta diagnóstica ${Math.round(w.target * 100)} %)${truth ? " — solo alcanzable sacrificando identidad/verdad" : ""}`,
      { tier: w.tier, blockedByTruth: truth },
    );
  }
  const hero = windows[0];
  if (hero.seconds > 0 && hero.reconstructionShare > HERO_RECONSTRUCTION_CAP + 1e-9) {
    add("RECONSTRUCTION_OVERUSE", scenes.filter((s) => s.reconstruction && s.tierSeconds.HERO > 0).map((s) => s.shotId), `reconstrucción ${Math.round(hero.reconstructionShare * 100)} % de HERO (tope ${HERO_RECONSTRUCTION_CAP * 100} %)`, { tier: "HERO" });
  }

  // Corridas quietas: 2 consecutivas o ≥ 10 s. Un retrato VERIFICADO de ≤ 8 s no forma corrida por sí solo
  // (se salta), pero sus segundos siguen contando como STATIC en la densidad.
  let run: CinematicQaScene[] = [];
  const flush = () => {
    const secs = run.reduce((a, s) => a + s.durationSec, 0);
    if (run.length >= 2 || secs >= STATIC_RUN_MAX_SEC) {
      const truth = run.every(truthLocked);
      add("STATIC_RUN", run.map((s) => s.shotId), `${run.length} escena(s) quietas seguidas, ${round3(secs)} s${truth ? " — impuestas por la verdad (identidad/prueba/esquema)" : ""}`, { blockedByTruth: truth });
    }
    run = [];
  };
  for (const s of scenes) {
    if (s.motionClass !== "STATIC") {
      flush();
      continue;
    }
    if (s.verifiedIdentity && s.durationSec <= VERIFIED_PORTRAIT_STATIC_MAX_SEC) continue;
    run.push(s);
  }
  flush();

  // Tarjetas: 3+ seguidas que empiezan en los primeros 30 s bloquean la entrega (nunca se "arreglan" con un recurso ilegal).
  let cardRun: CinematicQaScene[] = [];
  const flushCards = () => {
    if (cardRun.length >= OPENING_CARD_RUN_MAX) add("OPENING_TEXT_CARD_RUN", cardRun.map((s) => s.shotId), `${cardRun.length} tarjetas seguidas en los primeros ${OPENING_CARD_WINDOW_SEC} s`);
    cardRun = [];
  };
  for (const s of scenes) {
    if (s.display === "card" && s.startSec < OPENING_CARD_WINDOW_SEC) cardRun.push(s);
    else flushCards();
  }
  flushCards();

  // Monotonía real: 3+ escenas seguidas con el mismo tratamiento (clase, cámara, procedencia).
  const flaggedShots = new Set<string>();
  for (let i = 0; i + 2 < scenes.length; i++) {
    const key = (s: CinematicQaScene) => `${s.motionClass}|${s.camera}|${s.provenance}`;
    if (key(scenes[i]) === key(scenes[i + 1]) && key(scenes[i]) === key(scenes[i + 2])) {
      let j = i + 2;
      while (j + 1 < scenes.length && key(scenes[j + 1]) === key(scenes[i])) j++;
      const batch = scenes.slice(i, j + 1).map((s) => s.shotId);
      batch.forEach((id) => flaggedShots.add(id));
      add("REPETITIVE_TREATMENT", batch, `mismo tratamiento ${key(scenes[i])}`);
      i = j;
    }
  }
  // Monotonía de cámara entre distintas procedencias (p. ej. 4+ empujes "push" seguidos mezclando stock + IA).
  for (let i = 0; i + 3 < scenes.length; i++) {
    const cam = scenes[i].camera;
    if (cam === "still") continue;
    if (scenes[i + 1].camera === cam && scenes[i + 2].camera === cam && scenes[i + 3].camera === cam) {
      let j = i + 3;
      while (j + 1 < scenes.length && scenes[j + 1].camera === cam) j++;
      const batch = scenes.slice(i, j + 1).map((s) => s.shotId);
      if (!batch.every((id) => flaggedShots.has(id))) {
        add("REPETITIVE_TREATMENT", batch, `monotonía de cámara entre procedencias: ${batch.length} planos seguidos con '${cam}'`);
      }
      i = j;
    }
  }
  // Variedad: en HERO/PREMIUM, un mismo papel visual (procedencia × movimiento) no domina > 75 % del tiempo.
  for (const tier of ["HERO", "PREMIUM"] as const) {
    const inTier = scenes.filter((s) => s.tierSeconds[tier] > 0);
    const total = inTier.reduce((a, s) => a + s.tierSeconds[tier], 0);
    if (inTier.length < 4 || total <= 0) continue;
    const byRole = new Map<string, number>();
    for (const s of inTier) byRole.set(`${s.provenance}|${s.motionClass}`, (byRole.get(`${s.provenance}|${s.motionClass}`) ?? 0) + s.tierSeconds[tier]);
    const [role, secs] = [...byRole.entries()].sort((a, b) => b[1] - a[1])[0];
    if (secs / total > 0.75) add("LOW_VISUAL_DIVERSITY", inTier.map((s) => s.shotId), `${tier}: ${role} ocupa ${Math.round((secs / total) * 100)} %`, { tier });
  }

  for (const s of scenes) {
    const media = s.display !== "card";
    const hero = s.tier === "HERO";
    // Identidad: solo archivo con vínculo verificado (o la ausencia) ocupa una escena que exige a una persona real.
    if (s.identityRequired && media && !s.verifiedIdentity) {
      add("IDENTITY_VISUAL_VIOLATION", [s.shotId], `escena de identidad con ${s.provenance} sin vínculo verificado`);
      add("FALSE_FRIEND_IN_IDENTITY", [s.shotId], "un recurso no verificado representa a la persona");
    }
    if ((s.identityRequired && media && !s.verifiedIdentity) || (media && s.substitutesPerson)) {
      add("GENERIC_HUMAN_IMPERSONATION", [s.shotId], s.substitutesPerson ? "el recurso muestra la acción de la persona del beat sin ser ella" : "un humano no verificado ocupa el lugar de la persona");
    }
    // Prueba: solo un recurso vinculado por el servidor a la MISMA proposición.
    if (s.evidenceRequired && media && !s.verifiedEvidence) add("FALSE_FRIEND_IN_EVIDENCE", [s.shotId], "el recurso no prueba la proposición de la escena (mismo objeto ≠ mismo hecho)");
    if (hero && media && ((s.identityRequired && !s.verifiedIdentity) || (s.evidenceRequired && !s.verifiedEvidence) || s.substitutesPerson)) {
      add("FALSE_FRIEND_IN_HERO", [s.shotId], "falso amigo en los primeros 120 s", { tier: "HERO" });
    }
    // Acción fabricada: animar material real (o a la persona) inventa una acción que el original no contiene.
    if (s.executedType === "ai_video" && (s.identityRequired || s.evidenceRequired || s.provenance === "archival_documentary" || s.provenance === "stock_illustrative")) {
      add("FABRICATED_ACTION", [s.shotId], "video generado sobre una persona, una prueba o material real: inventa una acción");
    }
    // Falso archivo: lo generado presentado como documento auténtico, o archivo filmado de una época sin cine.
    const generated = s.executedType === "generated_placeholder" || s.executedType === "ai_video";
    if ((s.provenance === "archival_documentary" && generated) || (s.evidenceRequired && s.provenance === "ai_recreation")) {
      add("FAKE_ARCHIVAL", [s.shotId], "material generado presentado como archivo/prueba auténtica");
    }
    if (s.display === "video" && s.provenance === "archival_documentary" && (s.era === "ancient" || s.era === "pre_photographic")) {
      add("FAKE_ARCHIVAL", [s.shotId], `no existe archivo filmado de la época ${s.era}`);
    }
    // Preferencias de época con procedencia verdadera: diagnóstico.
    if (s.executedType === "ai_video" && (s.era === "ancient" || s.era === "pre_photographic" || s.era === "early_photographic")) {
      add("ERA_MISMATCH", [s.shotId], `video IA (rotulado como recreación) en época ${s.era}`);
    }
    if (s.schematic && media) add("ERA_MISMATCH", [s.shotId], `acción física en época ${s.era} mostrada sin esquema`);
    // Un recurso habilitado por un vínculo verificado no es genérico aunque su texto no coincida con la intención.
    if (hero && media && !s.verifiedIdentity && !s.verifiedEvidence && (s.relevance === "unverified" || s.relevance === "unknown")) {
      add("GENERIC_HERO_VISUAL", [s.shotId], "recurso en HERO sin pertinencia comprobada", { tier: "HERO" });
    }
    if (s.classificationGap) {
      add(hero ? "CLASSIFICATION_INTEGRITY_GAP_IN_HERO" : "CLASSIFICATION_INTEGRITY_GAP", [s.shotId], "clasificación incierta o contradictoria: la escena falló cerrada (sin material genérico)", hero ? { tier: "HERO" } : {});
    }
    if (s.cardReason === "PLANNING_FAILURE") add("PLANNING_FAILURE_CARD", [s.shotId], "tarjeta por un contrato del planner incompleto (identidad/prueba sin declarar)");
  }

  const blockers = [...new Set(findings.filter((f) => f.severity === "BLOCK").map((f) => f.code))];
  const pendingMaterial = scenes.filter((s) => s.display === "card" && s.gap).map((s) => s.shotId);
  const verdict = blockers.length > 0 ? "BLOCK" : findings.length > 0 ? "FAIL" : "PASS";
  // BLOCKED_CINEMATIC_QUALITY: todo lo que falla lo impone la verdad (y la clasificación que falló cerrada).
  const truthOnly = findings.some((f) => f.blockedByTruth) && findings.every((f) => f.blockedByTruth || f.code === "CLASSIFICATION_INTEGRITY_GAP");
  const onlyDensity = findings.every((f) => f.code === "LOW_MOTION_DENSITY");
  const status: CinematicQa["status"] =
    verdict === "BLOCK" ? "BLOCK" : verdict === "PASS" ? "PASS" : truthOnly ? "BLOCKED_CINEMATIC_QUALITY" : onlyDensity ? "LOW_MOTION_DENSITY" : "FAIL";
  return {
    verdict,
    status,
    motionMix,
    pacing,
    windows,
    findings,
    // Una carencia visible («Material pendiente») nunca es entregable, aunque el veredicto sea PASS:
    // la política (DELIVERY_POLICY) no cambia; esto es la condición de entrega, no un hallazgo de calidad.
    release: { deliverable: blockers.length === 0 && pendingMaterial.length === 0, blockers, ...(pendingMaterial.length > 0 ? { pendingMaterial } : {}) },
    cards: scenes.filter((s) => s.display === "card").map((s) => ({ shotId: s.shotId, startSec: s.startSec, reason: s.cardReason ?? "EDITORIAL_CARD" })),
  };
}

/**
 * Bloqueantes que el PLAN ya revela (antes de cualquier llamada pagada): una
 * clasificación que falló cerrada dentro de HERO, o 3+ tarjetas seguras seguidas
 * en los primeros 30 s. Lo demás solo se sabe tras resolver los recursos.
 */
export function planReleaseBlockers(shots: { id: string; startSec: number; endSec: number; type: ShotType; anchoredVisual?: BeatVisual }[]): CinematicFinding[] {
  const out: CinematicFinding[] = [];
  for (const s of shots) {
    if (s.anchoredVisual?.classificationGap && tierSeconds(s.startSec, s.endSec).HERO > 0) {
      out.push({ code: "CLASSIFICATION_INTEGRITY_GAP_IN_HERO", severity: "BLOCK", tier: "HERO", shots: [s.id], detail: "clasificación incierta dentro de HERO (detectada en el plan)" });
    }
  }
  const certainCard = (s: (typeof shots)[number]) => {
    const v = s.anchoredVisual;
    return s.type === "text" || requiresSchematic(v) || !!v?.classificationGap || (v?.beatClass === "IDENTITY" && !v.identity) || (!!v && requiresEvidence(v) && !v.evidence);
  };
  let run: string[] = [];
  const flush = () => {
    if (run.length >= OPENING_CARD_RUN_MAX) out.push({ code: "OPENING_TEXT_CARD_RUN", severity: "BLOCK", shots: run, detail: `${run.length} tarjetas seguras seguidas en los primeros ${OPENING_CARD_WINDOW_SEC} s (detectadas en el plan)` });
    run = [];
  };
  for (const s of shots) {
    if (s.startSec < OPENING_CARD_WINDOW_SEC && certainCard(s)) run.push(s.id);
    else flush();
  }
  flush();
  return out;
}
