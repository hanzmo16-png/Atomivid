/**
 * Diagnóstico de SOLO LECTURA (P0 Long Form, 9 dic 2026). No escribe nada ni llama a proveedores.
 * Imprime solo estados, etapas, códigos y textos de error del sistema; ids recortados y dueños hasheados (repo público).
 */
import { createHash } from "node:crypto";
import { createClient } from "@supabase/supabase-js";

const h = (s: unknown) => createHash("sha256").update(String(s)).digest("hex").slice(0, 8);
const SINCE = process.env.SINCE ?? "2026-12-07T00:00:00Z";

async function main() {
  if (["ANTHROPIC_API_KEY", "OPENAI_API_KEY", "ELEVENLABS_API_KEY"].some((k) => process.env[k])) throw new Error("Provider key present");
  const db = createClient(process.env.SUPABASE_URL!.trim(), process.env.SUPABASE_SERVICE_ROLE_KEY!.trim(), { auth: { persistSession: false, autoRefreshToken: false } });

  const jobs = await db.from("documentary_script_jobs").select("*").gte("updated_at", SINCE).order("created_at", { ascending: true });
  if (jobs.error) throw new Error(`jobs: ${jobs.error.code}`);
  for (const j of jobs.data ?? []) {
    const r = j as Record<string, unknown> & { input?: { fields?: Record<string, unknown> } };
    const f = r.input?.fields ?? {};
    console.log("JOB", JSON.stringify({
      id: String(r.id).slice(0, 8), owner: h(r.user_id), request: String(r.request_id).slice(0, 8), status: r.status, stage: r.stage,
      error_code: r.error_code ?? null, failure_kind: r.failure_kind ?? null, retry_count: r.retry_count ?? null,
      editorial_rounds: r.editorial_rounds ?? null, resubmit_allowance: r.resubmit_allowance ?? null,
      duration: f.duration_minutes ?? f.durationMinutes ?? null, created: r.created_at, updated: r.updated_at,
      checkpoint: r.editorial_checkpoint ? Object.keys(r.editorial_checkpoint as object) : null,
      error_message: typeof r.error_message === "string" ? r.error_message.slice(0, 900) : null,
      keys: Object.keys(r).sort(),
    }));
  }

  const reqs = await db.from("video_requests").select("id,user_id,status,long_form_stage,error_message,duration_seconds,created_at,updated_at,attempt_count,render_started_at").eq("mode", "long_form").gte("updated_at", SINCE).order("created_at");
  if (reqs.error) console.log("REQS_ERROR", reqs.error.code, reqs.error.message);
  for (const r of reqs.data ?? []) console.log("REQ", JSON.stringify({ ...r, id: String(r.id).slice(0, 8), user_id: h(r.user_id), error_message: r.error_message?.slice(0, 900) ?? null }));

  for (const t of ["pi_paid_operations", "pi_supply_reservations", "supply_reservations"]) {
    const q = await db.from(t).select("*").gte("created_at", SINCE).order("created_at").limit(200);
    if (q.error) { console.log("TABLE", t, "ERR", q.error.code); continue; }
    const rows = (q.data ?? []) as Record<string, unknown>[];
    const by: Record<string, number> = {};
    for (const x of rows) { const k = `${x.provider ?? "?"}|${x.status ?? x.state ?? "?"}|${String(x.project_id ?? x.scope ?? "").split(":")[0]}`; by[k] = (by[k] ?? 0) + 1; }
    console.log("TABLE", t, rows.length, JSON.stringify(by), rows[0] ? JSON.stringify(Object.keys(rows[0]).sort()) : "");
    for (const x of rows.filter((x) => /documentary|long/i.test(String(x.project_id ?? x.scope ?? "")))) {
      console.log("OP", t, JSON.stringify({ provider: x.provider, status: x.status ?? x.state, step: x.step ?? x.operation ?? null, project: h(x.project_id ?? x.scope), created: x.created_at, error: typeof x.error_message === "string" ? x.error_message.slice(0, 300) : (x.error ?? null) }));
    }
  }
}
main().catch((e) => { console.error("DIAG_FAILED", e instanceof Error ? e.message : e); process.exit(1); });
