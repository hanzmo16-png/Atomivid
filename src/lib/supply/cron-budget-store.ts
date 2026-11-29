import type { SupabaseClient } from "@supabase/supabase-js";
import type { CronBudgetEntry, CronBudgetStore } from "./cron-budget";

const TABLE = "pi_supply_cron_budget_events";

/** Service-role only. Fail closed: a read/write error becomes a null/false result. */
export function supabaseCronBudgetStore(service: SupabaseClient): CronBudgetStore {
  return {
    async listMonth(month) {
      const rows: CronBudgetEntry[] = [];
      for (let start = 0; start < 20_000; start += 500) {
        const result = await service.from(TABLE)
          .select("occurred_at,outcome,duration_ms,estimated_usd")
          .eq("month", month)
          .order("id")
          .range(start, start + 499);
        if (result.error || !result.data) return null;
        for (const row of result.data) {
          if (typeof row.occurred_at !== "string" || typeof row.outcome !== "string"
            || !Number.isFinite(row.duration_ms) || !Number.isFinite(row.estimated_usd)) return null;
          rows.push({ at: row.occurred_at, outcome: row.outcome, durationMs: Number(row.duration_ms), estimatedUsd: Number(row.estimated_usd) });
        }
        if (result.data.length < 500) return rows;
      }
      return null;
    },
    async append(month, entry) {
      const result = await service.from(TABLE).insert({
        month,
        occurred_at: entry.at,
        outcome: entry.outcome,
        duration_ms: entry.durationMs,
        estimated_usd: entry.estimatedUsd,
      });
      return !result.error;
    },
  };
}
