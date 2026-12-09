/**
 * Solo lectura, USD 0: re-ejecuta el pipeline real del guion de los trabajos fallidos con un `send` que SOLO devuelve
 * respuestas ya pagadas (pi_paid_operations COMMITTED del mismo proyecto y la misma huella exacta). Si el pipeline
 * necesitara una llamada nueva, se detiene y la describe (etapa, límite de salida), sin llamar a ningún proveedor.
 * No escribe nada. No imprime contenido: solo etapas, conteos y etiquetas.
 */
import { createClient } from "@supabase/supabase-js";
import { stableHash } from "../../src/lib/production-intelligence/canonical";
import { supabaseResultStore } from "../../src/lib/paid-calls/result-store";
import { generateDocumentaryScript } from "../../src/lib/video/long-form/documentary-script";
import { researchDocumentary } from "../../src/lib/video/long-form/research";
import { documentaryLedgerScopeFor } from "../../src/lib/video/long-form/script-jobs";
import { ScriptJobFieldsSchema, type ScriptJobInput } from "../../src/lib/video/long-form/script-job-types";
import { cinematicV6Enabled } from "../../src/lib/video/long-form/cinematic-v6-access";
import { parseOpenQuestions, parseSources } from "../../src/app/dashboard/long-form/new/parse";
import { scriptCostCeiling } from "../../src/lib/video/long-form/script-cost-ceiling";

class WouldPay extends Error { constructor(readonly what: Record<string, unknown>) { super("WOULD_PAY"); } }

async function main() {
  if (["ANTHROPIC_API_KEY", "OPENAI_API_KEY"].some(k => process.env[k])) throw new Error("Provider key present");
  const db = createClient(process.env.SUPABASE_URL!.trim(), process.env.SUPABASE_SERVICE_ROLE_KEY!.trim(), { auth: { persistSession: false, autoRefreshToken: false } });
  const store = supabaseResultStore(db);
  const { data: jobs, error } = await db.from("documentary_script_jobs").select("id,user_id,status,stage,failure_kind,retry_count,editorial_rounds,resubmit_allowance,input,updated_at,request_id,editorial_checkpoint")
    .eq("status", "failed").gte("updated_at", "2026-12-08T00:00:00Z").order("updated_at");
  if (error) throw new Error(error.code);
  console.log("FAILED_JOBS", (jobs ?? []).length);
  for (const job of jobs ?? []) {
    const short = String(job.id).slice(0, 8);
    const scope = documentaryLedgerScopeFor(job)!;
    const input = job.input as ScriptJobInput, fields = ScriptJobFieldsSchema.parse(input.fields);
    const { data: owner } = await db.auth.admin.getUserById(job.user_id);
    const cp = job.editorial_checkpoint as { pass?: number; script?: { beats?: Array<{ narration?: string }> }; review?: unknown } | null;
    console.log("DRAFT", JSON.stringify({ job: short, saved: Boolean(cp), pass: cp?.pass ?? null, beats: cp?.script?.beats?.length ?? 0,
      words: (cp?.script?.beats ?? []).reduce((s, b) => s + String(b.narration ?? "").split(/\s+/).filter(Boolean).length, 0), reviewed: Boolean(cp?.review) }));
    console.log("JOB", JSON.stringify({ job: short, stage: job.stage, kind: job.failure_kind, retries: job.retry_count, rounds: job.editorial_rounds, resubmits: job.resubmit_allowance, minutes: fields.durationMinutes, cinematicV6: cinematicV6Enabled(owner?.user) }));
    const { data: ops } = await db.from("pi_paid_operations").select("shot_id,status,result_ref").eq("project_id", scope).eq("provider", "anthropic");
    const open = (ops ?? []).filter(o => !["COMMITTED", "REFUNDED"].includes(o.status)).length;
    const byShot = new Map((ops ?? []).filter(o => o.status === "COMMITTED").map(o => [o.shot_id, o.result_ref]));
    console.log("LEDGER", JSON.stringify({ job: short, committed: byShot.size, open }));
    // Simulate: (a) the current counters (automatic resume) and (b) the owner's «Reintentar» (+1, as retryPatch does).
    const variants = [{ name: "actual", retry: job.retry_count ?? 0, rounds: job.editorial_rounds ?? 0 },
      { name: "reintentar", retry: job.failure_kind === "editorial" ? job.retry_count ?? 0 : (job.retry_count ?? 0) + 1, rounds: job.failure_kind === "editorial" ? (job.editorial_rounds ?? 0) + 1 : job.editorial_rounds ?? 0 }];
    for (const v of variants) {
      let replayed = 0, stage = "inicio";
      const used = new Set<string>();
      const send = async (params: Record<string, unknown> & { max_tokens: number }) => {
        const shot = `script:documentary:${stableHash(params, 16)}`;
        const ref = byShot.get(shot);
        const content = String(((params as { messages?: Array<{ content?: unknown }> }).messages ?? [])[0]?.content ?? "");
        const wanted = (content.match(/Devuelve SOLO estos fragmentos, con el mismo formato: ([^\n.]*)/) ?? [])[1]?.replace(/[^a-z0-9, ]/gi, "").slice(0, 120) ?? null;
        if (!ref) throw new WouldPay({ stage, wanted, feedback: /rechazada por estas razones estructurales/.test(content), attemptText: /REINTENTO \d+/.test(content), maxTokens: params.max_tokens, thinking: (params as { thinking?: unknown }).thinking ? "disabled" : "default", replayedBefore: replayed });
        used.add(shot); replayed++;
        return await store.getJson(ref) as never;
      };
      try {
        const researchPack = await researchDocumentary({ topic: fields.topic, references: parseSources(fields.sources), openQuestions: parseOpenQuestions(fields.openQuestions) },
          ((p: unknown) => send(p as never)) as never);
        const beats = await generateDocumentaryScript({ researchPack, creativeHistory: input.creativeHistory, referenceContract: input.referenceContract, writerContract: input.writerContract,
          extraEditorialRounds: v.rounds, mode: "curiosity_documentary", language: fields.language, targetDurationSeconds: Number(fields.durationMinutes) * 60,
          cinematicV6: cinematicV6Enabled(owner?.user), allowVisualSceneRepair: v.retry > 0, writerAttempt: v.retry,
          onStage: async s => { stage = s.replace(/\d+/g, "N"); console.log("STAGE", JSON.stringify({ job: short, v: v.name, stage, replayed })); }, onDraft: async () => {}, onEditorialApproved: () => {}, send: send as never,
          replayPaid: (async (params: Record<string, unknown>) => { const ref = byShot.get(`script:documentary:${stableHash(params, 16)}`); console.log("REPLAY_PAID_LOOKUP", JSON.stringify({ job: short, hit: Boolean(ref) })); if (!ref) return null; replayed++; used.add(`script:documentary:${stableHash(params, 16)}`); return await store.getJson(ref); }) as never });
        const words = beats.reduce((s, b) => s + b.narration.split(/\s+/).filter(Boolean).length, 0);
        console.log("REPLAY", JSON.stringify({ job: short, variant: v.name, outcome: "COMPLETED_FREE", replayed, beats: beats.length, words, visualsPerBeatMin: Math.min(...beats.map(b => (b.visuals ?? []).length)) }));
      } catch (e) {
        if (e instanceof WouldPay) {
          console.log("REPLAY", JSON.stringify({ job: short, variant: v.name, outcome: "NEEDS_PAID_CALL", replayed, unusedPaid: byShot.size - used.size, ...e.what }));
        } else console.log("REPLAY", JSON.stringify({ job: short, variant: v.name, outcome: "ERROR", replayed, stage, error: e instanceof Error ? `${e.name}: ${e.message.slice(0, 140)}` : "?", issues: (e as { issues?: string[] }).issues?.slice(0, 8) }));
      }
    }
  }
  // Read-only: Anthropic supply state (policy caps, last capacity snapshot). Only states and shapes, never amounts.
  const pol = await db.from("pi_supply_policies").select("*").eq("provider", "anthropic").maybeSingle();
  console.log("POLICY", JSON.stringify(pol.error ? { error: pol.error.code } : { keys: Object.keys(pol.data ?? {}).slice(0, 30), enabled: (pol.data as { enabled?: unknown } | null)?.enabled ?? null, state: (pol.data as { state?: unknown } | null)?.state ?? null }));
  const snap = await db.from("pi_capacity_snapshots").select("*").eq("provider", "anthropic").limit(1).maybeSingle();
  console.log("CAPACITY", JSON.stringify(snap.error ? { error: snap.error.code } : { keys: Object.keys(snap.data ?? {}).slice(0, 30), observedAt: (snap.data as { observed_at?: string } | null)?.observed_at ?? null, state: (snap.data as { state?: unknown } | null)?.state ?? null }));
  const c = scriptCostCeiling(30);
  console.log("CEILING_CALLS", c.callCount);
}
main().catch(e => { console.error("REPLAY_FAILED", e instanceof Error ? e.message : e); process.exit(1); });
