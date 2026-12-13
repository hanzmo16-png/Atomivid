/** Podcast 2.1 Estudio — estado del asistente de 10 pasos (puro: cliente y pruebas). Borrador persistido en localStorage
 * (y el episodio creado, en el servidor): volver atrás o recargar no pierde la configuración. */
import type { Mood, StudioMode, StudioSet } from "./spec";
import { normalizeDialogue } from "./dialogue";
import { DURATION_TOLERANCE, OPEN_CLOSE_SECONDS, SPOKEN_CHARS_PER_SECOND, TURN_GAP_SECONDS } from "./script";
import { STUDIO_IDS, legacyStudio } from "./studios";
import { catalogHost, type CatalogHost } from "./catalog";
import { DRAFT_RECOVERY_KEY, parseRecovery } from "./draft-recovery";

export const WIZARD_STORAGE_KEY = "atomivid.podcast.asistente.v2";
/** Tope por episodio que el servidor y la BD hacen cumplir (STUDIO_MAX_AUTHORIZED_USD en api.ts; CHECK ≤ 50 en 140000).
 * El asistente lo aplica ya en «Presupuesto» para no dejar avanzar hasta un 402 al final del recorrido. */
export const STUDIO_BUDGET_MAX_USD = 50;
export const STEPS = ["Modalidad", "Tema", "Participantes", "Voces", "Avatares", "Música", "Visuales", "Presupuesto", "Vista previa", "Generación"] as const;
export const STEP = { modalidad: 0, tema: 1, participantes: 2, voces: 3, avatares: 4, musica: 5, visuales: 6, presupuesto: 7, vista: 8, generacion: 9 } as const;
/**
 * Rediseño 2026-12-12 (4 pasos): 1 CONTENIDO (título, idea, duración, idioma y modalidad; sin cuadro de guion con
 * etiquetas a la vista), 2 PRESENTADORES (tarjetas, avatares guardados primero, voz asignada sola), 3 ESTILO AUDIOVISUAL
 * (estudio, formato y reparto avatar/imágenes) y 4 REVISAR Y GENERAR. La conversación con IA se escribe en el paso 4,
 * DESPUÉS de mostrar su costo y con los nombres reales ya elegidos (episodio 51883d1c salió con «Anfitrión/Invitado»).
 * Los pasos internos (STEP) siguen siendo la unidad de validación: los borradores viejos abren en la pantalla de su paso.
 * `d.step` guarda la primera sección de la pantalla actual (o «generacion» cuando ya se pidió producir).
 */
export const SCREENS = ["Contenido", "Presentadores", "Estilo audiovisual", "Revisar y generar"] as const;
export const SCREEN_SECTIONS: readonly (readonly number[])[] = [
  [STEP.modalidad, STEP.tema],
  [STEP.participantes, STEP.voces, STEP.avatares],
  [STEP.visuales, STEP.musica],
  [STEP.presupuesto, STEP.vista, STEP.generacion],
];
export const screenOf = (step: number): number => Math.max(0, SCREEN_SECTIONS.findIndex((g) => g.includes(step)));
export const screenStart = (screen: number): number => SCREEN_SECTIONS[Math.min(Math.max(0, screen), SCREENS.length - 1)][0];
/**
 * Modalidad visible para el usuario → modo del estudio.
 *  A «audio»: solo audio (1–2 voces, música opcional, MP3/WAV); NO se renderiza video.
 *  B «visual»: narración audiovisual con imágenes relacionadas, transiciones y música → MP4 + audio.
 *  C «avatar» / «dialogo»: uno o dos avatares con lip-sync alternados con imágenes → MP4 + audio.
 */
export type Modality = "audio" | "visual" | "avatar" | "dialogo";
export const MODALITIES: readonly Modality[] = ["audio", "visual", "avatar", "dialogo"];
export const MODALITY_LABEL: Record<Modality, string> = { audio: "Solo audio", visual: "Narración con imágenes (video)", avatar: "Presentador con avatar", dialogo: "Conversación con dos avatares" };
export const INTENSITY_DB = { suave: -28, media: -22, alta: -17 } as const;
export const modalityToMode = (m: Modality): StudioMode => (m === "audio" || m === "visual" ? "narracion" : m);
export type AvatarChoice = { kind: "ninguno" } | { kind: "existente"; avatar_id: string } | { kind: "foto"; photo_path: string; consent: boolean; consent_at: string | null } | { kind: "catalogo"; host_id: CatalogHost["id"] };
/** `host`: anfitrión del catálogo (su voz y su avatar vienen con él); null = personalizado (voz y avatar propios). */
export type WizardParticipant = { name: string; role: string; gender: "femenino" | "masculino" | "neutro"; style: string; personality: string; voice_id: string; voice_kind: "sintetica" | "clonada"; avatar: AvatarChoice; host?: CatalogHost["id"] | null };
export type WizardDraft = {
  step: number; modality: Modality | null; mode: StudioMode | null; language: "es" | "en"; provider: "recraft" | "solo_set";
  intensity: "suave" | "media" | "alta"; intro: boolean; outro: boolean; ducking: boolean; title: string; topic: string; script: string; minutes: number; count: 1 | 2;
  participants: [WizardParticipant, WizardParticipant];
  set: StudioSet; swap: boolean; subtitles: boolean; avatarFrequency: number; avatarMaxSeconds: number; recreations: boolean;
  /** Minutos ACUMULADOS de avatar facturable de todo el episodio (HeyGen). El resto se cubre con imágenes cinematográficas. */
  avatarMinutes: number;
  musicEnabled: boolean; mood: Mood | "auto"; volumeDb: number; stings: boolean; ambient: "ninguno" | "lluvia" | "viento" | "noche";
  format: "16:9" | "9:16"; audioExport: "mp3" | "wav"; budgetUsd: number; authorized: boolean; episodeId: string | null; draftId?: string | null;
  /** Configuración con la que se creó `draftId`/`episodeId` (specKey). Si cambia, el borrador suelta ese episodio. */
  boundSpec?: string | null;
  /** Guion con IA en curso (escaleta y bloques ya escritos): permite continuar desde el último bloque válido tras un
   *  error o una recarga. Lo valida el servidor en cada paso; null = ninguno en curso. */
  scriptJob?: unknown | null;
  /** Turnos estructurados de la conversación que escribió Atomivid (contrato de dialogue.ts). Si el cuadro «Guion» se
   *  edita, dejan de coincidir y manda el texto (con reparación determinista). */
  dialogue?: { speaker: "A" | "B"; text: string }[] | null;
  /** Clave de idempotencia del borrador que se va a crear (doble clic / reintento → el mismo borrador). */
  createKey?: string | null;
  /** Reparto automático de minutos de avatar/imágenes (true en borradores nuevos; los viejos conservan su valor). */
  avatarMinutesAuto?: boolean;
  /** La persona ya eligió o cambió presentadores en este borrador: los presentadores por defecto de la cuenta no vuelven a aplicarse. */
  hostsChosen?: boolean;
};
const P = (name: string): WizardParticipant => ({ name, role: "", gender: "neutro", style: "", personality: "", voice_id: "", voice_kind: "sintetica", avatar: { kind: "ninguno" }, host: null });

/** Elegir un anfitrión del catálogo carga su nombre, estilo, voz y avatar (no hay que escoger voz). */
export function withHost(p: WizardParticipant, hostId: CatalogHost["id"]): WizardParticipant {
  const h = catalogHost(hostId);
  if (!h) return p;
  return { ...p, host: h.id, name: h.name, role: h.role, gender: h.gender, style: h.style, personality: h.personality, voice_id: h.voiceId, voice_kind: "sintetica", avatar: { kind: "catalogo", host_id: h.id } };
}
/** Volver a «Personalizado»: se quitan la voz y el avatar del anfitrión (la configuración propia se elige aparte). */
export function withoutHost(p: WizardParticipant): WizardParticipant {
  if (!p.host) return p;
  return { ...p, host: null, voice_id: "", voice_kind: "sintetica", avatar: { kind: "ninguno" } };
}

/** Clon privado concedido → «clonada»; catálogo o id vacío → «sintetica». La UI y el envío usan la misma regla. */
export function voiceKindFor(voiceId: string, catalog: readonly { voiceId: string; kind?: "sintetica" | "clonada" }[]): "sintetica" | "clonada" {
  if (!voiceId) return "sintetica";
  return catalog.find((v) => v.voiceId === voiceId)?.kind === "clonada" ? "clonada" : "sintetica";
}

export function withVoiceKinds(d: WizardDraft, catalog: readonly { voiceId: string; kind?: "sintetica" | "clonada" }[]): WizardDraft {
  const participants = d.participants.map((p) => {
    if (!p.voice_id) return p.voice_kind === "sintetica" ? p : { ...p, voice_kind: "sintetica" as const };
    const known = catalog.find((v) => v.voiceId === p.voice_id);
    // Catálogo vacío o aún sin esta voz: no degradar un clon ya guardado (un fallo al listar voces no debe reescribir el borrador).
    if (!known) return p;
    const voice_kind = known.kind === "clonada" ? "clonada" : "sintetica";
    return voice_kind === p.voice_kind ? p : { ...p, voice_kind };
  }) as WizardDraft["participants"];
  if (participants.every((p, i) => p === d.participants[i])) return d;
  return { ...d, participants };
}
/** Minutos de avatar por defecto y máximo seleccionable (el resto del episodio va con imágenes). */
export const DEFAULT_AVATAR_MINUTES = 3;
export const AVATAR_MINUTES_MAX = 10;
/** Segundos facturables de avatar del episodio según el asistente (nunca más que la duración). */
export const avatarCapSeconds = (d: Pick<WizardDraft, "avatarMinutes" | "minutes">) => Math.round(Math.max(0, Math.min(d.avatarMinutes, AVATAR_MINUTES_MAX, d.minutes)) * 60);
export const defaultDraft = (): WizardDraft => ({ step: 0, modality: null, mode: null, language: "es", provider: "recraft", intensity: "media", intro: true, outro: true, ducking: true, title: "", topic: "", script: "", minutes: 5, count: 1, participants: [P("Anfitrión"), P("Invitado")],
  set: "moderno", swap: false, subtitles: true, avatarFrequency: 0.5, avatarMaxSeconds: 20, recreations: true, avatarMinutes: DEFAULT_AVATAR_MINUTES,
  musicEnabled: true, mood: "auto", volumeDb: -22, stings: true, ambient: "ninguno", format: "16:9", audioExport: "mp3", budgetUsd: 10, authorized: false, episodeId: null, avatarMinutesAuto: true });

/**
 * Reparto automático: ~1/6 del episodio con avatar (30 min → 5 de avatar + 25 de imágenes), entre 1 y el máximo
 * facturable. Narración y solo audio: 0 de avatar. Es lo que más rinde por dólar (HeyGen es la línea más cara).
 */
export function autoAvatarMinutes(minutes: number, mode: StudioMode | null): number {
  if (mode !== "avatar" && mode !== "dialogo") return 0;
  const m = Math.max(1, Math.round(Number(minutes) || 0));
  return Math.min(m, AVATAR_MINUTES_MAX, Math.max(1, Math.round(m / 6)));
}
/** Aplica el reparto automático si el borrador lo tiene activo (nunca toca uno ajustado a mano ni uno viejo). */
export function withAutoSplit(d: WizardDraft): WizardDraft {
  if (d.avatarMinutesAuto !== true || (d.mode !== "avatar" && d.mode !== "dialogo")) return d;
  const avatarMinutes = autoAvatarMinutes(d.minutes, d.mode);
  return avatarMinutes === d.avatarMinutes ? d : { ...d, avatarMinutes };
}
/** Reparto visible del episodio: total = minutos con avatar + minutos de imágenes. */
export function durationSplit(d: Pick<WizardDraft, "minutes" | "avatarMinutes" | "mode">): { total: number; avatar: number; visual: number } {
  const total = Math.max(1, Math.round(Number(d.minutes) || 0));
  const avatar = d.mode === "avatar" || d.mode === "dialogo" ? Math.min(total, Math.max(0, Math.min(AVATAR_MINUTES_MAX, Number(d.avatarMinutes) || 0))) : 0;
  return { total, avatar, visual: Math.round((total - avatar) * 10) / 10 };
}
/**
 * Voz por defecto: un participante personalizado sin voz recibe la primera voz disponible de su género (o cualquiera)
 * que no use el otro. Se ve y se cambia en «Presentadores»; nunca se sustituye una voz ya elegida.
 */
export function withDefaultVoices(d: WizardDraft, catalog: readonly { voiceId: string; available: boolean; kind?: "sintetica" | "clonada"; gender?: string | null }[]): WizardDraft {
  const ok = catalog.filter((v) => v.available && v.kind !== "clonada");
  if (!ok.length) return d;
  let changed = false;
  const ps = d.participants.map((p) => ({ ...p })) as WizardDraft["participants"];
  for (let i = 0; i < d.count; i++) {
    const p = ps[i];
    if (p.host || p.voice_id) continue;
    const taken = new Set(ps.slice(0, d.count).map((x) => x.voice_id).filter(Boolean));
    const want = p.gender === "femenino" ? "female" : p.gender === "masculino" ? "male" : null;
    const pick = ok.find((v) => !taken.has(v.voiceId) && (!want || v.gender === want)) ?? ok.find((v) => !taken.has(v.voiceId));
    if (pick) { ps[i] = { ...p, voice_id: pick.voiceId, voice_kind: "sintetica" }; changed = true; }
  }
  return changed ? { ...d, participants: ps } : d;
}

/** Voz «Brian» de ElevenLabs (voz sintética pública; la usó el episodio cfe92253 de Hans). */
export const BRIAN_VOICE_ID = "nPczCjzI2devNBz1zQrb";
/**
 * Preferencia de presentadores por defecto (por cuenta, no global): si la cuenta tiene un avatar guardado cuyo nombre
 * empieza por «Hans», el anfitrión (A) es ese avatar con la voz Brian (si la cuenta la tiene) y la copresentadora (B)
 * es Valeria Montclair del catálogo. Una cuenta sin ese avatar no cambia en nada: sigue con el borrador en blanco.
 */
export const HOST_PREFERENCE = { avatarName: /^hans(?![\p{L}\p{N}])/iu, voiceId: BRIAN_VOICE_ID, coHost: "valeria" as CatalogHost["id"] } as const;

/**
 * ¿El borrador sigue sin tocar en cuanto a presentadores? Sí si nadie los eligió o cambió (hostsChosen) y todavía no
 * hay trabajo ni episodio ligado (tema, guion, guion con IA a medias, episodio creado). Un borrador viejo sin la marca y
 * sin trabajo (por ejemplo, uno que dejó a Víctor elegido por una prueba) cuenta como sin tocar: no pisa los valores
 * por defecto. Un borrador con trabajo se respeta tal cual (nunca se cambian los presentadores de un episodio en curso).
 */
export function hostsUntouched(d: WizardDraft): boolean {
  if (d.hostsChosen === true) return false;
  if (d.topic.trim() || d.script.trim() || d.scriptJob || d.episodeId || d.draftId) return false;
  return true;
}

/**
 * Presentadores por defecto de la cuenta (ver HOST_PREFERENCE). Solo cuando hostsUntouched; sin avatar «Hans» listo, sin
 * Valeria en el catálogo o ya elegidos por la persona, devuelve el MISMO borrador. La voz Brian solo si está disponible
 * en la lista de voces de la cuenta; si no, queda sin voz y la regla de voz por defecto elige una masculina.
 */
export function withPreferredHosts(d: WizardDraft, ctx: { avatars: readonly { id: string; name: string }[]; voices: readonly { voiceId: string; available: boolean; kind?: "sintetica" | "clonada" }[]; hosts: readonly { id: string }[] }): WizardDraft {
  if (!hostsUntouched(d)) return d;
  const avatar = ctx.avatars.find((a) => HOST_PREFERENCE.avatarName.test(a.name.trim()));
  if (!avatar || !ctx.hosts.some((h) => h.id === HOST_PREFERENCE.coHost)) return d;
  const b = withHost(P(DEFAULT_NAMES[1]), HOST_PREFERENCE.coHost);
  const brian = ctx.voices.find((v) => v.voiceId === HOST_PREFERENCE.voiceId && v.available && v.kind !== "clonada");
  const a0 = withOwnAvatar(P(DEFAULT_NAMES[0]), avatar, 0, b.name);
  const a: WizardParticipant = { ...a0, role: "Anfitrión", gender: "masculino", ...(brian ? { voice_id: brian.voiceId, voice_kind: "sintetica" as const } : {}) };
  return { ...d, participants: [a, b] };
}

/** Si un cambio del borrador toca a los presentadores (participantes), queda la marca hostsChosen: los de la cuenta no vuelven a aplicarse. */
export function markHostsChosen(prev: WizardDraft, next: WizardDraft): WizardDraft {
  if (next.hostsChosen === true || JSON.stringify(next.participants) === JSON.stringify(prev.participants)) return next;
  return { ...next, hostsChosen: true };
}

/** Carga tolerante: un borrador viejo o corrupto nunca rompe la página (se mezclan con los valores por defecto). */
export function loadDraft(raw: string | null): WizardDraft {
  if (!raw) return defaultDraft();
  try {
    const d = JSON.parse(raw); const base = defaultDraft();
    const out: WizardDraft = { ...base, ...d, participants: [{ ...base.participants[0], ...(d.participants?.[0] ?? {}) }, { ...base.participants[1], ...(d.participants?.[1] ?? {}) }] };
    // Borradores anteriores: Pexels ya no está en el estudio (→ Recraft) y los escenarios de color pasan a su estudio compartido.
    if ((out.provider as string) === "pexels") out.provider = "recraft";
    if (!(STUDIO_IDS as readonly string[]).includes(out.set)) out.set = legacyStudio(out.set);
    // Borradores anteriores al rediseño (sin la marca): conservan sus minutos de avatar tal cual (reparto «a mano»).
    if (typeof d.avatarMinutesAuto !== "boolean") out.avatarMinutesAuto = false;
    // Borradores del asistente de 10 pasos: se abren al inicio de la pantalla que contiene su paso (nada se pierde).
    if (out.step !== STEP.generacion) out.step = screenStart(screenOf(Number(out.step) || 0));
    return out;
  }
  catch { return defaultDraft(); }
}

/** Errores que impiden salir de una pantalla: los de todas sus secciones (la autorización del cargo se pide al producir). */
export function screenErrors(d: WizardDraft, screen: number, ctx: Parameters<typeof stepErrors>[2]): string[] {
  return SCREEN_SECTIONS[screen].filter((s) => s !== STEP.generacion).flatMap((s) => stepErrors(d, s, ctx));
}

/**
 * Formato de 1 o 2 personas, elegible en cualquier modalidad: en video con avatares, 2 personas = conversación
 * (dos avatares) y 1 persona = presentador; en audio y narración, una voz o dos que se alternan.
 */
export function withFormat(d: WizardDraft, count: 1 | 2): WizardDraft {
  if (d.modality === "avatar" || d.modality === "dialogo") {
    const modality = count === 2 ? "dialogo" : "avatar";
    return { ...d, count, modality, mode: modalityToMode(modality) };
  }
  return { ...d, count };
}

/** Errores que impiden avanzar desde un paso (mensajes para personas no técnicas). */
export function stepErrors(d: WizardDraft, step: number, ctx: { unavailableVoices: string[]; providers?: { id: string; available: boolean; reason: string | null }[] }): string[] {
  const e: string[] = [];
  const active = d.participants.slice(0, d.count);
  if (step === STEP.modalidad && !d.modality) e.push("Elige cómo quieres tu podcast.");
  if (step === STEP.tema) {
    if (!d.title.trim()) e.push("Escribe un título.");
    // Conversación: en «Contenido» basta la idea; la conversación se escribe con IA en «Revisar y generar», después de
    // ver su costo. Nunca se pide escribir etiquetas de hablante. Un guion propio (opcional) se valida en el paso 4.
    if (d.mode === "dialogo") { if (!d.script.trim() && d.topic.trim().length < 3) e.push("Escribe tu idea (al menos 3 letras): con ella Atomivid escribe la conversación."); }
    else if (d.script.trim().length < 20) e.push("Escribe o pega el texto del episodio (mínimo 20 caracteres).");
    else if (durationFit(d.script, d.minutes) === "largo") e.push(`El guion dura unos ${estimateMinutes(d.script).toFixed(1)} min y el objetivo es ${d.minutes} min: acórtalo o sube la duración (la voz no se acelera para que quepa).`);
  }
  if (step === STEP.vista && d.mode === "dialogo") {
    // El mismo contrato que el servidor (dialogue.ts), antes de estimar o generar.
    if (!d.script.trim()) e.push("Falta la conversación: pulsa «Escribir la conversación con IA» (ves su costo antes de empezar).");
    else {
      const dlg = normalizeDialogue(d.script, { A: d.participants[0].name.trim() || "A", B: d.participants[1].name.trim() || "B" }, d.dialogue);
      if (!dlg.ok) e.push(dlg.message);
      else if (durationFit(d.script, d.minutes) === "largo") e.push(`El guion dura unos ${estimateMinutes(d.script).toFixed(1)} min y el objetivo es ${d.minutes} min: acórtalo o sube la duración (la voz no se acelera para que quepa).`);
    }
  }
  if (step === STEP.participantes) for (const p of active) if (!p.name.trim()) e.push("Cada participante necesita un nombre.");
  if (step === STEP.voces) {
    for (const p of active) {
      if (p.host) continue; // la voz del anfitrión del catálogo ya viene con él
      if (!p.voice_id) e.push(`Elige una voz para ${p.name}.`);
      else if (ctx.unavailableVoices.includes(p.voice_id)) e.push(`La voz elegida para ${p.name} no está disponible; elige otra.`);
    }
    if (d.count === 2 && active[0].voice_id && active[0].voice_id === active[1].voice_id) e.push("Los dos participantes necesitan voces distintas.");
  }
  if (step === STEP.avatares && d.mode !== "narracion" && active.length === 2 && active[0].avatar.kind === "existente" && active[1].avatar.kind === "existente"
    && active[0].avatar.avatar_id === active[1].avatar.avatar_id) e.push("Los dos participantes tienen el mismo avatar guardado; elige otro para uno de ellos.");
  if (step === STEP.avatares && d.mode !== "narracion") for (const p of active) {
    if (p.avatar.kind === "ninguno") e.push(`Elige un avatar para ${p.name}.`);
    if (p.avatar.kind === "foto" && !p.avatar.consent) e.push(`Marca el consentimiento para crear el avatar de ${p.name} desde su foto.`);
    if (p.avatar.kind === "foto" && !p.avatar.photo_path) e.push(`Sube la foto de ${p.name}.`);
  }
  if (step === STEP.visuales && d.modality !== "audio") {
    const pr = ctx.providers?.find((x) => x.id === d.provider);
    if (pr && !pr.available) e.push(`${pr.reason ?? "Proveedor no disponible."} Elige otro proveedor (no se cambia automáticamente).`);
  }
  if (step === STEP.presupuesto && !(d.budgetUsd > 0)) e.push("Define un presupuesto máximo mayor que cero.");
  if (step === STEP.presupuesto && d.budgetUsd > STUDIO_BUDGET_MAX_USD) e.push(`Por seguridad, un episodio no puede autorizar más de USD ${STUDIO_BUDGET_MAX_USD}. Baja el presupuesto o divide el episodio.`);
  if (step === STEP.generacion && !d.authorized) e.push("Marca la casilla para autorizar el cargo.");
  return e;
}

export const CONSENT_TEXT = "Confirmo que soy la persona de la foto o tengo su permiso expreso, y autorizo crear un avatar digital con ella para este podcast.";

/** Nombres por defecto de los participantes (antes de elegir anfitrión o escribir un nombre). */
export const DEFAULT_NAMES = ["Anfitrión", "Invitado"] as const;
const escapeRe = (x: string) => x.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * Cambia un nombre en el guion: la etiqueta de cada turno («Nombre: …») y las menciones dentro del texto (palabra
 * completa, respetando mayúsculas: «invitado» como palabra común no se toca). Auditoría 2026-10-30 (episodio 51883d1c):
 * el guion se generaba antes de elegir a los participantes y salió con «me acompaña Invitado» y «Gracias a ti,
 * Anfitrión» aunque B era Valeria Montclair.
 */
export function renameInScript(script: string, from: string, to: string): string {
  const a = from.trim(), b = to.trim();
  if (!script || !a || !b || a === b) return script;
  const word = new RegExp(`(?<![\\p{L}\\p{N}])${escapeRe(a)}(?![\\p{L}\\p{N}])`, "gu");
  return script.split("\n").map((line) => line.replace(word, b)).join("\n");
}

/** Mantiene el guion al día con los nombres: si un participante cambia de nombre, el guion lo sigue. */
export function syncScriptNames(prev: WizardDraft, next: WizardDraft): WizardDraft {
  let script = next.script;
  next.participants.forEach((p, i) => {
    const before = prev.participants[i]?.name ?? "";
    if (before.trim() && p.name.trim() && before.trim() !== p.name.trim()) script = renameInScript(script, before, p.name);
  });
  return script === next.script ? next : { ...next, script };
}

/** Palabras de un nombre de avatar que no son el nombre de la persona («Avatar Hans», «Mi avatar de estudio»). */
const GENERIC_NAME_WORDS = new Set(["avatar", "mi", "el", "la", "de", "del", "foto", "estudio", "podcast", "nuevo", "nueva", "presentador", "presentadora"]);
/** Nombre de pila a partir del nombre de un avatar propio («Hans Estudio podcast» → «Hans», «Avatar Hans» → «Hans»). */
export function firstNameOf(avatarName: string): string {
  const w = avatarName.trim().split(/\s+/).find((x) => !GENERIC_NAME_WORDS.has(x.toLowerCase())) ?? "";
  return /^\p{Lu}[\p{L}'-]{1,30}$/u.test(w) ? w : "";
}

/**
 * Elegir un avatar propio: si el participante seguía con el nombre por defecto, toma el nombre del avatar, salvo que ya
 * lo tenga el otro participante (dos personas con el mismo nombre dejan el guion con un solo interlocutor).
 */
export function withOwnAvatar(p: WizardParticipant, avatar: { id: string; name: string }, i: 0 | 1, otherName = ""): WizardParticipant {
  const fromAvatar = firstNameOf(avatar.name);
  const free = fromAvatar && fromAvatar.toLowerCase() !== otherName.trim().toLowerCase() ? fromAvatar : "";
  const name = !p.name.trim() || p.name === DEFAULT_NAMES[i] ? free || p.name : p.name;
  return { ...p, host: null, name, avatar: { kind: "existente", avatar_id: avatar.id } };
}
/**
 * Avatar guardado elegido junto al catálogo: si venía de un anfitrión, se quitan su voz y su nombre (la voz se elige en
 * Voces) y se aplica la misma regla de nombre que `withOwnAvatar`. Tema, guion y el resto del borrador no cambian.
 */
/** Resumen previo a generar: qué avatar usa cada participante. */
export function avatarSummary(p: WizardParticipant, avatars: readonly { id: string; name: string }[]): string {
  if (p.host || p.avatar.kind === "catalogo") return "anfitrión del catálogo";
  if (p.avatar.kind === "existente") { const id = p.avatar.avatar_id; return `avatar guardado «${avatars.find((a) => a.id === id)?.name ?? "de tu cuenta"}»`; }
  if (p.avatar.kind === "foto") return "avatar nuevo desde una foto";
  return "sin avatar";
}
export function withSavedAvatar(p: WizardParticipant, avatar: { id: string; name: string }, i: 0 | 1, otherName = ""): WizardParticipant {
  return withOwnAvatar(p.host ? { ...withoutHost(p), name: DEFAULT_NAMES[i] } : p, avatar, i, otherName);
}

/** Especificación del estudio a partir del borrador. */
/** Huella de lo que se produciría: exactamente lo que se envía al crear el episodio. */
export function specKey(d: WizardDraft): string { return JSON.stringify(draftToSpec(d)); }
/** Clave de la configuración tal como se calculaba antes del límite de avatar (borradores ya ligados a un episodio). */
function legacySpecKey(d: WizardDraft): string {
  const spec = draftToSpec(d); const { avatar_total_seconds: _cap, ...visual } = spec.visual as Record<string, unknown>; void _cap;
  return JSON.stringify({ ...spec, visual });
}

/** El borrador deja de apuntar a un episodio: la próxima «Generación» crea uno nuevo (el anterior queda intacto). */
export const releaseEpisode = (d: WizardDraft): WizardDraft => ({ ...d, episodeId: null, draftId: null, authorized: false, boundSpec: null, createKey: null });

/**
 * Clave de idempotencia para «create»: la del borrador + una huella de SU configuración. Un doble clic o un reintento con
 * la misma configuración recibe el mismo episodio; otra configuración nunca recibe el episodio de la anterior.
 */
export function createIdempotencyKey(d: WizardDraft, key: string): string {
  let h = 0x811c9dc5;
  const s = specKey(d);
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0; }
  return `${key.replace(/[^A-Za-z0-9_-]/g, "").slice(0, 60)}-${h.toString(16).padStart(8, "0")}`;
}

/**
 * Incidente 2026-10-29 (falso 0 % → 100 %): el borrador guardado en el navegador conservaba `episodeId`/`draftId` de una
 * producción terminada. Al volver atrás y configurar OTRO podcast, «Generación» mostraba el avance del episodio anterior
 * (ya listo) y no creaba nada. Regla: un episodio queda ligado a la configuración con la que se creó (`boundSpec`);
 * si cambia, el borrador lo suelta. Revisar los pasos sin cambiar nada no lo suelta (no se crea ni cobra otro).
 * Borradores anteriores a esta regla (sin huella): se conservan solo mientras siguen en «Generación».
 */
export function bindEpisode(d: WizardDraft): WizardDraft {
  if (!d.episodeId && !d.draftId) return d.boundSpec ? { ...d, boundSpec: null } : d;
  if (d.boundSpec == null) return d.step === STEP.generacion ? { ...d, boundSpec: specKey(d) } : releaseEpisode(d);
  // Un episodio ligado antes de existir el límite de avatar conserva su ligadura (su configuración no cambió).
  return d.boundSpec === specKey(d) || (!d.boundSpec.includes('"avatar_total_seconds"') && d.boundSpec === legacySpecKey(d)) ? d : releaseEpisode(d);
}

export function draftToSpec(d: WizardDraft) {
  const ids = ["A", "B"] as const;
  return {
    mode: d.mode, title: d.title.trim(), topic: d.topic.trim(), script: d.script.trim(), target_minutes: d.minutes, language: d.language,
    ...(d.mode === "dialogo" && d.dialogue && d.dialogue.length >= 2 ? { dialogue: d.dialogue } : {}),
    participants: d.participants.slice(0, d.count).map((p, i) => ({ id: ids[i], name: p.name.trim() || ids[i], role: p.role, gender: p.gender, style: p.style, personality: p.personality, voice_id: p.voice_id, voice_kind: p.voice_kind,
      avatar: p.avatar.kind === "foto" ? { kind: "foto", photo_path: p.avatar.photo_path, consent: { given: p.avatar.consent, at: p.avatar.consent_at ?? new Date().toISOString(), text: CONSENT_TEXT } } : p.avatar })),
    visual: { set: d.set, swap_sides: d.swap, subtitles: d.subtitles, avatar_frequency: d.avatarFrequency, avatar_max_seconds: d.avatarMaxSeconds, recreations: d.recreations && d.provider === "recraft", provider: d.modality === "audio" ? "solo_set" : d.provider,
      ...(d.mode === "avatar" || d.mode === "dialogo" ? { avatar_total_seconds: avatarCapSeconds(d) } : {}) },
    output: d.modality === "audio" ? "audio" : "video",
    music: { enabled: d.musicEnabled, mood: d.mood, volume_db: d.volumeDb, stings: d.stings, ambient: d.ambient, intensity: d.intensity, intro: d.intro, outro: d.outro, ducking: d.ducking },
    format: d.format, audio_export: d.audioExport, budget_usd: d.budgetUsd,
  };
}

/** Modo A sin estudio activado: crea un episodio del flujo actual (Podcast 2.x) con música y 1–2 voces. */
export function draftToV2(d: WizardDraft, v2Enabled: boolean) {
  const [a, b] = d.participants;
  const two = d.count === 2 && v2Enabled;
  const script = two ? d.script.split(/\n\s*\n/).map((p, i) => `${i % 2 ? "B" : "A"}: ${p.trim()}`).filter((x) => x.length > 3).join("\n\n") : d.script;
  return { title: d.title.trim(), script, language: d.language, voiceId: a.voice_id,
    production: v2Enabled ? { mode: two ? "conversation" : "single", style: "emotional", music: d.musicEnabled, dialogue: script,
      participants: [{ id: "A", name: a.name, voiceId: a.voice_id }, ...(two ? [{ id: "B", name: b.name, role: b.role, voiceId: b.voice_id }] : [])] } : null };
}

/** Minutos de episodio que dará el guion al ritmo real de las voces (cortinas y pausas entre turnos incluidas). */
export function estimateMinutes(script: string): number {
  const lines = script.trim().split(/\n+/).filter((l) => l.trim());
  const chars = lines.reduce((n, l) => n + l.replace(/^\s*[^:]{1,40}:\s*/, "").trim().length, 0);
  return Math.max(0.1, (OPEN_CLOSE_SECONDS + chars / SPOKEN_CHARS_PER_SECOND + lines.length * TURN_GAP_SECONDS) / 60);
}
/**
 * Aviso de guion corto (prueba real 2026-10-31, ba27b6f7: se pidieron 2 min, el guion daba ~1,0 min y el episodio duró
 * 54 s sin que la pantalla de producir lo dijera). No bloquea: el episodio dura lo que dura el guion (no se rellena ni se
 * estira la voz). null si el guion cabe en la duración pedida o aún no hay guion.
 */
export function shortScriptNotice(script: string, minutes: number): string | null {
  if (!script.trim() || durationFit(script, minutes) !== "corto") return null;
  const m = estimateMinutes(script);
  const fmt = (x: number) => x.toLocaleString("es-MX", { maximumFractionDigits: 1, minimumFractionDigits: x < 10 ? 1 : 0 });
  return `Tu guion dura unos ${fmt(m)} min y pediste ${minutes} min: el episodio durará unos ${fmt(m)} min (no se rellena ni se estira la voz). Alarga el guion o baja la duración si quieres que coincidan.`;
}
/** «largo» si el guion pasa de la duración pedida más la tolerancia; «corto» si queda por debajo. */
export function durationFit(script: string, minutes: number): "ok" | "largo" | "corto" {
  const m = estimateMinutes(script);
  return m > minutes * (1 + DURATION_TOLERANCE) ? "largo" : m < minutes * (1 - DURATION_TOLERANCE) ? "corto" : "ok";
}

/**
 * Entrada «Personalizado» desde la portada. El asistente solo lee `localStorage` al montar (`WIZARD_STORAGE_KEY`), así
 * que la configuración nueva se escribe en esa clave ANTES de montarlo. El borrador que había se copia, byte a byte, a
 * `WIZARD_RECOVERY_KEY` y no se borra: «Recuperar» lo devuelve y aparca lo que hubiera en curso. Abrir
 * `/dashboard/podcast` sin `modo=personalizado` y sin `entrada=nueva-…` no toca nada (sigue el borrador guardado).
 * Los tokens ya usados viven en `WIZARD_ENTRY_TOKENS_KEY`: recargar el mismo enlace no vuelve a empezar.
 */
export const WIZARD_RECOVERY_KEY = DRAFT_RECOVERY_KEY;
export const WIZARD_ENTRY_TOKENS_KEY = "atomivid.podcast.asistente.v2.entradas";
const ENTRY_IDEA_MAX = 500;
const ENTRY_TOKEN_KEEP = 40;

export type DraftStore = {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
};

export type FreshEntryParams = { modo?: string | null; entrada?: string | null; idea?: string | null };
export type ParkedDraft = { raw: string; at: string; step: number };

/** `entrada=nueva` o `entrada=nueva-…` junto con `modo=personalizado`: la única señal de configuración nueva. */
export function isFreshHomeEntry(params: FreshEntryParams): boolean {
  const entrada = params.entrada;
  return params.modo === "personalizado" && typeof entrada === "string" && (entrada === "nueva" || entrada.startsWith("nueva-"));
}

export function cleanEntryIdea(idea: string | null | undefined): string {
  return (idea ?? "").replace(/\s+/g, " ").trim().slice(0, ENTRY_IDEA_MAX);
}

export function storedDraftStep(raw: string): number {
  try {
    const n = Number(JSON.parse(raw)?.step);
    return Number.isFinite(n) ? n : 0;
  } catch { return 0; }
}

/** Pantalla en la que el asistente abriría ese paso (aplica la misma normalización que `loadDraft`). */
export function entryScreenLabel(step: number): { paso: number; name: (typeof SCREENS)[number] } {
  const screen = screenOf(loadDraft(JSON.stringify({ step })).step);
  return { paso: screen + 1, name: SCREENS[screen] };
}

type RecoveryFile = { v: 1; items: ParkedDraft[]; legacy?: string };

// Parser ÚNICO de la clave recuperable, compartido con «Empezar de nuevo» (#272): crudo → ítem, legado intacto, sin tope.
export function recoveryList(raw: string | null): ParkedDraft[] {
  return parseRecovery(raw).items;
}

function writeRecovery(store: DraftStore, items: ParkedDraft[], legacy: string | null) {
  if (!items.length && !legacy) { store.removeItem(WIZARD_RECOVERY_KEY); return; }
  const body: RecoveryFile = { v: 1, items };
  if (legacy) body.legacy = legacy;
  store.setItem(WIZARD_RECOVERY_KEY, JSON.stringify(body));
}

function readTokens(raw: string | null): string[] {
  try {
    const v = JSON.parse(raw ?? "null") as unknown;
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];
  } catch { return []; }
}

export type FreshEntryResult = { started: boolean; parked: boolean; topic: string; screen: number };

/**
 * Aplica la entrada nueva una sola vez por token. Escribe primero la copia recuperable y después el borrador nuevo.
 * Sin la señal, no escribe: el borrador activo queda igual.
 */
export function applyFreshHomeEntry(store: DraftStore, params: FreshEntryParams, opts?: { now?: string }): FreshEntryResult {
  const resume = (): FreshEntryResult => {
    const d = loadDraft(store.getItem(WIZARD_STORAGE_KEY));
    return { started: false, parked: false, topic: d.topic, screen: screenOf(d.step) };
  };
  if (!isFreshHomeEntry(params) || typeof params.entrada !== "string") return resume();
  const tokens = readTokens(store.getItem(WIZARD_ENTRY_TOKENS_KEY));
  if (tokens.includes(params.entrada)) return resume();
  const prior = store.getItem(WIZARD_STORAGE_KEY);
  let parked = false;
  if (prior && prior.trim()) {
    const parsed = parseRecovery(store.getItem(WIZARD_RECOVERY_KEY));
    if (parsed.items[0]?.raw !== prior) {
      parsed.items.unshift({ raw: prior, at: opts?.now ?? new Date().toISOString(), step: storedDraftStep(prior) });
      writeRecovery(store, parsed.items, parsed.legacy);
      parked = true;
    }
  }
  const topic = cleanEntryIdea(params.idea);
  const draft = { ...defaultDraft(), step: screenStart(0), topic };
  store.setItem(WIZARD_STORAGE_KEY, JSON.stringify(draft));
  tokens.push(params.entrada);
  store.setItem(WIZARD_ENTRY_TOKENS_KEY, JSON.stringify(tokens.slice(-ENTRY_TOKEN_KEEP)));
  return { started: true, parked, topic, screen: screenOf(draft.step) };
}

/**
 * Devuelve una configuración aparcada (por defecto la más reciente) a la clave del asistente. Lo que estaba activo
 * ocupa su lugar en la copia: se puede llegar a cualquiera, y ni la anterior ni la de ahora se tiran.
 */
export function restorePreviousDraft(store: DraftStore, opts?: { now?: string; index?: number }): { restored: boolean; step: number | null } {
  const parsed = parseRecovery(store.getItem(WIZARD_RECOVERY_KEY));
  const index = opts?.index ?? 0;
  if (!parsed.items.length || index < 0 || index >= parsed.items.length) return { restored: false, step: null };
  const head = parsed.items[index]!;
  const rest = parsed.items.filter((_, i) => i !== index);
  const current = store.getItem(WIZARD_STORAGE_KEY);
  const next = current && current.trim() && current !== head.raw
    ? [{ raw: current, at: opts?.now ?? new Date().toISOString(), step: storedDraftStep(current) }, ...rest]
    : rest;
  writeRecovery(store, next, parsed.legacy);
  store.setItem(WIZARD_STORAGE_KEY, head.raw);
  return { restored: true, step: head.step };
}

/**
 * Mensaje para la persona a partir de la respuesta del servidor (estimar/crear/autorizar). Una sesión vencida no debe
 * verse como «No autenticado»: se dice qué pasó, que el borrador sigue guardado y que no se cobró nada.
 */
export function apiErrorMessage(status: number, error: string): string {
  if (status === 401) return "Tu sesión expiró. Inicia sesión de nuevo: tu borrador sigue guardado en este navegador y no se hizo ningún cargo.";
  return error;
}
