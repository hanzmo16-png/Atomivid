/**
 * Evidencia de producción de SOLO LECTURA para Resource Sentinel (USD 0): ¿está instalado el contrato de Audio?,
 * ¿tienen las políticas global, ElevenLabs y HeyGen un presupuesto con fondos?, ¿existen las tablas pendientes?
 * ¿está instalado el contrato de Podcast 3.0 (reserva previa del estudio bajo los topes compartidos)?
 * Solo devuelve un vocabulario cerrado (PRESENT/ABSENT/UNKNOWN, true/false): nunca importes, ids ni datos de clientes,
 * porque se imprime en el log público de Actions. No escribe nada: pi_audio_supply_usage es SQL SECURITY INVOKER con
 * un solo SELECT, y las demás lecturas son SELECT con limit(0).
 */
type Rpc = (fn: string, args: Record<string, unknown>) => PromiseLike<{ data?: unknown; error: { code?: string; message?: string } | null }>;
type From = (table: string) => {
  select: (cols: string) => {
    limit?: (n: number) => PromiseLike<{ data: unknown[] | null; error: { code?: string } | null }>;
    in?: (col: string, values: string[]) => PromiseLike<{ data: unknown[] | null; error: { code?: string } | null }>;
  } & PromiseLike<{ data: unknown[] | null; error: { code?: string } | null }>;
};
export type Presence = "PRESENT" | "ABSENT" | "UNKNOWN";
export type ProductionEvidence = {
  audioContract: Presence;
  balanceRegistryTable: Presence;
  cronBudgetTable: Presence;
  globalPolicyFunded: boolean | "UNKNOWN";
  elevenlabsPolicyFunded: boolean | "UNKNOWN";
  heygenPolicyFunded: boolean | "UNKNOWN";
  /** Podcast 3.0 (20261024140000_podcast_v3_studio): libro propio con reserva previa y tope compartido. */
  studioContract: Presence;
  /** pi_supply_state suma las llamadas del estudio (las ve cualquier producto al admitir). */
  studioInSharedState: Presence;
};

const MISSING_FUNCTION = new Set(["PGRST202", "42883"]);
const MISSING_TABLE = new Set(["PGRST205", "42P01"]);

export async function readProductionEvidence(db: { rpc: Rpc; from: From }): Promise<ProductionEvidence> {
  const fn = await db.rpc("pi_audio_supply_usage", { p_root: "sentinel-evidence-probe:none" });
  const audioContract: Presence = !fn.error ? "PRESENT" : MISSING_FUNCTION.has(fn.error.code ?? "") ? "ABSENT" : "UNKNOWN";
  const table = async (name: string): Promise<Presence> => {
    // GET con limit(0), no HEAD: una respuesta HEAD no trae cuerpo y supabase-js convierte el 404 de una tabla
    // inexistente en éxito (status 204, error null); con GET llega el código PGRST205/42P01.
    const r = await db.from(name).select("*").limit!(0);
    return !r.error ? "PRESENT" : MISSING_TABLE.has(r.error.code ?? "") ? "ABSENT" : "UNKNOWN";
  };
  // Podcast 3.0: pi_studio_call_counts es SQL STABLE SECURITY INVOKER (solo SELECT); un proveedor inexistente cuenta 0.
  const studio = await db.rpc("pi_studio_call_counts", { p_provider: "sentinel-evidence-probe:none", p_day_start: "1970-01-01T00:00:00Z" });
  const studioContract: Presence = !studio.error ? "PRESENT" : MISSING_FUNCTION.has(studio.error.code ?? "") ? "ABSENT" : "UNKNOWN";
  // pi_supply_state es de solo lectura (plpgsql invoker sin escrituras); con el envoltorio del estudio trae studioTodayCalls.
  const st = await db.rpc("pi_supply_state", { p_provider: "elevenlabs" });
  const stateObj = !st.error && st.data && typeof st.data === "object" ? (st.data as Record<string, unknown>) : null;
  const studioInSharedState: Presence = !stateObj ? "UNKNOWN" : "studioTodayCalls" in stateObj ? "PRESENT" : "activeCalls" in stateObj ? "ABSENT" : "UNKNOWN";
  const pol = await db.from("pi_supply_policies").select("provider,enabled,daily_cap_usd,monthly_cap_usd,evidence").in!("provider", ["__global__", "elevenlabs", "heygen"]);
  const funded = (provider: string): boolean | "UNKNOWN" => {
    if (pol.error || !Array.isArray(pol.data)) return "UNKNOWN";
    const p = (pol.data as { provider: string; enabled: boolean; daily_cap_usd: number | null; monthly_cap_usd: number | null; evidence: string | null }[])
      .find(r => r.provider === provider);
    return !!p && p.enabled === true && Number(p.daily_cap_usd) > 0 && Number(p.monthly_cap_usd) > 0 && !!p.evidence && p.evidence.trim().length > 0;
  };
  return {
    audioContract,
    balanceRegistryTable: await table("pi_balance_registry"),
    cronBudgetTable: await table("pi_supply_cron_budget_events"),
    globalPolicyFunded: funded("__global__"),
    elevenlabsPolicyFunded: funded("elevenlabs"),
    heygenPolicyFunded: funded("heygen"),
    studioContract,
    studioInSharedState,
  };
}
