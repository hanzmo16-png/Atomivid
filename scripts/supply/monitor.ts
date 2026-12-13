/** Unified scheduled entrypoint: official billing GETs and existing private observations only.
 * No render worker, queue resume, paid provider, webhook or payment module is imported. */
import { createClient } from "@supabase/supabase-js";
import { monitorSupply } from "../../src/lib/supply/monitor";
import { runScaleAlerts } from "../../src/lib/supply/scale-alerts";
async function main() {
  const url = process.env.SUPABASE_URL, key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key || !url.startsWith("https://")) throw Error("monitor configuration unavailable");
  const service = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
  const result = await monitorSupply(service);
  // Alertas de escala (saldo manual vencido, saldo bajo, 80 % del mes/fusible). Solo lectura + pi_supply_alerts; si falla,
  // el monitor de saldo de arriba ya quedó hecho y el fallo se informa sin detalles.
  const scale = await runScaleAlerts(service).catch(() => null);
  console.log(JSON.stringify({ ok: true, providers: result.states.length, scaleAlerts: scale ? scale.alerts : "unavailable" }));
}
main().catch(() => { console.error("Resource Sentinel incomplete; observations remain private. No production dispatched or payment requested."); process.exitCode = 1; });
