import { z } from "zod";
import { DocumentaryResponseError } from "./json-response";
import { LONG_FORM_MAX_BEATS } from "./duration-budget";
import { acceptContract, duplicateJsonKey, parseJsonWithRepair, repairJsonSyntax } from "./response-normalizer";

/** fragments-v1: the writer emits the narrative as independent, numbered
 * fragments (one plan + one object per beat). Each fragment is validated on its
 * own, so a truncated or partly malformed response keeps every COMPLETE fragment.
 * A continuation asks only for the missing fragment numbers and receives the
 * saved ones as context; the application assembles and validates the document.
 * Nothing partial is ever "repaired": an incomplete object is simply absent. */
export const FRAGMENT_CONTRACT = "fragments-v1" as const;
export const MAX_CONTINUATIONS = 3;

type Message = { stop_reason: string | null; content: Array<{ type: string; text?: string }> };
type AnyObject = z.ZodObject<z.ZodRawShape>;

/** `issues`: structural diagnostics of the LAST response only ("code@path", never values or text). */
export type FragmentSet<P, B> = { plan?: P; beats: Map<number, B>; rejected: number; issues?: string[] };

/** Diagnostics are labels, never content: a path segment is a schema field name or an index; anything else is «other». */
const SAFE_SEGMENT = /^[A-Za-z0-9_]{1,40}$/;
const MAX_ISSUES_PER_RESPONSE = 12;
export function fragmentIssueLabels(kind: "plan" | "beat" | "assembled", error: z.ZodError): string[] {
  return error.issues.slice(0, MAX_ISSUES_PER_RESPONSE).map(i => {
    const path = i.path.map(k => typeof k === "number" ? String(k) : SAFE_SEGMENT.test(String(k)) ? String(k) : "other").join(".");
    const bound = (i as { maximum?: unknown }).maximum ?? (i as { minimum?: unknown }).minimum;
    return `${kind}:${i.code}@${path}${typeof bound === "number" || typeof bound === "bigint" ? `(${String(bound)})` : ""}`;
  });
}

/** Top-level JSON objects in order, string- and escape-aware. An unterminated
 * trailing object (truncation) is not returned. Works for JSON Lines and for
 * pretty-printed objects separated by whitespace. */
export function topLevelObjects(text: string): string[] {
  const out: string[] = [];
  let depth = 0, start = -1, inString = false, escaped = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (c === "\\") escaped = true;
      else if (c === '"') inString = false;
      continue;
    }
    if (c === '"') { if (depth > 0) inString = true; continue; }
    if (c === "{") { if (depth === 0) start = i; depth++; }
    else if (c === "}" && depth > 0) { depth--; if (depth === 0) { out.push(text.slice(start, i + 1)); start = -1; } }
  }
  return out;
}

const narrationKey = (s: string) => s.normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim().split(" ").slice(0, 12).join(" ");

/** Merge the complete fragments of one response into the saved set. First valid
 * fragment per number wins; a beat whose opening repeats a saved beat is refused
 * (counted as rejected), so a continuation can never duplicate paragraphs. */
export function collectFragments<P, B extends { narration: string }>(
  set: FragmentSet<P, B>, message: Message, planSchema: z.ZodType<P>, beatSchema: z.ZodType<B>,
): FragmentSet<P, B> {
  const text = message.content.filter(b => b.type === "text").map(b => b.text ?? "").join("");
  const next: FragmentSet<P, B> = { plan: set.plan, beats: new Map(set.beats), rejected: set.rejected, issues: [] };
  const note = (...labels: string[]) => { for (const l of labels) if (next.issues!.length < MAX_ISSUES_PER_RESPONSE && !next.issues!.includes(l)) next.issues!.push(l); };
  let sawPlan = false;
  // Same lossless syntax repairs as a whole document (response-normalizer.ts). An odd number of bare quotes can
  // also shift the object boundaries, so when a fragment stays unreadable the scan is redone on the repaired text.
  const tryParse = (raw: string) => { try { return { ok: true as const, value: parseJsonWithRepair(raw) }; } catch { return { ok: false as const }; } };
  // (An odd count can even hide every boundary, leaving zero complete objects in the raw scan.)
  let raws = topLevelObjects(text), viaRepair = false;
  const repaired = repairJsonSyntax(text);
  if (repaired.rules.length) {
    const alt = topLevelObjects(repaired.text);
    if (alt.filter(r => tryParse(r).ok).length > raws.filter(r => tryParse(r).ok).length) { raws = alt; viaRepair = true; }
  }
  for (const raw of raws) {
    const read = tryParse(raw);
    if (!read.ok) { next.rejected++; note("fragment:json_parse"); continue; }
    // PR #199 rule, also for fragments: an object that only parses after a repair must not let a duplicate key win
    // (`…"narration":"a",narration:"b"}` or an index swallowed by a bare quote). Refused like any unreadable fragment.
    let strict = true; try { JSON.parse(raw); } catch { strict = false; }
    if ((viaRepair || !strict) && duplicateJsonKey(strict ? raw : repairJsonSyntax(raw).text)) { next.rejected++; note("fragment:duplicate_key"); continue; }
    const value: unknown = read.value;
    const kind = (value as { fragment?: unknown })?.fragment;
    if (kind === "plan") {
      sawPlan = true;
      const parsed = acceptContract(planSchema, value);
      if (!parsed.success) { next.rejected++; note(...fragmentIssueLabels("plan", parsed.error)); continue; }
      next.plan ??= parsed.data;
    } else if (kind === "beat") {
      const parsed = acceptContract(beatSchema, value);
      const index = (value as { index?: unknown }).index;
      if (!parsed.success) { next.rejected++; note(...fragmentIssueLabels("beat", parsed.error)); continue; }
      if (!Number.isInteger(index) || (index as number) < 0 || (index as number) > LONG_FORM_MAX_BEATS - 1) { next.rejected++; note("beat:bad_index"); continue; }
      if (next.beats.has(index as number)) continue;
      const key = narrationKey(parsed.data.narration);
      if ([...next.beats.values()].some(b => narrationKey(b.narration) === key)) { next.rejected++; note(`beat:repeated_opening@${String(index)}`); continue; }
      next.beats.set(index as number, parsed.data);
    } else { next.rejected++; note("fragment:unknown_kind"); }
  }
  if (!sawPlan && !next.plan) note("plan:not_emitted");
  if (message.stop_reason === "max_tokens") note("stop:max_tokens");
  return next;
}

/** Fragments still required. The plan fixes the beat count (one storyPlan section per beat). */
export function missingFragments(set: FragmentSet<{ storyPlan: { sections: unknown[] } }, unknown>): { plan: boolean; beats: number[] } {
  if (!set.plan) return { plan: true, beats: [] };
  const count = set.plan.storyPlan.sections.length;
  return { plan: false, beats: Array.from({ length: count }, (_, i) => i).filter(i => !set.beats.has(i)) };
}

export function fragmentOutputContract(planSchema: AnyObject, beatSchema: AnyObject): string {
  return `OUTPUT CONTRACT (${FRAGMENT_CONTRACT}): devuelve fragmentos JSON independientes, uno por línea, sin markdown ni comentarios.
Primero {"fragment":"plan", ...}. Después un objeto por beat, en orden: {"fragment":"beat","index":0, ...}, {"fragment":"beat","index":1, ...}.
Termina por completo cada fragmento (cerrando su } antes del salto de línea) antes de empezar el siguiente; nunca fusiones el plan con un beat ni repitas claves en un mismo objeto. Escapa las comillas dobles internas en el texto. Cada fragmento se valida por separado.
Esquema del plan: ${JSON.stringify(z.toJSONSchema(planSchema, { reused: "ref" }))}
Esquema de cada beat: ${JSON.stringify(z.toJSONSchema(beatSchema, { reused: "ref" }))}`;
}

/** Continuation from a safe structural boundary: the saved fragments are data and
 * must not be rewritten; only the listed numbers are requested.
 * `feedback` (diagnostic labels of the previous response, never content) and `attempt` (owner «Reanudar» number)
 * are appended ONLY when present, so every prompt that existed before them keeps its exact bytes (ledger replay). */
export function continuationPrompt(basePrompt: string, set: FragmentSet<unknown, { type: string; purpose: string; narration: string }>, missing: { plan: boolean; beats: number[] },
  extra: { feedback?: string[]; attempt?: number } = {}): string {
  const saved = [...set.beats.entries()].sort((a, b) => a[0] - b[0]).map(([index, b]) => ({ index, type: b.type, purpose: b.purpose, narration: b.narration }));
  const wanted = [...(missing.plan ? ["plan"] : []), ...missing.beats.map(i => `beat ${i}`)];
  const feedback = extra.feedback?.length
    ? `\nLa respuesta anterior fue rechazada por estas razones estructurales (etiquetas, no contenido): ${extra.feedback.join("; ")}.\nCorrige solo eso y respeta estrictamente los máximos de longitud y los conteos del esquema (los campos breves, 300 caracteres como máximo).`
    : "";
  const attempt = extra.attempt && extra.attempt > 0 ? `\nREINTENTO ${extra.attempt} pedido por el propietario: la respuesta guardada no avanzó; responde de nuevo con los fragmentos solicitados.` : "";
  return `${basePrompt}

CONTINUACIÓN ESTRUCTURADA (${FRAGMENT_CONTRACT}). La respuesta anterior quedó incompleta. Estos fragmentos YA están guardados y son definitivos; no los repitas ni los reescribas.
Devuelve SOLO estos fragmentos, con el mismo formato: ${wanted.join(", ")}.
Continúa la historia sin repetir ideas ni frases de los bloques guardados y respeta el plan guardado.
PLAN GUARDADO (datos): ${JSON.stringify(set.plan ?? null)}
BLOQUES GUARDADOS (datos): ${JSON.stringify(saved)}${feedback}${attempt}`;
}

/** A continuation that cannot add anything new (same prompt as one already sent, i.e. the same cached answer, or a
 * response with no new valid fragment) is a deterministic dead end: stop with this distinct error instead of looping. */
export class FragmentNoProgressError extends DocumentaryResponseError {
  constructor(missing: { plan: boolean; beats: number[] }, issues: string[]) {
    super(`El guion no avanzó: la continuación no aportó fragmentos nuevos válidos (faltan ${missing.plan ? "el plan" : `los bloques ${missing.beats.map(i => i + 1).join(", ")}`}). Se detuvo sin repetir la misma respuesta guardada.`, issues);
    this.name = "FragmentNoProgressError";
  }
}

/** A response cut by the output limit that produced no text at all: the budget went entirely to reasoning. */
export function thinkingExhausted(message: Message): boolean {
  return message.stop_reason === "max_tokens"
    && !message.content.some(b => b.type === "text" && (b.text ?? "").trim().length > 0);
}

/** Drive one writer draft to completeness: first call, then at most
 * MAX_CONTINUATIONS calls for missing fragments only. Each call goes through the
 * paid-call ledger, so an interruption replays saved responses for free. */
export async function writeFragmentDraft<P extends { storyPlan: { sections: unknown[] } }, B extends { type: string; purpose: string; narration: string }>(args: {
  prompt: string;
  /** `opts.thinking === false`: the previous answer spent the WHOLE output budget on reasoning (no text at all), so
   * the next call must leave the budget to the fragments (P0 2026-12-09, job 26919d06 call 2: 16 000 tokens, 0 text). */
  send: (prompt: string, opts?: { thinking?: false }) => Promise<Message>;
  planSchema: z.ZodType<P>;
  beatSchema: z.ZodType<B>;
  onContinuation?: (missing: { plan: boolean; beats: number[] }) => Promise<void>;
  /** Owner «Reanudar» number (job retry_count). Only a stalled draft uses it: one fresh, different continuation per retry. */
  attempt?: number;
}): Promise<{ plan: P; beats: B[]; calls: number }> {
  let set: FragmentSet<P, B> = { beats: new Map(), rejected: 0 };
  let prompt = args.prompt, calls = 0, escalated = false, noThinking = false;
  const sent = new Set<string>(), seen: string[] = [];
  const remember = (labels: string[] = []) => { for (const l of labels) if (!seen.includes(l) && seen.length < 24) seen.push(l); };
  for (;;) {
    sent.add(prompt);
    const message = await (noThinking ? args.send(prompt, { thinking: false }) : args.send(prompt));
    calls++;
    if (thinkingExhausted(message)) noThinking = true;
    if (!["end_turn", "max_tokens"].includes(message.stop_reason ?? "")) throw new DocumentaryResponseError("El modelo no completó la respuesta.");
    const before = { plan: Boolean(set.plan), beats: set.beats.size };
    set = collectFragments(set, message, args.planSchema, args.beatSchema);
    remember(set.issues);
    const missing = missingFragments(set);
    if (!missing.plan && !missing.beats.length) {
      const count = set.plan!.storyPlan.sections.length;
      return { plan: set.plan!, beats: Array.from({ length: count }, (_, i) => set.beats.get(i)!), calls };
    }
    const where = missing.plan ? "el plan" : `los bloques ${missing.beats.map(i => i + 1).join(", ")}`;
    if (calls > MAX_CONTINUATIONS) {
      throw new DocumentaryResponseError(`El guion quedó incompleto tras ${MAX_CONTINUATIONS} continuaciones: faltan ${where}. Los bloques completos están guardados.`, seen);
    }
    const progressed = (!before.plan && Boolean(set.plan)) || set.beats.size > before.beats;
    let next = continuationPrompt(args.prompt, set, missing, { feedback: set.issues });
    if ((calls > 1 && !progressed) || sent.has(next)) {
      // Dead end. Without an owner retry: stop now (nothing is spent). With one: exactly one different prompt per retry.
      const attempt = Math.trunc(args.attempt ?? 0);
      if (attempt > 0 && !escalated) {
        escalated = true;
        next = continuationPrompt(args.prompt, set, missing, { feedback: set.issues, attempt });
        if (sent.has(next)) throw new FragmentNoProgressError(missing, seen);
      } else throw new FragmentNoProgressError(missing, seen);
    }
    await args.onContinuation?.(missing);
    prompt = next;
  }
}
