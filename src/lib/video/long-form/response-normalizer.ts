/**
 * Capa B — normalización técnica tolerante (Operación rescate del motor editorial, 2026-10-23).
 *
 * Los contratos JSON de Long Form son SOLO de prompt (sin gramática del proveedor), así que el modelo
 * produce ruido de forma inevitable. Antes, cada micro-llamada validaba con `.strict()` y cualquier
 * diferencia de forma se convertía en un fallo terminal "La respuesta no cumple el formato editorial
 * requerido", aunque el contenido fuera correcto y estuviera pagado (incidentes 23d86d0a / 8c330c37).
 *
 * Esta capa separa FORMA de CONTENIDO con un conjunto CERRADO de reglas sin pérdida de significado:
 *  R1 `empty_unknown_key`: clave no reconocida por el esquema con valor null o texto en blanco.
 *  (R2 genérico RETIRADO tras las auditorías de Claude A2 y ChatGPT P0: descartar primitivas desconocidas
 *   con contenido podía borrar un veredicto más estricto, p. ej. `evidence.delivered:false`. Los ecos de
 *   cita/índice solo se aceptan por contrato y verificados contra el catálogo: ver editorial-opening-repair.ts.)
 * Todo lo demás sigue fallando igual: campos ausentes o mal tipados, enums fuera de contrato, valores
 * fuera de rango, claves desconocidas con contenido fuera de una evidencia, objetos/arrays extra.
 * El valor de entrada nunca se muta: la respuesta pagada guardada sigue byte-idéntica para auditoría.
 */
import { z } from "zod";

export type NormalizationRule = "empty_unknown_key" | "enum_alias";

/**
 * R3 `enum_alias` (P0 2026-12-09, jobs 26919d06 / c2e24d3c): the writer crossed two closed vocabularies —
 * it put beat types (`escalation`, `twist`) in `storyPlan.sections[].tension` and a tension value
 * (`reflection`) in a beat `type`. Each paid response was then rejected whole. A CLOSED alias table per field
 * name maps a drifted label to its contract value; it applies only where the schema itself reports
 * `invalid_value` AND the target is one of the options the schema lists for that exact path. `tension` is never
 * read downstream (plan metadata) and a beat `type` only labels pacing, so no narration, fact or claim changes.
 * Anything not in the table keeps the original rejection.
 */
const ENUM_ALIASES: Record<string, Record<string, string>> = {
  tension: {
    hook: "rise", setup: "rise", discovery: "rise", escalation: "rise", twist: "rise", climax: "rise", build: "rise",
    buildup: "rise", rising: "rise", tension: "rise", suspense: "rise", next_curiosity: "rise",
    insight: "reflection", pause: "reflection", reflective: "reflection", contemplation: "reflection",
    payoff: "release", resolution: "release", resolve: "release", falling: "release", relief: "release",
  },
  type: {
    reflection: "insight", reflective: "insight", analysis: "insight", lesson: "insight",
    revelation: "twist", reveal: "twist", reversal: "twist",
    climax: "escalation", rise: "escalation", rising: "escalation", tension: "escalation",
    context: "setup", background: "setup", introduction: "setup", intro: "setup",
    resolution: "payoff", conclusion: "payoff", release: "payoff", ending: "payoff",
    cliffhanger: "next_curiosity", teaser: "next_curiosity", outro: "next_curiosity",
    opening: "hook", investigation: "discovery", exploration: "discovery",
  },
};

function aliasFor(field: string, raw: unknown, options: readonly unknown[]): string | null {
  // Only the two narrative-label fields of the table. Review verdicts (`function`, `severity`, `kind`…) stay
  // byte-strict: an approval value is never reinterpreted (bigfoot-review-regression).
  if (typeof raw !== "string" || !Object.prototype.hasOwnProperty.call(ENUM_ALIASES, field)) return null;
  const key = raw.trim().toLowerCase().replace(/[\s-]+/g, "_");
  if (options.includes(key)) return key; // case/spacing drift only
  const target = ENUM_ALIASES[field]?.[key];
  return target && options.includes(target) ? target : null;
}
export type NormalizationAction = { rule: NormalizationRule; path: string };
export type Normalized = { value: unknown; actions: NormalizationAction[] };

const isBlank = (v: unknown) => v === null || v === undefined || (typeof v === "string" && v.trim() === "");

function objectAt(root: unknown, path: readonly PropertyKey[]): Record<string, unknown> | null {
  let node: unknown = root;
  for (const key of path) {
    if (node === null || typeof node !== "object") return null;
    node = (node as Record<PropertyKey, unknown>)[key];
  }
  return node !== null && typeof node === "object" && !Array.isArray(node) ? node as Record<string, unknown> : null;
}

/** Aplica R1 solo donde el propio esquema reporta `unrecognized_keys`. Determinista e idempotente. */
export function normalizeToContract<T extends z.ZodType>(schema: T, value: unknown): Normalized {
  let current = value;
  const actions: NormalizationAction[] = [];
  for (let round = 0; round < 8; round++) {
    const parsed = schema.safeParse(current);
    if (parsed.success) break;
    let changed = false;
    for (const issue of parsed.error.issues) {
      if (issue.code === "invalid_value" && issue.path.length) {
        const field = issue.path[issue.path.length - 1];
        const options = (issue as { values?: unknown[] }).values ?? [];
        if (current === value) current = structuredClone(value);
        const parent = objectAt(current, issue.path.slice(0, -1));
        if (!parent || typeof field !== "string") continue;
        const target = aliasFor(field, parent[field], options);
        if (target === null || target === parent[field]) continue;
        parent[field] = target;
        actions.push({ rule: "enum_alias", path: issue.path.map(String).join(".") });
        changed = true;
        continue;
      }
      if (issue.code !== "unrecognized_keys") continue;
      if (current === value) current = structuredClone(value);
      const target = objectAt(current, issue.path);
      if (!target) continue;
      for (const key of (issue as { keys: string[] }).keys) {
        if (!Object.prototype.hasOwnProperty.call(target, key)) continue;
        const rule: NormalizationRule | null = isBlank(target[key]) ? "empty_unknown_key" : null;
        if (!rule) continue;
        delete target[key];
        actions.push({ rule, path: issue.path.map(String).join(".") });
        changed = true;
      }
    }
    if (!changed) break;
  }
  return { value: current, actions };
}

/** Texto -> documento JSON. Acepta solo envolturas sin contenido: BOM, espacios y UNA valla ``` (con o
 * sin etiqueta json, con o sin salto de línea). Nunca extrae JSON de prosa ni rescata objetos parciales. */
export function extractJsonDocument(text: string): unknown {
  const t = text.replace(/^\uFEFF/, "").trim();
  const fenced = t.match(/^```(?:json|JSON)?[ \t]*\r?\n?([\s\S]*?)\r?\n?[ \t]*```$/);
  const doc = fenced ? fenced[1] : t;
  return parseJsonWithRepair(doc);
}

/**
 * Incident 12045fcd (2026-10-23, job e8048599, visual plan of block 7): a complete answer (end_turn) carried one
 * object key without quotes — `…,"place":"",era:"",…` — and the whole paid plan was unreadable. Two lossless,
 * syntax-only repairs, applied by a string-aware scan and ONLY when the document does not parse as is:
 *  - `unquoted_key`: an identifier in KEY position (right after `{` or `,`, immediately followed by `:`) is quoted;
 *  - `trailing_comma`: a comma directly before `}` or `]` is removed.
 * Nothing inside strings is touched, no value is invented, prose around a document is still refused, and a
 * document that remains invalid after these two repairs keeps the original error. The stored response is unchanged.
 */
/** First key that appears twice in the same object of a (valid) JSON text, or null. String-aware scan. */
export function duplicateJsonKey(text: string): string | null {
  const stack: (Set<string> | null)[] = [];   // a Set per open object, null per open array
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === "{") stack.push(new Set());
    else if (c === "[") stack.push(null);
    else if (c === "}" || c === "]") stack.pop();
    else if (c === '"') {
      let j = i + 1;
      for (; j < text.length; j++) { if (text[j] === "\\") j++; else if (text[j] === '"') break; }
      let k = j + 1; while (k < text.length && /\s/.test(text[k])) k++;
      const keys = stack[stack.length - 1];
      if (text[k] === ":" && keys) {
        const key = JSON.parse(text.slice(i, j + 1)) as string;
        if (keys.has(key)) return key;
        keys.add(key);
      }
      i = j;
    }
  }
  return null;
}

export function repairJsonSyntax(src: string, mismatch: "convert" | "drop" = "convert"): { text: string; rules: string[] } {
  let out = "", inString = false, escaped = false, isKey = false, quoted = 0, commas = 0, inner = 0, mismatched = 0;
  const stack: ("{" | "[")[] = [];
  const lastSignificant = () => { for (let k = out.length - 1; k >= 0; k--) if (!/\s/.test(out[k])) return out[k]; return ""; };
  const skipWs = (k: number) => { while (k < src.length && /\s/.test(src[k])) k++; return k; };
  // P0 2026-12-09 (job c2e24d3c, final narrative n17/n21): a narration quoted a phrase with bare `"` inside a
  // string value. A `"` inside a string closes it ONLY when what follows is structurally possible for the
  // enclosing container; otherwise it is the model's own quotation mark and is escaped (`\"`). Every character
  // is kept: the decoded text is exactly what the model wrote. A document still invalid afterwards is refused.
  const keyAt = (m: number) => {   // `"…`, or an unquoted identifier (optionally with a stray closing `"`) followed by `:`
    if (src[m] === '"') return true;
    let k = m; while (k < src.length && /[\w$]/.test(src[k])) k++;
    if (!(k > m && /[A-Za-z_$]/.test(src[m]))) return false;
    const next = skipWs(k);
    if (src[next] === ":") return true;
    return src[next] === '"' && src[skipWs(next + 1)] === ":";
  };
  // Only an unambiguous quotation mark is escaped. A key, or a quote followed by `"` / `:` (a missing comma or
  // colon), keeps the original error: those are structural mistakes, and repairing them could merge two fields.
  const closesCleanly = (i: number) => {   // the quote at i is followed by a structurally valid continuation
    const top = stack[stack.length - 1];
    const k = skipWs(i + 1);
    if (k >= src.length) return true;
    if (src[k] === "}") return top === "{";
    if (src[k] === "]") return top === "[";
    if (src[k] !== ",") return false;
    const m = skipWs(k + 1);
    return m >= src.length || (top === "{" ? keyAt(m) || src[m] === "}" : /["{[\-0-9tfn\]]/.test(src[m]));
  };
  const prevSignificant = (i: number) => { let a = i - 1; while (a >= 0 && /\s/.test(src[a])) a--; return a >= 0 ? src[a] : ""; };
  const closes = (i: number) => {
    if (isKey) return true;
    const top = stack[stack.length - 1];
    // Inside an array, a quote right after `,` opens the NEXT element (`["a" x,"b"]`): escaping it would merge two
    // elements into one string. Keep the original error instead.
    if (top === "[" && prevSignificant(i) === ",") return true;
    const k = skipWs(i + 1);
    if (k >= src.length) return true;
    const n = src[k];
    // `…said "hello.""` — a quotation that ends the text: this quote is inner when the NEXT one closes cleanly.
    if (n === '"') return !(k === i + 1 && closesCleanly(k));
    if (n === ":" || n === "}" || n === "]") return true;
    if (n === ",") {
      const m = skipWs(k + 1);
      if (m >= src.length) return true;
      return top === "{" ? keyAt(m) || src[m] === "}" : /["{[\-0-9tfn\]]/.test(src[m]);
    }
    return stack.length === 0;
  };
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (inString) {
      if (escaped) { escaped = false; out += c; continue; }
      if (c === "\\") { escaped = true; out += c; continue; }
      if (c === '"') {
        if (closes(i)) { inString = false; out += c; }
        else { out += '\\"'; inner++; }
        continue;
      }
      out += c; continue;
    }
    if (c === '"') {
      const prev = lastSignificant();
      isKey = stack[stack.length - 1] === "{" && (prev === "{" || prev === ",");
      inString = true; out += c; continue;
    }
    if (c === "{" || c === "[") { stack.push(c); out += c; continue; }
    if (c === "}" || c === "]") {
      // P0 2026-12-09 (26919d06 n3, c2e24d3c n17): an object opened with `{` and closed with `]` (or the reverse).
      // The closer is replaced by the one that matches its opener; no text changes. Anything still unbalanced fails.
      // `drop` variant (c2e24d3c n17): the closer is a stray extra one — it is removed and its opener stays open.
      const top = stack[stack.length - 1];
      const want = top === "{" ? "}" : top === "[" ? "]" : c;
      if (want !== c) { mismatched++; if (mismatch === "drop") continue; }
      stack.pop(); out += want; continue;
    }
    if (c === ",") {
      const k = skipWs(i + 1);
      if (src[k] === "}" || src[k] === "]") { commas++; continue; }
      out += c; continue;
    }
    if (/[A-Za-z_$]/.test(c) && (lastSignificant() === "{" || lastSignificant() === ",")) {
      let k = i; while (k < src.length && /[\w$]/.test(src[k])) k++;
      const m = skipWs(k);
      if (src[m] === ":") { out += `"${src.slice(i, k)}"`; quoted++; i = k - 1; continue; }
      if (src[m] === '"' && src[skipWs(m + 1)] === ":") { out += `"${src.slice(i, k)}"`; quoted++; i = m; continue; }
    }
    out += c;
  }
  return { text: out, rules: [
    ...(quoted ? [`unquoted_key*${quoted}`] : []),
    ...(commas ? [`trailing_comma*${commas}`] : []),
    ...(inner ? [`unescaped_inner_quote*${inner}`] : []),
    ...(mismatched ? [`${mismatch === "drop" ? "stray_close" : "mismatched_close"}*${mismatched}`] : []),
  ] };
}

const errorPosition = (e: unknown): number | null => {
  const m = String((e as Error)?.message ?? "").match(/position (\d+)/);
  return m ? Number(m[1]) : null;
};
/**
 * Second pass for bare quotes the local rule cannot decide (`… "word", then …` inside a narration, job c2e24d3c
 * n17 and job 26919d06 n3): JSON.parse reports where it got lost; one of the quotes just before that point is the
 * model's quotation mark. Try escaping each candidate (nearest first) and keep the one that moves the error furthest
 * (or makes the document valid). Only `\` is ever inserted before an existing `"`: no character is removed, added
 * to the text or reordered. Bounded (steps × candidates) and deterministic; a document that does not become valid
 * keeps the original error.
 */
export function escapeQuotesByParseFeedback(text: string, maxSteps = 16, window = 40): { text: string; escaped: number } | null {
  let t = text, escaped = 0;
  for (let step = 0; step <= maxSteps; step++) {
    let pos: number | null;
    try { JSON.parse(t); return escaped ? { text: t, escaped } : null; } catch (e) { pos = errorPosition(e); }
    if (pos === null || step === maxSteps) return null;
    let best: { t: string; pos: number } | null = null;
    let seen = 0;
    for (let q = Math.min(pos, t.length - 1); q > 0 && seen < window; q--) {
      if (t[q] !== '"' || t[q - 1] === "\\") continue;
      seen++;
      // A quote in structural position (after `{ [ , : "` or before `:` / `"`) is a key or a value boundary:
      // escaping it could merge two fields or two array elements into one string (`{"a":["x" "b"]}`). Never a candidate.
      let a = q - 1; while (a >= 0 && /\s/.test(t[a])) a--;
      let b = q + 1; while (b < t.length && /\s/.test(t[b])) b++;
      if ("{[,:\"".includes(t[a] ?? "") || t[b] === ":" || t[b] === '"') continue;
      const candidate = `${t.slice(0, q)}\\${t.slice(q)}`;
      try { JSON.parse(candidate); return { text: candidate, escaped: escaped + 1 }; }
      catch (e) { const p = errorPosition(e); if (p !== null && p > pos + 1 && (!best || p > best.pos)) best = { t: candidate, pos: p }; }
    }
    if (!best) return null;
    t = best.t; escaped++;
  }
  return null;
}

/** Parse ONE JSON document: as is, or after the lossless syntax repairs above, never with a duplicate key. */
export function parseJsonWithRepair(doc: string): unknown {
  try { return JSON.parse(doc); }
  catch (error) {
    // A crossed closer is only ever CONVERTED here. A stray root `]` stays with the editorial reader
    // (editorial-json.ts), which accepts exactly one and only behind the full review schema.
    const syntax = repairJsonSyntax(doc);
    let repaired = syntax;
    try { JSON.parse(syntax.text); }
    catch {
      const fed = escapeQuotesByParseFeedback(syntax.text);
      if (fed) repaired = { text: fed.text, rules: [...syntax.rules, `quote_by_parse_feedback*${fed.escaped}`] };
    }
    if (!repaired.rules.length) throw error;
    let value: unknown;
    try { value = JSON.parse(repaired.text); } catch { throw error; } // still invalid → the original rejection stands
    // Audit of PR #199: `{"supported":false,supported:true}` must not become valid JSON whose last key silently
    // wins. A repaired document with a duplicate key in the same object is refused with the original error.
    const dup = duplicateJsonKey(repaired.text);
    // Auditoría Codex A6: the key NAME is model output (it can be any text): log only that a duplicate exists.
    if (dup) { console.warn("[atomivid:documentary-format-refused]", JSON.stringify({ rules: repaired.rules, duplicateKey: true })); throw error; }
    console.warn("[atomivid:documentary-format-normalized]", JSON.stringify(repaired.rules));
    return value;
  }
}

/** Punto ÚNICO de aceptación para todos los contratos de micro-llamadas (revisión, reparaciones de apertura,
 * funciones, anclas visuales, escenas y plan visual): R1 y luego el esquema completo, sin otra tolerancia. */
export function acceptContract<T extends z.ZodType>(schema: T, value: unknown): z.ZodSafeParseResult<z.output<T>> {
  const normalized = normalizeToContract(schema, value);
  // Paths come from the schema's own issues; any segment that is not a plain field name or index is masked anyway.
  if (normalized.actions.length) console.warn("[atomivid:documentary-format-normalized]", JSON.stringify(normalized.actions.slice(0, 12).map(a => ({
    rule: a.rule, path: a.path.split(".").map(seg => /^(\d+|[A-Za-z][A-Za-z0-9_]{0,39})$/.test(seg) ? seg : "other").join(".") }))));
  return schema.safeParse(normalized.value) as z.ZodSafeParseResult<z.output<T>>;
}
