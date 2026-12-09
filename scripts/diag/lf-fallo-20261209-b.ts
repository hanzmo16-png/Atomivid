/** Solo lectura: estructura de las respuestas guardadas de Anthropic de los dos guiones fallidos (sin imprimir contenido). */
import { createHash } from "node:crypto";
import { createClient } from "@supabase/supabase-js";
import { supabaseResultStore } from "../../src/lib/paid-calls/result-store";
import { readDocumentaryJson } from "../../src/lib/video/long-form/json-response";
import { topLevelObjects, fragmentIssueLabels } from "../../src/lib/video/long-form/narrative-fragments";
import { PlanFragmentSchema, BeatFragmentSchema } from "../../src/lib/video/long-form/documentary-script";

const h = (s: unknown) => createHash("sha256").update(String(s)).digest("hex").slice(0, 8);
async function main() {
  if (["ANTHROPIC_API_KEY", "OPENAI_API_KEY"].some((k) => process.env[k])) throw new Error("Provider key present");
  const db = createClient(process.env.SUPABASE_URL!.trim(), process.env.SUPABASE_SERVICE_ROLE_KEY!.trim(), { auth: { persistSession: false, autoRefreshToken: false } });
  const results = supabaseResultStore(db);
  const ops = await db.from("pi_paid_operations").select("project_id,shot_id,attempt_kind,status,result_ref,model,method,created_at,supply_job_key,idempotency_key").eq("provider", "anthropic").like("project_id", "documentary:%").gte("created_at", "2026-12-08T23:00:00Z").order("created_at");
  if (ops.error) throw new Error(ops.error.code);
  let i = 0;
  for (const op of ops.data ?? []) {
    i++;
    const base = { n: i, project: h(op.project_id), shot: String(op.shot_id ?? "").replace(/[0-9a-f]{8,}/g, "#"), kind: op.attempt_kind, method: op.method, job: String(op.supply_job_key ?? "").replace(/[0-9a-f]{8,}/g, "#").slice(0, 80), idem: String(op.idempotency_key ?? "").replace(/[0-9a-f]{8,}/g, "#").slice(0, 80), created: op.created_at };
    if (!op.result_ref || !String(op.result_ref).includes("/")) { console.log("RESP", JSON.stringify({ ...base, ref: String(op.result_ref ?? "").slice(0, 20) })); continue; }
    let r: { stop_reason?: string; usage?: Record<string, number>; content?: Array<{ type: string; text?: string }> } | null = null;
    try { r = await results.getJson(op.result_ref); } catch (e) { console.log("RESP", JSON.stringify({ ...base, readError: e instanceof Error ? e.message.slice(0, 80) : "?" })); continue; }
    const text = (r?.content ?? []).filter((b) => b.type === "text").map((b) => b.text ?? "").join("");
    const blocks = (r?.content ?? []).map((b) => `${b.type}:${(b.text ?? (b as {thinking?: string}).thinking ?? "").length}`);
    const out: Record<string, unknown> = { blocks, maxTokensReq: (r as {diagnostics?: unknown})?.diagnostics ?? null, ...base, stop: r?.stop_reason, outTok: r?.usage?.output_tokens, inTok: r?.usage?.input_tokens, chars: text.length, keys: r ? Object.keys(r).slice(0, 12) : null };
    try { const doc = readDocumentaryJson({ stop_reason: r?.stop_reason ?? null, content: r?.content ?? [] }); out.wholeDoc = true; out.docKeys = doc && typeof doc === "object" ? Object.keys(doc as object).slice(0, 20) : typeof doc; }
    catch (e) {
      out.wholeDoc = false; out.wholeDocError = e instanceof Error ? e.message : "?";
      try { JSON.parse(text.trim().replace(/^```(?:json)?\s*/, "").replace(/```\s*$/, "")); } catch (pe) { const m = String((pe as Error).message).match(/position (\d+)|column (\d+)|line (\d+)/g); out.parseAt = m; out.parseKind = String((pe as Error).message).split(/[:,(]/)[0].slice(0, 60); }
      { const pm = String((pe as Error).message).match(/position (\d+)/); if (pm) { const P = Number(pm[1]); const t = text.trim(); out.around = [...t.slice(Math.max(0, P - 6), P + 4)].map((c) => /[\p{L}\p{N}]/u.test(c) ? 'a' : c).join(''); } }
      out.startsWith = text.trimStart().slice(0, 1); out.endsWith = text.trimEnd().slice(-1); out.fences = (text.match(/```/g) ?? []).length;
    }
    const objs = topLevelObjects(text);
    out.objects = objs.length;
    const frag: string[] = [];
    for (const o of objs) {
      let v: Record<string, unknown>; try { v = JSON.parse(o); } catch { frag.push("unparseable"); continue; }
      if (v.fragment === "plan") { const p = PlanFragmentSchema.safeParse(v); const secs = ((v.storyPlan as {sections?: Array<{tension?: unknown}>})?.sections ?? []).map((x) => x.tension); out.tensions = [...new Set(secs.map(String))]; frag.push(p.success ? "plan:ok" : `plan:BAD[${fragmentIssueLabels("plan", p.error).slice(0, 8).join("|")}]`); }
      else if (v.fragment === "beat") { const b = BeatFragmentSchema.safeParse(v); if (!b.success) out.badBeatType = String(v.type); frag.push(b.success ? `beat${v.index}:ok` : `beat${v.index}:BAD[${fragmentIssueLabels("beat", b.error).slice(0, 5).join("|")}]`); }
      else frag.push(`other:${Object.keys(v).slice(0, 6).join(",")}`);
    }
    out.fragments = frag.slice(0, 30);
    console.log("RESP", JSON.stringify(out));
  }
}
main().catch((e) => { console.error("DIAG_FAILED", e instanceof Error ? e.message : e); process.exit(1); });
