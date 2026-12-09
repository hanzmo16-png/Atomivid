/** Vigilancia Long Form: SOLO LECTURA de Supabase. Sin proveedores, sin escrituras, USD 0. Ver src/lib/long-form-watch. */
import { writeFileSync } from "node:fs";
import { createClient } from "@supabase/supabase-js";
import { supabaseResultStore } from "../src/lib/paid-calls/result-store";
import { analyzeCanary, analyzeJobs, analyzeLedger, classifyStoredResponse, renderSummary, type JobRow, type LedgerRow, type StoredMessage } from "../src/lib/long-form-watch/analyze";

async function main() {
  if (["ANTHROPIC_API_KEY", "OPENAI_API_KEY", "ELEVENLABS_API_KEY", "RUNWAY_API_KEY"].some(k => process.env[k])) throw new Error("Provider key present: the watch never calls providers");
  const hours = Math.min(168, Math.max(1, Number(process.env.LONG_FORM_WATCH_WINDOW_HOURS) || 24));
  const db = createClient(process.env.SUPABASE_URL!.trim(), process.env.SUPABASE_SERVICE_ROLE_KEY!.trim(), { auth: { persistSession: false, autoRefreshToken: false } });
  const now = Date.now(), since = new Date(now - hours * 3600_000).toISOString();
  const jobs = await db.from("documentary_script_jobs").select("status,failure_kind,error_message,stage,updated_at,created_at")
    .or(`updated_at.gte.${since},created_at.gte.${since},status.eq.running`).limit(500);
  if (jobs.error) throw new Error(`jobs read failed: ${jobs.error.code}`);
  const ops = await db.from("pi_paid_operations").select("result_ref").eq("provider", "anthropic").eq("status", "COMMITTED")
    .like("project_id", "documentary:%").gte("created_at", since).order("created_at", { ascending: false }).limit(200);
  if (ops.error) throw new Error(`ledger read failed: ${ops.error.code}`);
  const ledgerRows = await db.from("pi_paid_operations").select("project_id,shot_id,status,created_at").eq("provider", "anthropic")
    .like("project_id", "documentary:%").gte("created_at", since).limit(2000);
  if (ledgerRows.error) throw new Error(`ledger rows read failed: ${ledgerRows.error.code}`);
  const store = supabaseResultStore(db);
  const classes = [];
  // Auditoría Codex A6: the parser's own diagnostics must never reach the public Actions log from here. Only the
  // classification (codes and labels) leaves this loop.
  const { warn, error, log } = console;
  console.warn = console.error = console.log = () => {};
  try {
    for (const op of ops.data ?? []) {
      if (!op.result_ref || !String(op.result_ref).includes("/")) continue;
      try { classes.push(classifyStoredResponse(await store.getJson(op.result_ref) as StoredMessage)); }
      catch { classes.push({ kind: "unknown" as const, labels: ["store:unreadable_object"] }); }
    }
  } finally { Object.assign(console, { warn, error, log }); }
  const jobFinding = analyzeJobs((jobs.data ?? []) as JobRow[], now, hours), canary = analyzeCanary(classes);
  const ledger = analyzeLedger((ledgerRows.data ?? []) as LedgerRow[], now);
  const report = { at: new Date(now).toISOString(), alert: jobFinding.alert || canary.alert || ledger.alert, jobs: jobFinding, canary, ledger };
  writeFileSync("long-form-watch.json", JSON.stringify(report, null, 2));
  writeFileSync("long-form-watch.md", renderSummary(jobFinding, canary, ledger));
  console.log(renderSummary(jobFinding, canary, ledger));
}
main().catch(e => { console.error("LONG_FORM_WATCH_FAILED", e instanceof Error ? e.message : String(e)); process.exit(2); });
