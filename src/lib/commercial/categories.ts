import { ProductionProfileSchema, type ProductionProfile } from "@/lib/video/brand";
/**
 * ATOMIVID — catálogo comercial (contrato v1 con Codex). Lógica pura, sin red ni secretos.
 *
 * Cuatro categorías comerciales sobre los DOS motores que ya existen; no hay un tercer motor:
 *   - YouTube Long Form ............ motor Long Form (horizontal 16:9, 3–30 min)
 *   - Reels, TikTok y Shorts ....... motor Reel (vertical 9:16, 15–90 s)
 *   - Documentales y educación ..... motor Long Form
 *   - Publicidad y promoción ....... motor Reel (vertical) o Long Form (horizontal, mínimo 3 min)
 *
 * Cada categoría arma un «brief»: el texto exacto que se enviará como tema al formulario del motor. La persona lo ve
 * antes de continuar y lo puede corregir allí. Nada se crea ni se cobra en estas pantallas: la solicitud, la cuota, la
 * idempotencia y la autorización de gasto siguen en los formularios existentes de cada motor.
 *
 * Límites: los mismos que aplica el servidor de cada motor (no se inventan aquí; si cambian allí, cambian aquí).
 */
import { ALLOWED_DURATIONS, MAX_TOPIC_LENGTH } from "@/app/dashboard/new/validation";

export const CONTRACT_VERSION = "commercial-categories/v1";

export type CategoryId = "youtube" | "reels" | "documental" | "publicidad";
export type EngineId = "long_form" | "reel";
export type Language = "es" | "en";
export type Orientation = "vertical" | "horizontal";

/** Límites reales del motor Long Form (src/app/dashboard/long-form/new/actions.ts, propiedad de Codex). */
export const LONG_FORM_TOPIC_MAX = 200;
export const LONG_FORM_MIN_MINUTES = 3;
export const LONG_FORM_MAX_MINUTES = 30;
/** Límite real del motor Reel (validation.ts). */
export const REEL_TOPIC_MAX = MAX_TOPIC_LENGTH;
/** Duraciones del Reel visual: las que acepta el servidor (ALLOWED_DURATIONS). */
export const REEL_DURATIONS: readonly number[] = ALLOWED_DURATIONS;

/** Estilos del Reel: exactamente los del selector de NewVideoForm.tsx (el servidor solo acepta texto ≤ 100). */
export const REEL_STYLES = ["Motivacional", "Educativo", "Humor", "Historias de terror", "Curiosidades", "Noticias / actualidad", "Storytelling personal"] as const;
export type ReelStyle = (typeof REEL_STYLES)[number];

export type Option = { id: string; label: string; /** Frase que entra en el brief. Vacía = no añade nada. */ brief: string; help?: string };

// ─── YouTube Long Form ────────────────────────────────────────────────────────────────────────────────────────────
export const YOUTUBE_PROFILES: readonly Option[] = [
  { id: "documental", label: "Documental cinematográfico", brief: "documental cinematográfico", help: "Narración sobria, ritmo pausado y gran escala visual." },
  { id: "misterio", label: "Historia y misterio", brief: "historia y misterio", help: "Enigmas históricos con tensión narrativa y datos verificables." },
  { id: "ciencia", label: "Ciencia y tecnología", brief: "ciencia y tecnología", help: "Explicación rigurosa, datos y apoyo visual claro." },
  { id: "historias", label: "Narración de historias", brief: "narración de historias", help: "Un relato con personajes, conflicto y desenlace." },
  { id: "divulgacion", label: "Divulgación y entretenimiento", brief: "divulgación y entretenimiento", help: "Curiosidades con ritmo ágil para retener audiencia." },
  { id: "educativo", label: "Educativo y explicativo", brief: "educativo y explicativo", help: "Paso a paso, de lo simple a lo complejo." },
];

// ─── Reels, TikTok y Shorts ───────────────────────────────────────────────────────────────────────────────────────
/** Propósito del Reel → estilo real del motor Reel. */
export const REEL_PURPOSES: readonly (Option & { style: ReelStyle })[] = [
  { id: "narrado", label: "Contenido narrado", brief: "", style: "Curiosidades", help: "Datos y curiosidades contadas por una voz." },
  { id: "historia", label: "Historia corta", brief: "", style: "Storytelling personal", help: "Un relato breve con inicio, giro y cierre." },
  { id: "educacion", label: "Educación rápida", brief: "", style: "Educativo", help: "Una idea explicada en segundos." },
  { id: "entretenimiento", label: "Entretenimiento", brief: "", style: "Humor", help: "Tono ligero y divertido." },
  { id: "terror", label: "Misterio y terror", brief: "", style: "Historias de terror", help: "Leyendas y relatos inquietantes." },
  { id: "motivacion", label: "Motivación", brief: "", style: "Motivacional", help: "Mensajes de impulso y superación." },
  { id: "actualidad", label: "Actualidad", brief: "", style: "Noticias / actualidad", help: "Novedades contadas con claridad." },
];

// ─── Documentales y educación ─────────────────────────────────────────────────────────────────────────────────────
export const DOC_AUDIENCES: readonly Option[] = [
  { id: "general", label: "Público general", brief: "" },
  { id: "estudiantes", label: "Estudiantes", brief: "para estudiantes" },
  { id: "juvenil", label: "Infantil y juvenil", brief: "para público infantil y juvenil" },
  { id: "especialistas", label: "Especialistas", brief: "para público especializado" },
];
export const DOC_DEPTHS: readonly Option[] = [
  { id: "introduccion", label: "Introducción", brief: "nivel introductorio" },
  { id: "intermedia", label: "Intermedia", brief: "" },
  { id: "profunda", label: "En profundidad", brief: "análisis en profundidad" },
];
export const DOC_TONES: readonly Option[] = [
  { id: "sobrio", label: "Sobrio", brief: "" },
  { id: "epico", label: "Épico", brief: "tono épico" },
  { id: "misterio", label: "Misterio", brief: "tono de misterio" },
  { id: "cercano", label: "Cercano", brief: "tono cercano" },
];
export const DOC_STRUCTURES: readonly Option[] = [
  { id: "libre", label: "Que la elija el guionista", brief: "" },
  { id: "cronologica", label: "Cronológica", brief: "estructura cronológica" },
  { id: "preguntas", label: "Guiada por preguntas", brief: "estructura guiada por preguntas" },
  { id: "problema", label: "Problema y solución", brief: "estructura problema-solución" },
  { id: "caso", label: "Caso de estudio", brief: "estructura de caso de estudio" },
];
export const DOC_VISUALS: readonly Option[] = [
  { id: "libre", label: "Que lo proponga la dirección visual", brief: "" },
  { id: "archivo", label: "Archivo e historia", brief: "estética de archivo histórico" },
  { id: "naturaleza", label: "Naturaleza y ciencia", brief: "estética de naturaleza y ciencia" },
  { id: "mapas", label: "Mapas y diagramas", brief: "apoyo de mapas y diagramas" },
];

// ─── Publicidad y promoción ───────────────────────────────────────────────────────────────────────────────────────
/** Tono del anuncio → estilo real del motor Reel (formato vertical). */
export const AD_TONES: readonly (Option & { style: ReelStyle })[] = [
  { id: "inspirador", label: "Inspirador", brief: "tono inspirador", style: "Motivacional" },
  { id: "informativo", label: "Informativo", brief: "tono informativo", style: "Educativo" },
  { id: "divertido", label: "Divertido", brief: "tono divertido", style: "Humor" },
  { id: "narrativo", label: "Narrativo", brief: "tono narrativo", style: "Storytelling personal" },
];
/** Duraciones del anuncio horizontal (motor Long Form: su mínimo real es 3 min). */
export const AD_HORIZONTAL_MINUTES = [3, 5] as const;

/** Lo que el formulario comercial NO puede hacer todavía, dicho tal cual (sin controles decorativos). */
export const AD_PENDING_CAPABILITIES = [
  { id: "logo", label: "Logotipo sobre el video", reason: "Ningún motor superpone todavía un logotipo subido por el cliente." },
  { id: "brand_colors", label: "Colores de marca en la imagen", reason: "Las escenas usan material de archivo o imágenes generadas; la paleta de marca no se aplica aún." },
] as const;

// ─── Catálogo ─────────────────────────────────────────────────────────────────────────────────────────────────────
export type Category = {
  id: CategoryId;
  title: string;
  eyebrow: string;
  pitch: string;
  /** Lo que recibe el cliente, en frases verificables. */
  deliverables: string[];
  engines: EngineId[];
  /** Fondo propio de /public o null (composición gráfica). */
  image: string | null;
  theme: "crimson" | "violet" | "amber" | "gold";
  /** Proporción principal del resultado. */
  aspect: "16:9" | "9:16" | "16:9 · 9:16";
  available: boolean;
  unavailableReason: string | null;
};

export type CategoryAccess = { longForm: boolean };

export const CATEGORY_SOON = "Disponible pronto para tu cuenta.";

export function categoriesFor(access: CategoryAccess): Category[] {
  const lf = access.longForm;
  const soon = (ok: boolean) => (ok ? null : CATEGORY_SOON);
  return [
    { id: "youtube", title: "YouTube Long Form", eyebrow: "Horizontal · 3 a 30 min",
      pitch: "Videos largos para tu canal con guion investigado, narración profesional y dirección visual cinematográfica.",
      deliverables: ["Guion investigado que revisas antes de producir", "Narración con voz natural", "Video horizontal 16:9 descargable"],
      engines: ["long_form"], image: "/cinematic/cosmos2-landscape-poster.jpg", theme: "crimson", aspect: "16:9", available: lf, unavailableReason: soon(lf) },
    { id: "reels", title: "Reels, TikTok y Shorts", eyebrow: "Vertical · 15 a 90 s",
      pitch: "Video vertical narrado, con subtítulos y música, listo para publicar en redes.",
      deliverables: ["Guion que revisas antes de producir", "Subtítulos incrustados y música con licencia", "Video vertical 1080×1920"],
      engines: ["reel"], image: "/cinematic/cosmos-portrait-poster.jpg", theme: "violet", aspect: "9:16", available: true, unavailableReason: null },
    { id: "documental", title: "Documentales y educación", eyebrow: "Horizontal · investigación",
      pitch: "Contenido didáctico y documental adaptado a tu audiencia, profundidad y tono narrativo.",
      deliverables: ["Investigación con fuentes citadas", "Estructura y tono a tu medida", "Video horizontal 16:9 descargable"],
      engines: ["long_form"], image: "/cinematic/cosmos-landscape-poster.jpg", theme: "amber", aspect: "16:9", available: lf, unavailableReason: soon(lf) },
    { id: "publicidad", title: "Publicidad y promoción", eyebrow: "Vertical u horizontal",
      pitch: "Anuncios narrados para tu marca, producto u oferta, con una llamada a la acción clara.",
      deliverables: ["Guion comercial que revisas antes de producir", "Vertical 15–90 s u horizontal desde 3 min", "Descarga lista para campañas"],
      engines: lf ? ["reel", "long_form"] : ["reel"], image: null, theme: "gold", aspect: "16:9 · 9:16", available: true, unavailableReason: null },
  ];
}

export function isCategoryId(v: unknown): v is CategoryId {
  return v === "youtube" || v === "reels" || v === "documental" || v === "publicidad";
}

// ─── Brief ────────────────────────────────────────────────────────────────────────────────────────────────────────
export type YoutubeInput = { category: "youtube"; topic: string; profile: string; language: Language; minutes: number };
export type ReelsInput = { category: "reels"; topic: string; purpose: string; language: Language; seconds: number };
export type DocInput = { category: "documental"; focus?: "documentary" | "education"; topic: string; audience: string; depth: string; tone: string; structure: string; visual: string; language: Language; minutes: number };
export type AdInput = {
  category: "publicidad"; evidence?: string; colors?: string[]; logo?: NonNullable<ProductionProfile["brand"]>["logo"]; company: string; slogan: string; product: string; description: string; audience: string; benefits: string;
  offer: string; cta: string; tone: string; orientation: Orientation; language: Language; seconds: number; minutes: number;
};
export type BriefInput = YoutubeInput | ReelsInput | DocInput | AdInput;

export type SummaryRow = { label: string; value: string };
export type BriefPlan = {
  engine: EngineId;
  productionProfile?: ProductionProfile;
  /** Texto exacto que se enviará como tema al motor. */
  topic: string;
  topicMax: number;
  language: Language;
  style: ReelStyle | null;
  durationSeconds: number | null;
  durationMinutes: number | null;
  /** Ruta real del formulario del motor, con todo precargado. Nada se crea al abrirla. */
  href: string;
  summary: SummaryRow[];
  errors: string[];
};

const clean = (s: string) => s.replace(/\s+/g, " ").trim();
const pick = <T extends Option>(list: readonly T[], id: string): T | undefined => list.find((o) => o.id === id);
const LANG_LABEL: Record<Language, string> = { es: "Español", en: "Inglés" };

/** «Tema (a; b; c)» — la dirección va entre paréntesis para que el tema siga siendo el título. */
function withDirection(topic: string, parts: string[]): string {
  const p = parts.map(clean).filter(Boolean);
  return p.length ? `${topic} (${p.join("; ")})` : topic;
}

function longFormHref(topic: string, language: Language, minutes: number): string {
  const q = new URLSearchParams({ topic, language, duration_minutes: String(minutes) });
  return `/dashboard/long-form/new?${q}`;
}

function reelHref(topic: string, style: ReelStyle, seconds: number, language: Language, category: CategoryId): string {
  const q = new URLSearchParams({ formato: "reel", idea: topic, modo: "personalizado", estilo: style, duracion: String(seconds), idioma: language, categoria: category });
  return `/dashboard/new?${q}`;
}

function checkMinutes(m: number, errors: string[]) {
  if (!Number.isInteger(m) || m < LONG_FORM_MIN_MINUTES || m > LONG_FORM_MAX_MINUTES) errors.push(`La duración debe estar entre ${LONG_FORM_MIN_MINUTES} y ${LONG_FORM_MAX_MINUTES} minutos.`);
}
function checkSeconds(s: number, errors: string[]) {
  if (!REEL_DURATIONS.includes(s)) errors.push(`Elige una duración de ${REEL_DURATIONS.join(", ")} segundos.`);
}
function checkTopic(topic: string, max: number, errors: string[], what = "El brief") {
  if (topic.length > max) errors.push(`${what} tiene ${topic.length} caracteres; el máximo del motor es ${max}. Acorta el texto o quita opciones.`);
}

/** Structured brief reuses the same engine routes and never becomes part of the topic length. */
export function profileForBrief(input: BriefInput): ProductionProfile {
 if(input.category === "youtube") return ProductionProfileSchema.parse({category:"youtube",direction:{narrative:pick(YOUTUBE_PROFILES,input.profile)?.brief}});
 if(input.category === "reels") return ProductionProfileSchema.parse({category:"shorts",direction:{narrative:pick(REEL_PURPOSES,input.purpose)?.label}});
 if(input.category === "documental") return ProductionProfileSchema.parse({category:"documentary_education",focus:input.focus??"documentary",audience:pick(DOC_AUDIENCES,input.audience)?.label,
  level:input.depth === "introduccion"?"beginner":input.depth === "profunda"?"advanced":"intermediate",direction:{tone:pick(DOC_TONES,input.tone)?.label,structure:pick(DOC_STRUCTURES,input.structure)?.label,visual:pick(DOC_VISUALS,input.visual)?.label}});
 const evidence=clean(input.evidence??"");
 if(!evidence) throw new Error("Indica el respaldo de las afirmaciones comerciales; no inventaremos evidencia.");
 const claims=[input.product,input.description,input.benefits,input.offer].map(clean).filter(Boolean);
 return ProductionProfileSchema.parse({category:"advertising",audience:clean(input.audience)||undefined,direction:{tone:pick(AD_TONES,input.tone)?.label},brand:{name:clean(input.company),description:clean(input.description)||clean(input.product),slogan:clean(input.slogan)||undefined,
  facts:claims.map(claim=>({claim,evidence})),callToAction:clean(input.cta),colors:input.colors,logo:input.logo}});
}

export function composeBrief(input: BriefInput, structured = false): BriefPlan {
  const errors: string[] = [];
  let productionProfile:ProductionProfile|undefined;
  if(structured){try{productionProfile=profileForBrief(input);}catch(error){errors.push(error instanceof Error?error.message:"Revisa los datos de marca.");}}
  const language: Language = input.language === "en" ? "en" : "es";
  switch (input.category) {
    case "youtube": {
      const t = clean(input.topic);
      if (t.length < 3) errors.push("Escribe de qué trata el video (mínimo 3 caracteres).");
      const profile = pick(YOUTUBE_PROFILES, input.profile);
      if (!profile) errors.push("Elige un perfil de producción.");
      const topic = structured ? t : withDirection(t, [profile?.brief ?? ""]);
      checkTopic(topic, LONG_FORM_TOPIC_MAX, errors);
      checkMinutes(input.minutes, errors);
      return { ...(productionProfile?{productionProfile}:{}), engine: "long_form", topic, topicMax: LONG_FORM_TOPIC_MAX, language, style: null, durationSeconds: null, durationMinutes: input.minutes,
        href: longFormHref(topic, language, input.minutes), errors,
        summary: [
          { label: "Motor", value: "Long Form (horizontal 16:9)" },
          { label: "Perfil", value: profile?.label ?? "—" },
          { label: "Duración", value: `${input.minutes} min` },
          { label: "Idioma", value: LANG_LABEL[language] },
          { label: "Voz", value: "La eliges al configurar la producción, después de revisar el guion" },
        ] };
    }
    case "reels": {
      const t = clean(input.topic);
      if (t.length < 3) errors.push("Escribe la idea del video (mínimo 3 caracteres).");
      const purpose = pick(REEL_PURPOSES, input.purpose);
      if (!purpose) errors.push("Elige el tipo de contenido.");
      checkTopic(t, REEL_TOPIC_MAX, errors);
      checkSeconds(input.seconds, errors);
      const style = purpose?.style ?? "Curiosidades";
      return { ...(productionProfile?{productionProfile}:{}), engine: "reel", topic: t, topicMax: REEL_TOPIC_MAX, language, style, durationSeconds: input.seconds, durationMinutes: null,
        href: reelHref(t, style, input.seconds, language, "reels"), errors,
        summary: [
          { label: "Motor", value: "Reel (vertical 9:16, 1080×1920)" },
          { label: "Contenido", value: purpose ? `${purpose.label} · estilo «${style}»` : "—" },
          { label: "Duración", value: `${input.seconds} s` },
          { label: "Idioma", value: LANG_LABEL[language] },
          { label: "Voz", value: "La eliges en el siguiente paso cuando tu cuenta tiene selección de voz; si no, la voz predeterminada del idioma" },
        ] };
    }
    case "documental": {
      const t = clean(input.topic);
      if (t.length < 3) errors.push("Escribe el tema (mínimo 3 caracteres).");
      const audience = pick(DOC_AUDIENCES, input.audience), depth = pick(DOC_DEPTHS, input.depth), tone = pick(DOC_TONES, input.tone);
      const structure = pick(DOC_STRUCTURES, input.structure), visual = pick(DOC_VISUALS, input.visual);
      if (!audience || !depth || !tone || !structure || !visual) errors.push("Completa audiencia, profundidad, tono, estructura y estilo visual.");
      const topic = structured ? t : withDirection(t, [audience?.brief ?? "", depth?.brief ?? "", tone?.brief ?? "", structure?.brief ?? "", visual?.brief ?? ""]);
      checkTopic(topic, LONG_FORM_TOPIC_MAX, errors);
      checkMinutes(input.minutes, errors);
      return { ...(productionProfile?{productionProfile}:{}), engine: "long_form", topic, topicMax: LONG_FORM_TOPIC_MAX, language, style: null, durationSeconds: null, durationMinutes: input.minutes,
        href: longFormHref(topic, language, input.minutes), errors,
        summary: [
          { label: "Motor", value: "Long Form (horizontal 16:9)" },
          { label: "Audiencia", value: audience?.label ?? "—" },
          { label: "Profundidad", value: depth?.label ?? "—" },
          { label: "Tono", value: tone?.label ?? "—" },
          { label: "Estructura", value: structure?.label ?? "—" },
          { label: "Estilo visual", value: visual ? `${visual.label} (dirección para el guion; el plan visual lo revisas antes de confirmar)` : "—" },
          { label: "Duración", value: `${input.minutes} min` },
          { label: "Idioma", value: LANG_LABEL[language] },
        ] };
    }
    case "publicidad": {
      const company = clean(input.company), product = clean(input.product), cta = clean(input.cta);
      if (company.length < 2) errors.push("Escribe el nombre de la empresa.");
      if (product.length < 2) errors.push("Escribe el producto o servicio.");
      if (cta.length < 2) errors.push("Escribe la llamada a la acción.");
      const tone = pick(AD_TONES, input.tone);
      if (!tone) errors.push("Elige el estilo del anuncio.");
      const horizontal = input.orientation === "horizontal";
      const lines = [
        `Anuncio de ${company || "—"}: ${product || "—"}.`,
        clean(input.description) && `${clean(input.description).replace(/\.$/, "")}.`,
        clean(input.audience) && `Público: ${clean(input.audience)}.`,
        clean(input.benefits) && `Beneficios: ${clean(input.benefits)}.`,
        clean(input.offer) && `Oferta: ${clean(input.offer)}.`,
        clean(input.slogan) && `Eslogan: «${clean(input.slogan)}».`,
        `Llamada a la acción: ${cta || "—"}.`,
        tone && horizontal ? `Con ${tone.brief}.` : "",
      ].filter(Boolean) as string[];
      const topic = structured ? `Promoción de ${product}` : lines.join(" ");
      const max = horizontal ? LONG_FORM_TOPIC_MAX : REEL_TOPIC_MAX;
      checkTopic(topic, max, errors);
      if (horizontal) checkMinutes(input.minutes, errors); else checkSeconds(input.seconds, errors);
      const style = tone?.style ?? "Motivacional";
      const href = horizontal ? longFormHref(topic, language, input.minutes) : reelHref(topic, style, input.seconds, language, "publicidad");
      return { ...(productionProfile?{productionProfile}:{}), engine: horizontal ? "long_form" : "reel", topic, topicMax: max, language, style: horizontal ? null : style,
        durationSeconds: horizontal ? null : input.seconds, durationMinutes: horizontal ? input.minutes : null, href: href, errors,
        summary: [
          { label: "Motor", value: horizontal ? "Long Form (horizontal 16:9; mínimo 3 min)" : "Reel (vertical 9:16, 1080×1920)" },
          { label: "Marca", value: company || "—" },
          { label: "Estilo", value: tone ? (horizontal ? tone.label : `${tone.label} · estilo «${style}»`) : "—" },
          { label: "Duración", value: horizontal ? `${input.minutes} min` : `${input.seconds} s` },
          { label: "Idioma", value: LANG_LABEL[language] },
          ...(structured ? [{label:"Producto o servicio",value:product},{label:"Público objetivo",value:clean(input.audience)||"No especificado"},{label:"Eslogan",value:clean(input.slogan)||"Sin eslogan"},{label:"Descripción",value:clean(input.description)||product},{label:"Beneficios",value:clean(input.benefits)||"Solo datos del producto"},{label:"Oferta",value:clean(input.offer)||"Sin oferta declarada"},{label:"Llamada a la acción",value:cta},{label:"Respaldo aportado",value:clean(input.evidence??"")||"Pendiente"},{label:"Logo original",value:input.logo?"Archivo verificado; sin recreación IA":"Sin logo"},{label:"Colores",value:input.colors?.join(", ")||"Acento predeterminado"}] : AD_PENDING_CAPABILITIES.map((c) => ({ label: c.label, value: `No disponible todavía: ${c.reason}` }))),
        ] };
    }
  }
}

/** Estado inicial de cada formulario (valores que el motor acepta). */
export function initialInput(category: CategoryId, topic = ""): BriefInput {
  switch (category) {
    case "youtube": return { category, topic, profile: "documental", language: "es", minutes: 10 };
    case "reels": return { category, topic, purpose: "narrado", language: "es", seconds: 30 };
    case "documental": return { category, topic, audience: "general", depth: "intermedia", tone: "sobrio", structure: "libre", visual: "libre", language: "es", minutes: 10 };
    case "publicidad": return { category, company: "", slogan: "", product: "", description: "", audience: "", benefits: "", offer: "", cta: "", tone: "inspirador", orientation: "vertical", language: "es", seconds: 30, minutes: 3 };
  }
}

// ─── Prefill del motor Reel (lo lee /dashboard/new) ───────────────────────────────────────────────────────────────
/** Solo valores que el formulario del Reel ofrece; cualquier otro se ignora (el formulario queda como siempre). */
export function parseReelPrefill(sp: { estilo?: string; duracion?: string; idioma?: string }): { style: ReelStyle | null; seconds: number | null; language: Language | null } {
  const style = (REEL_STYLES as readonly string[]).includes(sp.estilo ?? "") ? (sp.estilo as ReelStyle) : null;
  const n = Number(sp.duracion);
  const seconds = REEL_DURATIONS.includes(n) ? n : null;
  const language = sp.idioma === "es" || sp.idioma === "en" ? sp.idioma : null;
  return { style, seconds, language };
}
