/** Solo lectura (v7, código final e51d3b81): re-lee las respuestas guardadas de los guiones fallidos con el parser corregido (sin imprimir contenido). */
import { createHash } from "node:crypto";
import { createClient } from "@supabase/supabase-js";
import { supabaseResultStore } from "../../src/lib/paid-calls/result-store";
import { readDocumentaryJson } from "../../src/lib/video/long-form/json-response";
import { collectFragments, thinkingExhausted } from "../../src/lib/video/long-form/narrative-fragments";
import { repairJsonSyntax } from "../../src/lib/video/long-form/response-normalizer";
import { readEditorialJson } from "../../src/lib/video/long-form/editorial-json";
import { LenientReferencedReviewSchema } from "../../src/lib/video/long-form/narration-catalog";
import { PlanFragmentSchema, BeatFragmentSchema } from "../../src/lib/video/long-form/documentary-script";

const h = (s: unknown) => createHash("sha256").update(String(s)).digest("hex").slice(0, 8);
async function main() {
  if (["ANTHROPIC_API_KEY", "OPENAI_API_KEY"].some((k) => process.env[k])) throw new Error("Provider key present");
  const db = createClient(process.env.SUPABASE_URL!.trim(), process.env.SUPABASE_SERVICE_ROLE_KEY!.trim(), { auth: { persistSession: false, autoRefreshToken: false } });
  const results = supabaseResultStore(db);
  const ops = await db.from("pi_paid_operations").select("project_id,result_ref,created_at").eq("provider", "anthropic").like("project_id", "documentary:%").gte("created_at", "2026-12-08T23:00:00Z").order("created_at");
  if (ops.error) throw new Error(ops.error.code);
  let i = 0;
  for (const op of ops.data ?? []) {
    i++;
    if (!op.result_ref || !String(op.result_ref).includes("/")) continue;
    let r: { stop_reason?: string | null; content?: Array<{ type: string; text?: string }> } | null = null;
    try { r = await results.getJson(op.result_ref); } catch { console.log("FIX", JSON.stringify({ n: i, readError: true })); continue; }
    const msg = { stop_reason: r?.stop_reason ?? null, content: r?.content ?? [] };
    const out: Record<string, unknown> = { n: i, project: h(op.project_id), stop: msg.stop_reason, thinkingExhausted: thinkingExhausted(msg) };
    try { readDocumentaryJson(msg); out.wholeDoc = "readable"; } catch (e) { out.wholeDoc = e instanceof Error ? e.message.slice(0, 70) : "?"; }
    if (out.wholeDoc !== "readable" && msg.stop_reason === "end_turn") {
      try { readEditorialJson(msg, LenientReferencedReviewSchema); out.editorial = "ok"; }
      catch (e) { out.editorial = e instanceof Error ? e.message.slice(0, 60) : "?"; out.editorialIssues = (e as { issues?: string[] }).issues?.slice(0, 8); }
    }
    const set = collectFragments({ beats: new Map(), rejected: 0 }, msg, PlanFragmentSchema, BeatFragmentSchema);
    out.plan = Boolean(set.plan); out.beats = [...set.beats.keys()].sort((a, b) => a - b); out.rejected = set.rejected; out.issues = set.issues;
    const text = msg.content.filter((b) => b.type === "text").map((b) => b.text ?? "").join("").trim().replace(/^```(?:json)?\s*/, "").replace(/```\s*$/, "");
    const mask = (t: string) => [...t].map((c) => /[\p{L}\p{N}]/u.test(c) ? "a" : c === "\n" ? "⏎" : c).join("");
    if (out.wholeDoc !== "readable" && msg.stop_reason === "end_turn" && !set.beats.size) {
      const r = repairJsonSyntax(text);
      out.rules = r.rules; out.len = text.length; out.head = mask(text.slice(0, 60));
      try { JSON.parse(r.text); out.repairedParses = true; } catch (pe) {
        const pm = String((pe as Error).message).match(/position (\d+)/); out.err = String((pe as Error).message).slice(0, 60);
        if (pm) { const P = Number(pm[1]); out.at = P; out.ctxRepaired = mask(r.text.slice(Math.max(0, P - 50), P + 30));
          out.shape = mask(r.text.slice(Math.max(0, P - 1500), P + 60)).replace(/a+/g, "a").replace(/(a )+a/g, "a").replace(/ +/g, " "); }
      }
      try { JSON.parse(text); } catch (pe) { const pm = String((pe as Error).message).match(/position (\d+)/); if (pm) { const P = Number(pm[1]); out.ctxOrig = mask(text.slice(Math.max(0, P - 50), P + 30)); } }
    }
    for (const raw of text.split("\n")) { try { const v = JSON.parse(raw); const t = (v?.storyPlan?.sections ?? []).map((x: { tension?: unknown }) => x.tension); const bad = t.filter((x: unknown) => !["rise", "release", "reflection"].includes(String(x))); if (bad.length) out.badTension = [...new Set(bad.map((x: unknown) => /^[\p{L}_ -]{1,24}$/u.test(String(x)) ? String(x) : "?"))]; } catch { /* */ } }
    try { const v = JSON.parse(repairJsonSyntax(text).text); const t = (v?.storyPlan?.sections ?? []).map((x: { tension?: unknown }) => x.tension); const bad = t.filter((x: unknown) => !["rise", "release", "reflection"].includes(String(x))); if (bad.length) out.badTension2 = [...new Set(bad.map((x: unknown) => typeof x !== "string" ? `type:${x === null ? "null" : typeof x}` : /^[\p{L}_ -]{1,24}$/u.test(x) ? x : `len${x.length}:${x.replace(/\p{L}/gu, "a").slice(0, 20)}`))]; } catch { /* */ }
    console.log("FIX", JSON.stringify(out));
  }
}
main().catch((e) => { console.error("DIAG_FAILED", e instanceof Error ? e.message : e); process.exit(1); });
