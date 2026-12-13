/**
 * Podcast 3.0 — especificación de un episodio de estudio (modos A/B/C). Pura (cliente y servidor), sin red.
 *  A «narracion»: narración cinematográfica con 1–2 voces, imágenes del relato, música por ambiente.
 *  B «avatar»: un avatar que habla (HeyGen) alternado con imágenes/recreaciones; apariciones acotadas por costo.
 *  C «dialogo»: dos participantes (A = avatar del usuario, B = invitado) con voces independientes; planos
 *     individuales, two-shot y sobre el hombro COMPUESTOS por FFmpeg a partir de clips renderizados por separado.
 * Principio editorial: VERACIDAD NARRATIVA > CALIDAD > CONSISTENCIA > COSTO > VELOCIDAD.
 */
import { z } from "zod";
import { canUsePrivateVoice, isPrivateVoice, parsePrivateVoiceGrants, visibleVoices, type VoiceViewer } from "@/lib/voices/private-voices";
import type { AccountVoice } from "@/lib/podcast/voices";
import { catalogHost, hostBelowFaceRatio } from "./catalog";
import { MIN_BELOW_FACE_RATIO } from "./studios";

export const STUDIO_VERSION = "podcast-studio/3" as const;
export const MODES = ["narracion", "avatar", "dialogo"] as const;
export type StudioMode = (typeof MODES)[number];
export const MOODS = ["misterio", "suspenso", "epico", "documental", "relajante", "inspirador", "tension", "nostalgico"] as const;
export type Mood = (typeof MOODS)[number];
/** Estudios compartidos (studios.ts) y, al final, los escenarios anteriores (solo para leer episodios ya guardados). */
export const SETS = ["moderno", "calido", "minimalista", "estudio_oscuro", "estudio_calido", "biblioteca", "neon"] as const;
export type StudioSet = (typeof SETS)[number];
export const AMBIENTS = ["ninguno", "lluvia", "viento", "noche"] as const;
/** Voz privada El Duro (clon del dueño): nunca se sustituye por otra. */
export const EL_DURO_VOICE_ID = "CeFSZuaHs4SxcBxb9nCr";

export const MODE_LABEL: Record<StudioMode, string> = {
  narracion: "Narración cinematográfica",
  avatar: "Un avatar presentador",
  dialogo: "Conversación entre dos participantes",
};
export const MOOD_LABEL: Record<Mood, string> = {
  misterio: "Misterio", suspenso: "Suspenso", epico: "Épico", documental: "Documental", relajante: "Relajante",
  inspirador: "Inspirador", tension: "Tensión", nostalgico: "Nostálgico",
};
export const SET_LABEL: Record<StudioSet, string> = {
  moderno: "Moderno", calido: "Cálido", minimalista: "Minimalista",
  estudio_oscuro: "Estudio oscuro", estudio_calido: "Estudio cálido", biblioteca: "Biblioteca", neon: "Neón",
};

const VoiceId = z.string().regex(/^[A-Za-z0-9_-]{4,64}$/);
export const StudioParticipant = z.object({
  id: z.enum(["A", "B"]),
  name: z.string().trim().min(1).max(60),
  role: z.string().trim().max(120).default(""),
  /** Podcast 2.1 estudio: identidad del participante (guía de voz/actuación del guion; no cambia la voz elegida). */
  gender: z.enum(["femenino", "masculino", "neutro"]).default("neutro"),
  style: z.string().trim().max(80).default(""),
  personality: z.string().trim().max(160).default(""),
  voice_id: VoiceId,
  voice_kind: z.enum(["sintetica", "clonada"]).default("sintetica"),
  /** Avatar existente del usuario (id interno o del proveedor), o "foto" con consentimiento explícito. */
  avatar: z.discriminatedUnion("kind", [
    z.object({ kind: z.literal("ninguno") }),
    z.object({ kind: z.literal("existente"), avatar_id: z.string().min(1).max(200) }),
    /** Anfitrión del catálogo de Atomicvid (catalog.ts): rostro, voz y estilo fijos; personaje virtual, sin consentimiento de terceros. */
    z.object({ kind: z.literal("catalogo"), host_id: z.enum(["valeria", "ximena", "victor"]) }),
    z.object({ kind: z.literal("foto"), photo_path: z.string().min(1).max(400).regex(/^[^.][^\0]*$/).refine((p) => !p.includes(".."), "Ruta inválida"), consent: z.object({ given: z.literal(true), at: z.string(), text: z.string().min(10) }) }),
  ]).default({ kind: "ninguno" }),
});
export type StudioParticipant = z.infer<typeof StudioParticipant>;

export const StudioSpec = z.object({
  version: z.literal(STUDIO_VERSION),
  mode: z.enum(MODES),
  title: z.string().trim().min(1).max(200),
  language: z.enum(["es", "en"]).default("es"),
  topic: z.string().trim().max(2_000).default(""),
  // 60 min con nombres de 60 caracteres no cabe en 30.000: 45 min realistas ya pasan de ahí y el peor caso de 60 min ronda 130.000.
  script: z.string().trim().min(20, "Todavía no hay guion. Escribe tu idea en «¿Cuál es tu idea?» y pulsa «Escribir la conversación con IA» (paso 4) (o escribe el texto del episodio). No se hizo ningún cargo.").max(140_000, "El guion supera los 140.000 caracteres: divide el episodio en dos."),
  /**
   * Turnos estructurados de la conversación (los escribe la IA de Atomivid; incidente 2026-12-12). Opcional: si el cuadro
   * «Guion» ya no coincide con ellos (la persona lo editó), manda el texto. Ver dialogue.ts.
   */
  dialogue: z.array(z.object({ speaker: z.enum(["A", "B"]), text: z.string().trim().min(1).max(20_000) })).min(2).max(1_200).optional(),
  target_minutes: z.number().min(1).max(60),
  /** Minutos que pidió la persona cuando aceptó una duración menor (la real del guion); `target_minutes` es lo prometido. */
  requested_minutes: z.number().min(1).max(60).optional(),
  participants: z.array(StudioParticipant).min(1).max(2),
  visual: z.object({
    set: z.enum(SETS).default("moderno"),
    swap_sides: z.boolean().default(false),
    subtitles: z.boolean().default(true),
    /** Proporción de turnos en que aparece el avatar (B/C) y máximo de segundos por aparición: controlan el costo. */
    avatar_frequency: z.number().min(0).max(1).default(0.5),
    avatar_max_seconds: z.number().min(3).max(120).default(20),
    /** Límite ACUMULADO de segundos facturables de avatar en todo el episodio (HeyGen). Ausente = episodios anteriores. */
    avatar_total_seconds: z.number().min(0).max(3600).optional(),
    /** Máximo de clips de avatar (llamadas a HeyGen) del episodio, fijado al crear según la cuota disponible. */
    avatar_clips_max: z.number().int().min(0).max(500).optional(),
    recreations: z.boolean().default(true),
    /** Proveedor visual elegido: nunca se sustituye en silencio (ver studio.ts). «pexels» solo para leer episodios anteriores. */
    provider: z.enum(["pexels", "recraft", "solo_set"]).default("recraft"),
  }),
  music: z.object({
    enabled: z.boolean().default(true),
    mood: z.enum([...MOODS, "auto"] as const).default("auto"),
    volume_db: z.number().min(-40).max(-12).default(-22),
    stings: z.boolean().default(true),
    ambient: z.enum(AMBIENTS).default("ninguno"),
    intensity: z.enum(["suave", "media", "alta"]).default("media"),
    intro: z.boolean().default(true),
    outro: z.boolean().default(true),
    ducking: z.boolean().default(true),
  }),
  format: z.enum(["16:9", "9:16"]).default("16:9"),
  audio_export: z.enum(["mp3", "wav"]).default("mp3"),
  /** Entrega: «video» (MP4 + audio) o «audio» (solo el archivo de audio; no se renderiza video ni se buscan imágenes). Solo audio exige modo narración. */
  output: z.enum(["video", "audio"]).default("video"),
  budget_usd: z.number().min(0).max(500),
});
export type StudioSpec = z.infer<typeof StudioSpec>;

export type SpecIssue = { field: string; message: string };

/** Valida reglas de negocio que el esquema no expresa (participantes por modo, voces visibles, El Duro, consentimiento). */
export function validateSpec(spec: StudioSpec, voices: AccountVoice[], viewer: VoiceViewer, env: Record<string, string | undefined> = process.env): SpecIssue[] {
  const out: SpecIssue[] = [];
  const need = spec.mode === "dialogo" ? 2 : spec.mode === "avatar" ? 1 : null;
  if (need && spec.participants.length !== need) out.push({ field: "participants", message: need === 2 ? "La conversación necesita exactamente dos participantes." : "El modo avatar usa un solo participante." });
  if (spec.output === "audio" && spec.mode !== "narracion") out.push({ field: "output", message: "Solo audio está disponible en el modo narración (los avatares necesitan video)." });
  if (new Set(spec.participants.map((p) => p.id)).size !== spec.participants.length) out.push({ field: "participants", message: "Participantes repetidos." });
  const visible = visibleVoices(voices, viewer, env);
  for (const p of spec.participants) {
    const v = voices.find((x) => x.voiceId === p.voice_id);
    if (p.voice_id === EL_DURO_VOICE_ID && !canUsePrivateVoice(EL_DURO_VOICE_ID, viewer, env)) out.push({ field: `voice_${p.id}`, message: "La voz El Duro no está autorizada para esta cuenta; no se sustituye por otra." });
    else if (!visible.some((x) => x.voiceId === p.voice_id)) out.push({ field: `voice_${p.id}`, message: `La voz elegida para ${p.name} no está disponible.` });
    else if (v && isPrivateVoice(v) && !canUsePrivateVoice(v.voiceId, viewer, env)) out.push({ field: `voice_${p.id}`, message: "Voz privada no autorizada." });
    if ((spec.mode === "avatar" || spec.mode === "dialogo") && p.avatar.kind === "ninguno") out.push({ field: `avatar_${p.id}`, message: `Elige un avatar para ${p.name}.` });
    if (p.avatar.kind === "foto" && !p.avatar.consent?.given) out.push({ field: `avatar_${p.id}`, message: "Falta el consentimiento explícito para crear el avatar desde la foto." });
    if (p.avatar.kind === "catalogo") {
      const host = catalogHost(p.avatar.host_id);
      // La voz de un anfitrión del catálogo es la suya: elegirlo la carga y no se cambia por otra.
      if (host && p.voice_id !== host.voiceId) out.push({ field: `voice_${p.id}`, message: `${host.name} habla con su propia voz; no se puede cambiar.` });
      // Antes de cualquier cobro: un presentador del catálogo cuyo retrato no baja hasta la mesa del estudio se vería como un
      // busto flotando (episodio 5b616e40). Falla fuerte aquí, no después de generar el video.
      if (host && hostBelowFaceRatio(host) < MIN_BELOW_FACE_RATIO) out.push({ field: `avatar_${p.id}`, message: `El retrato de ${host.name} no llega hasta la mesa del estudio (${hostBelowFaceRatio(host).toFixed(2)} < ${MIN_BELOW_FACE_RATIO} alturas de cara bajo el rostro). Elige otro presentador.` });
    }
  }
  if (spec.mode === "dialogo" && spec.participants.length === 2 && spec.participants[0].voice_id === spec.participants[1].voice_id) out.push({ field: "voice_B", message: "Los dos participantes necesitan voces distintas." });
  return out;
}

/**
 * Voces para la UI. El Duro: si NO hay concesión configurada para nadie (falta PRIVATE_VOICE_GRANTS), se muestra
 * «No disponible» para que el dueño sepa por qué (nunca se sustituye). Si está concedida a otra cuenta, se oculta
 * a las demás (privacidad).
 */
export type VoiceChoice = { voiceId: string; name: string; available: boolean; note: string | null; kind: "sintetica" | "clonada" };

export function voiceAvailability(voices: AccountVoice[], viewer: VoiceViewer, env: Record<string, string | undefined> = process.env): VoiceChoice[] {
  const visible = visibleVoices(voices, viewer, env);
  const list: VoiceChoice[] = visible.map((v) => ({ voiceId: v.voiceId, name: v.name, available: true, note: isPrivateVoice(v) ? "Voz clonada" : null, kind: isPrivateVoice(v) ? "clonada" : "sintetica" }));
  // Sin concesión para nadie: la fila sigue visible y deshabilitada (el dueño ve el motivo). Si la concesión es de otra cuenta, no se añade.
  if (!list.some((v) => v.voiceId === EL_DURO_VOICE_ID) && !parsePrivateVoiceGrants(env.PRIVATE_VOICE_GRANTS).has(EL_DURO_VOICE_ID)) list.push({ voiceId: EL_DURO_VOICE_ID, name: "El Duro (Hans)", available: false, note: "No disponible: requiere autorización (PRIVATE_VOICE_GRANTS).", kind: "clonada" });
  return list;
}
