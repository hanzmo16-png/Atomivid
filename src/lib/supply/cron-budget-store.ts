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
    async tryDebit({ month, budgetUsd, entry }) {
      const result = await service.rpc("pi_supply_cron_try_debit", {
        p_month: month,
        p_occurred_at: entry.at,
        p_outcome: entry.outcome,
        p_duration_ms: entry.durationMs,
        p_estimated_usd: entry.estimatedUsd,
        p_budget_usd: budgetUsd,
      });
      if (result.error || !result.data || typeof result.data !== "object") {
        return { admit: false as const, reason: "BUDGET_UNVERIFIED" as const, spentUsd: null };
      }
      const data = result.data as { admit?: unknown; reason?: unknown; id?: unknown; spentUsd?: unknown };
      if (data.admit === true) {
        const spentUsd = Number(data.spentUsd);
        if (!Number.isFinite(spentUsd)) return { admit: false as const, reason: "BUDGET_UNVERIFIED" as const, spentUsd: null };
        return { admit: true as const, id: data.id == null ? null : (data.id as string | number), spentUsd };
      }
      if (data.reason === "BUDGET_STOPPED" || data.reason === "BUDGET_UNVERIFIED") {
        const spentUsd = data.spentUsd == null ? null : Number(data.spentUsd);
        return { admit: false as const, reason: data.reason, spentUsd: spentUsd != null && Number.isFinite(spentUsd) ? spentUsd : null };
      }
      return { admit: false as const, reason: "BUDGET_UNVERIFIED" as const, spentUsd: null };
    },
    async finalizeDebit(id, outcome, durationMs) {
      if (id == null) return false;
      const result = await service.from(TABLE).update({ outcome, duration_ms: durationMs }).eq("id", id);
      return !result.error;
    },
  };
}
