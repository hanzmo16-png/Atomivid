import { z } from 'zod';
import { readDocumentaryJson, DocumentaryResponseError, schemaIssuePaths } from './json-response';
import { sectionFunctionRepairTargets } from './editorial-function-repair';

/** A completed, whole review may contain ONE orphan ] at the root object.
 * Remove that punctuation only: no strings, values, fields or judgement change.
 * All other syntax failures retain their original rejection. The whole schema
 * must pass (or contain only function labels handled by the existing repair).
 */
/**
 * Unwraps the exact benign LLM duplication observed in Gemini 3.8 Flash editorial reviews:
 *   "ending": { "resolvesPromise": { "evidence": ..., "explanation": ... }, "resolvesPromise": true|false }
 * into:
 *   "ending": { "evidence": ..., "explanation": ..., "resolvesPromise": true|false }
 * Preserves evidence, explanation, and the EXACT boolean verdict verbatim. Never invents fields or flips false->true.
 * Leaves every other JSON structure untouched.
 */
export function unwrapDuplicateEndingResolvesPromise(text: string): string {
  const endingRe = /"ending"\s*:\s*\{/;
  const m = endingRe.exec(text);
  if (!m) return text;
  const openIdx = m.index + m[0].length - 1;
  // Find matching closing brace of "ending" object (string- and escape-aware).
  let depth = 0, inStr = false, esc = false, closeIdx = -1;
  for (let i = openIdx; i < text.length; i++) {
    const c = text[i];
    if (inStr) {
      if (esc) esc = false;
      else if (c === "\\") esc = true;
      else if (c === '"') inStr = false;
      continue;
    }
    if (c === '"') { inStr = true; continue; }
    if (c === "{") depth++;
    else if (c === "}") { depth--; if (depth === 0) { closeIdx = i; break; } }
  }
  if (closeIdx < 0) return text;
  const inner = text.slice(openIdx + 1, closeIdx);
  // Require the nested object "resolvesPromise": { ... } AND a sibling boolean "resolvesPromise": true|false.
  const objKeyRe = /"resolvesPromise"\s*:\s*\{/;
  const om = objKeyRe.exec(inner);
  if (!om) return text;
  const oOpen = om.index + om[0].length - 1;
  let oDepth = 0, oStr = false, oEsc = false, oClose = -1;
  for (let i = oOpen; i < inner.length; i++) {
    const c = inner[i];
    if (oStr) {
      if (oEsc) oEsc = false;
      else if (c === "\\") oEsc = true;
      else if (c === '"') oStr = false;
      continue;
    }
    if (c === '"') { oStr = true; continue; }
    if (c === "{") oDepth++;
    else if (c === "}") { oDepth--; if (oDepth === 0) { oClose = i; break; } }
  }
  if (oClose < 0) return text;
  const nestedInner = inner.slice(oOpen + 1, oClose).trim();
  if (!/"evidence"\s*:/.test(nestedInner) || !/"explanation"\s*:/.test(nestedInner)) return text;
  // Remaining sibling keys outside the nested object must carry the boolean resolvesPromise.
  const rest = (inner.slice(0, om.index) + inner.slice(oClose + 1)).replace(/^\s*,\s*/, "").replace(/\s*,\s*$/, "").trim();
  const boolMatch = /^"resolvesPromise"\s*:\s*(true|false)$/.exec(rest);
  if (!boolMatch) return text;
  const replacement = `${nestedInner},"resolvesPromise":${boolMatch[1]}`;
  return text.slice(0, openIdx + 1) + replacement + text.slice(closeIdx);
}

export function readEditorialJson(response: Parameters<typeof readDocumentaryJson>[0], schema: z.ZodType): unknown {
  const rawText = response.content.filter(b => b.type === 'text').map(b => b.text ?? '').join('').trim();
  const normalized = response.stop_reason === 'end_turn' ? unwrapDuplicateEndingResolvesPromise(rawText) : rawText;
  const effectiveResponse = normalized !== rawText
    ? { ...response, content: [{ type: 'text' as const, text: normalized }] }
    : response;
  try { return readDocumentaryJson(effectiveResponse); }
  catch (original) {
    if (!(original instanceof DocumentaryResponseError) || response.stop_reason !== 'end_turn') throw original;
    const text = unwrapDuplicateEndingResolvesPromise(rawText.replace(/^```(?:json)?\s*\n([\s\S]*?)\n```$/i,'$1'));
    if (!text.startsWith('{') || !text.endsWith('}')) throw original;
    const stack:string[]=[]; let quoted=false,escaped=false,orphan=-1;
    for(let i=0;i<text.length;i++) {
      const c=text[i];
      if(quoted){if(escaped)escaped=false;else if(c==='\\')escaped=true;else if(c==='"')quoted=false;continue;}
      if(c==='"'){quoted=true;continue;}
      if(c==='{'||c==='[')stack.push(c);
      else if(c==='}'||c===']') {
        const expected=c==='}'?'{':'[';
        if(stack.at(-1)===expected)stack.pop();
        else if(c===']'&&stack.length===1&&stack[0]==='{'&&orphan===-1)orphan=i;
        else throw original;
      }
      if(!stack.length&&i<text.length-1)throw original;
    }
    if(quoted||escaped||stack.length||orphan<0)throw original;
    let value:unknown;
    try{value=JSON.parse(text.slice(0,orphan)+text.slice(orphan+1));}catch{throw original;}
    // P0 2026-12-09 (c2e24d3c n17): the document WAS readable once the orphan was removed; what failed is the review
    // contract. Say that (with field paths, never values) instead of «no se pudo leer».
    const checked=schema.safeParse(value);
    if(!checked.success&&!sectionFunctionRepairTargets(value,schema))
      throw new DocumentaryResponseError('La revisión editorial no cumple el formato requerido.',schemaIssuePaths(checked.error));
    return value;
  }
}
