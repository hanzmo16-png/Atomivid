-- PREPARED for Hans t1023u A (budget kill-switch for /api/cron/supply).
-- Does NOT modify pi_paid_operations, pi_supply_job_reservations, policies,
-- snapshots, or any existing financial rows. New empty table only.
-- Required before SUPPLY_CRON_ENABLED=true. Do not apply until the matching
-- code SHA is reviewed (Codex, CI green) and a restorable backup of this
-- project is verified. Rollback: DROP TABLE IF EXISTS public.pi_supply_cron_budget_events;

create table if not exists public.pi_supply_cron_budget_events (
  id bigint generated always as identity primary key,
  month text not null check (month ~ '^[0-9]{4}-[0-9]{2}$'),
  occurred_at timestamptz not null,
  outcome text not null check (char_length(outcome) between 1 and 64),
  duration_ms integer not null check (duration_ms >= 0 and duration_ms <= 60000),
  estimated_usd numeric not null check (estimated_usd >= 0 and estimated_usd < 1),
  created_at timestamptz not null default now()
);

create index if not exists pi_supply_cron_budget_events_month_id_idx
  on public.pi_supply_cron_budget_events (month, id);

alter table public.pi_supply_cron_budget_events enable row level security;
revoke all on public.pi_supply_cron_budget_events from anon, authenticated;
grant all on public.pi_supply_cron_budget_events to service_role;

comment on table public.pi_supply_cron_budget_events is
  'Conservative invocation accounting for /api/cron/supply only. Not the PI financial ledger.';
