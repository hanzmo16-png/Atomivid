/**
 * Evidencia de producción de SOLO LECTURA para Resource Sentinel (USD 0): ¿está instalado el contrato de Audio?,
 * ¿tiene la política global y la de ElevenLabs un presupuesto con fondos?, ¿existen las tablas pendientes?
 * Solo devuelve un vocabulario cerrado (PRESENT/ABSENT/UNKNOWN, true/false): nunca importes, ids ni datos de clientes,
 * porque se imprime en el log público de Actions. No escribe nada: pi_audio_supply_usage es SQL SECURITY INVOKER con
 * un solo SELECT, y las demás lecturas son SELECT con head/limit.
 */
type Rpc = (fn: string, args: Record<string, unknown>) => PromiseLike<{ error: { code?: string; message?: string } | null }>;
type From = (table: string) => {
  select: (cols: string, opts?: { head?: boolean; count?: "exact" }) => {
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
};

const MISSING_FUNCTION = new Set(["PGRST202", "42883"]);
const MISSING_TABLE = new Set(["PGRST205", "42P01"]);

export async function readProductionEvidence(db: { rpc: Rpc; from: From }): Promise<ProductionEvidence> {
  const fn = await db.rpc("pi_audio_supply_usage", { p_root: "sentinel-evidence-probe:none" });
  const audioContract: Presence = !fn.error ? "PRESENT" : MISSING_FUNCTION.has(fn.error.code ?? "") ? "ABSENT" : "UNKNOWN";
  const table = async (name: string): Promise<Presence> => {
    const r = await db.from(name).select("*", { head: true, count: "exact" });
    return !r.error ? "PRESENT" : MISSING_TABLE.has(r.error.code ?? "") ? "ABSENT" : "UNKNOWN";
  };
  const pol = await db.from("pi_supply_policies").select("provider,enabled,daily_cap_usd,monthly_cap_usd,evidence").in!("provider", ["__global__", "elevenlabs"]);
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
  };
}
