/**
 * Podcast 3.0 — CONTRATO DEL DIÁLOGO (incidente 2026-12-12, «Razas alienígenas», 4 × POST /api/podcast/v3 con
 * «El guion de conversación necesita etiquetas de hablante»).
 *
 * Antes: el modo «dialogo» solo aceptaba texto libre con etiquetas «Nombre: …» y, si el regex no encontraba al menos dos
 * líneas etiquetadas de como mucho dos hablantes, lanzaba un Error genérico dentro de la estimación → la ruta respondía
 * 500 sin JSON → la pantalla mostraba «No se pudo completar la acción» y el costo estimado quedaba vacío.
 *
 * Ahora el diálogo es un dato estructurado: turnos {speaker: "A"|"B", text}. Fuentes, por orden:
 *  1) `spec.dialogue` (turnos que escribió la IA de Atomivid), si coincide con el texto del cuadro «Guion»;
 *  2) texto con etiquetas → turnos, con reparación DETERMINISTA (nombres abreviados, A/B, etiquetas desconocidas);
 *  3) texto sin etiquetas con varios párrafos → alternancia por párrafo (reparación visible);
 *  4) una idea suelta (un párrafo) → error específico IDEA_SIN_GUION: Atomivid escribe la conversación, el cliente nunca
 *     tiene que teclear etiquetas.
 * Todo es puro y gratuito (sin red): se ejecuta en el navegador antes de avanzar y en el servidor antes de cualquier gasto.
 */
import { z } from "zod";
import { classifyTurn, narrationSegments, parseLabeledScript, turnId, type Speaker, type Turn } from "./script";

export const DIALOGUE_MAX_TURNS = 1_200;
/** Una idea suelta no es un guion: Atomivid escribe la conversación (el cliente nunca teclea etiquetas de hablante). */
export const IDEA_MESSAGE = "Lo que escribiste en «Guion» es una idea, no una conversación. No hace falta escribir quién habla: copia la idea en «¿Cuál es tu idea?» y pulsa «Escribir la conversación con IA» (paso 4); Atomivid escribe el diálogo y lo reparte entre tus presentadores. No se hizo ningún cargo.";
/** Un turno más largo que esto se divide en oraciones completas (mismo hablante): un bloque enorme no es un turno. */
export const DIALOGUE_MAX_TURN_CHARS = 1_500;

export const DialogueTurn = z.object({ speaker: z.enum(["A", "B"]), text: z.string().trim().min(1).max(20_000) });
export const Dialogue = z.array(DialogueTurn).min(2).max(DIALOGUE_MAX_TURNS);
export type DialogueTurn = z.infer<typeof DialogueTurn>;

export type DialogueErrorCode = "GUION_VACIO" | "IDEA_SIN_GUION" | "UN_SOLO_HABLANTE" | "NOMBRES_IGUALES" | "GUION_DEMASIADO_LARGO";
export type DialogueSource = "estructurado" | "etiquetas" | "etiquetas_reparadas" | "alternancia_parrafos";
export type DialogueResult =
  | { ok: true; turns: Turn[]; source: DialogueSource; repairs: string[] }
  | { ok: false; code: DialogueErrorCode; message: string };

/** Error ANTES de cualquier gasto: el guion no cumple el contrato. Lleva código y mensaje para la persona (HTTP 422). */
export class ScriptContractError extends Error {
  readonly status = 422;
  constructor(readonly code: DialogueErrorCode, message: string) { super(message); this.name = "ScriptContractError"; }
}

const norm = (s: string) => s.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/\s+/g, " ").trim();
const LABEL_LINE = /^\s*(?:[-—–]\s*)?(?:\[([^\]]{1,40})\]|\*{0,2}([A-Za-zÁÉÍÓÚÑáéíóúñü][\wÁÉÍÓÚÑáéíóúñü .'-]{0,39}?)\*{0,2})\s*:\s*(.+)$/;

/**
 * A qué presentador corresponde una etiqueta (ya normalizada): nombre exacto, «A»/«B», o una etiqueta cuyas palabras
 * están todas en UN solo nombre («Hans» → «El Duro Hans»). null = no es un presentador.
 */
export function labelOwner(lab: string, names: Record<Speaker, string>): Speaker | null {
  const words = (s: string) => s.split(/[^a-z0-9ñ]+/).filter((w) => w.length >= 3);
  if (lab === norm(names.A) || lab === "a") return "A";
  if (lab === norm(names.B) || lab === "b") return "B";
  const l = words(lab), a = words(norm(names.A)), b = words(norm(names.B));
  const inA = l.length > 0 && l.every((x) => a.includes(x)), inB = l.length > 0 && l.every((x) => b.includes(x));
  return inA && !inB ? "A" : inB && !inA ? "B" : null;
}

/** Texto del cuadro «Guion» para unos turnos: una línea por turno, «Nombre: texto». */
export function renderDialogue(turns: readonly { speaker: Speaker; text: string }[], names: Record<Speaker, string>): string {
  return turns.map((t) => `${names[t.speaker]}: ${t.text.replace(/\s+/g, " ").trim()}`).join("\n");
}

const finish = (raw: { speaker: Speaker; text: string }[]): Turn[] => {
  const split: { speaker: Speaker; text: string }[] = [];
  for (const t of raw) {
    // Restos de formato del modelo («**Ana:** …», comillas de bloque): no son parte de lo que se dice.
    const text = t.text.replace(/\s+/g, " ").replace(/^(?:\*{1,2}|>\s*)+\s*/, "").replace(/\s*\*{1,2}$/, "").trim();
    if (!text) continue;
    if (text.length <= DIALOGUE_MAX_TURN_CHARS) { split.push({ speaker: t.speaker, text }); continue; }
    for (const seg of narrationSegments(text, 200)) split.push({ speaker: t.speaker, text: seg });
  }
  return split.map((t, i) => ({ id: turnId(i), speaker: t.speaker, text: t.text, kind: classifyTurn(t.text, i, split.length) }));
};

function check(turns: Turn[], source: DialogueSource, repairs: string[], names: Record<Speaker, string>): DialogueResult {
  if (turns.length > DIALOGUE_MAX_TURNS) return { ok: false, code: "GUION_DEMASIADO_LARGO", message: `El guion tiene ${turns.length} turnos y el máximo por episodio es ${DIALOGUE_MAX_TURNS}. Divide el episodio en dos o acórtalo. No se hizo ningún cargo.` };
  const speakers = new Set(turns.map((t) => t.speaker));
  if (turns.length < 2 || speakers.size < 2) {
    const who = names[turns[0]?.speaker ?? "A"];
    return { ok: false, code: "UN_SOLO_HABLANTE", message: `En el guion solo habla ${who}. Una conversación necesita a los dos presentadores: pulsa «Escribir la conversación con IA» (paso 4) y Atomivid escribe el diálogo y asigna quién dice cada parte. No se hizo ningún cargo.` };
  }
  return { ok: true, turns, source, repairs };
}

/**
 * Normaliza un guion de conversación al contrato de turnos A/B. `dialogue` (opcional) son los turnos estructurados que
 * escribió la IA: se usan si el cuadro «Guion» sigue siendo exactamente su texto (si la persona lo editó, manda el texto).
 */
export function normalizeDialogue(script: string, names: Record<Speaker, string>, dialogue?: readonly { speaker: Speaker; text: string }[] | null): DialogueResult {
  if (norm(names.A) && norm(names.A) === norm(names.B)) return { ok: false, code: "NOMBRES_IGUALES", message: `Los dos presentadores se llaman «${names.A}». Ponles nombres distintos para saber quién habla en cada turno. No se hizo ningún cargo.` };
  const text = String(script ?? "").replace(/\r\n?/g, "\n").trim();
  if (dialogue && dialogue.length >= 2) {
    const parsed = Dialogue.safeParse(dialogue);
    if (parsed.success && norm(renderDialogue(parsed.data, names)) === norm(text)) return check(finish(parsed.data), "estructurado", [], names);
  }
  if (text.length < 20) return { ok: false, code: "GUION_VACIO", message: "Todavía no hay conversación. Escribe tu idea en «¿Cuál es tu idea?» y pulsa «Escribir la conversación con IA» (paso 4): Atomivid escribe el diálogo y asigna quién habla. No se hizo ningún cargo." };

  // 2) Etiquetas reconocidas por el parser histórico (dos hablantes como mucho).
  const p = parseLabeledScript(text, names);
  if (p) {
    const repairs: string[] = [];
    const lines = text.split("\n");
    const firstLabeled = lines.findIndex((l) => LABEL_LINE.test(l) && !/^https?$/i.test((LABEL_LINE.exec(l)?.[1] ?? LABEL_LINE.exec(l)?.[2] ?? "").trim()));
    const preamble = firstLabeled > 0 ? lines.slice(0, firstLabeled).join(" ").replace(/\s+/g, " ").trim() : "";
    // Antes, el texto anterior a la primera etiqueta se perdía en silencio: ahora lo dice quien abre (visible).
    const raw = p.turns.map((t) => ({ speaker: t.speaker, text: t.text }));
    if (preamble) { raw.unshift({ speaker: raw[0]?.speaker ?? "A", text: preamble }); repairs.push(`El texto antes del primer turno lo dice ${names[raw[0].speaker]}.`); }
    const labels = new Set(lines.map((l) => LABEL_LINE.exec(l)).filter((m): m is RegExpExecArray => !!m).map((m) => norm((m[1] ?? m[2] ?? "").trim())).filter((l) => l !== "http" && l !== "https"));
    const unknown = [...labels].filter((l) => !labelOwner(l, names));
    // Dos líneas «Algo: …» que no son los presentadores (p. ej. «Razas alienígenas: …» + «Tema: …») son una idea con
    // dos puntos, no una conversación: se pide escribirla con Atomivid en lugar de producir 2 «turnos» sin sentido.
    if (unknown.length > 0 && unknown.length === labels.size && raw.length < 4) return { ok: false, code: "IDEA_SIN_GUION", message: IDEA_MESSAGE };
    if (unknown.length) repairs.push(`Etiquetas asignadas a los presentadores: ${unknown.slice(0, 4).join(", ")}.`);
    return check(finish(raw), repairs.length ? "etiquetas_reparadas" : "etiquetas", repairs, names);
  }

  // 3) Etiquetas con 3+ nombres distintos (p. ej. «Narrador:», nombres que no son los elegidos): las de los presentadores
  //    van a su persona; cualquier otra se asigna alternando respecto al turno anterior (determinista).
  const labeled = text.split("\n").map((l) => LABEL_LINE.exec(l));
  if (labeled.filter(Boolean).length >= 2) {
    const raw: { speaker: Speaker; text: string; label: string | null }[] = [];
    for (const [i, m] of labeled.entries()) {
      const line = text.split("\n")[i];
      if (m && !/^https?$/i.test((m[1] ?? m[2] ?? "").trim())) raw.push({ speaker: "A", text: m[3].trim(), label: norm((m[1] ?? m[2]).trim()) });
      else if (line.trim()) { if (raw.length) raw[raw.length - 1].text += " " + line.trim(); else raw.push({ speaker: "A", text: line.trim(), label: null }); }
    }
    const owner = (lab: string | null): Speaker | null => (lab ? labelOwner(lab, names) : null);
    const unknown = new Set<string>();
    let prev: Speaker | null = null;
    for (const r of raw) {
      const o = owner(r.label);
      r.speaker = o ?? (prev === "A" ? "B" : prev === "B" ? "A" : "A");
      if (!o && r.label) unknown.add(r.label);
      prev = r.speaker;
    }
    const repairs = unknown.size ? [`Etiquetas que no son los presentadores (${[...unknown].slice(0, 4).join(", ")}) se asignaron alternando entre ${names.A} y ${names.B}.`] : [];
    return check(finish(raw), "etiquetas_reparadas", repairs, names);
  }

  // 4) Sin etiquetas: varios párrafos → alternancia visible; un solo párrafo es una idea, no un guion.
  const paras = text.split(/\n\s*\n/).map((x) => x.replace(/\s+/g, " ").trim()).filter(Boolean);
  if (paras.length >= 2) {
    const raw = paras.map((t, i) => ({ speaker: (i % 2 ? "B" : "A") as Speaker, text: t }));
    return check(finish(raw), "alternancia_parrafos", [`El texto no indicaba quién habla: los párrafos se alternan entre ${names.A} y ${names.B}. Si prefieres una conversación escrita por Atomivid, pulsa «Escribir la conversación con IA» (paso 4).`], names);
  }
  return { ok: false, code: "IDEA_SIN_GUION", message: IDEA_MESSAGE };
}

/** Igual que normalizeDialogue, pero lanza ScriptContractError (lo usa el orquestador). */
export function dialogueTurnsOrThrow(script: string, names: Record<Speaker, string>, dialogue?: readonly { speaker: Speaker; text: string }[] | null): { turns: Turn[]; source: DialogueSource; repairs: string[] } {
  const r = normalizeDialogue(script, names, dialogue);
  if (!r.ok) throw new ScriptContractError(r.code, r.message);
  return r;
}
