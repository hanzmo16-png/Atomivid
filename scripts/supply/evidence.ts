/** Evidencia de producción de solo lectura (ver src/lib/supply/production-evidence.ts). Vocabulario cerrado, sin importes. */
import { createClient } from "@supabase/supabase-js";
import { readProductionEvidence } from "../../src/lib/supply/production-evidence";
async function main() {
  const url = process.env.SUPABASE_URL, key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key || !url.startsWith("https://")) throw Error("evidence configuration unavailable");
  const service = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
  console.log(`SENTINEL_PRODUCTION_EVIDENCE ${JSON.stringify(await readProductionEvidence(service as never))}`);
}
main().catch(() => { console.error("SENTINEL_PRODUCTION_EVIDENCE unavailable"); });
