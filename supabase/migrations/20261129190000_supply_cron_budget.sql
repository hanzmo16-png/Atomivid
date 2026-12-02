-- PREPARED for Hans t1023u A (budget kill-switch for /api/cron/supply).
-- Does NOT modify pi_paid_operations, pi_supply_job_reservations, policies,
-- snapshots, or any existing financial rows. New empty table only.
-- Required before SUPPLY_CRON_ENABLED=true. Do not apply until the matching
-- code SHA is reviewed (Codex, CI green) and a restorable backup of this
-- project is verified. Rollback: supabase/proposals/20261129190000_supply_cron_budget.rollback.sql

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

-- Atomic admission + worst-case debit. Serializes a month with an advisory
-- transaction lock so two concurrent ticks cannot both admit against one slot.
-- Rollback of the function: DROP FUNCTION IF EXISTS public.pi_supply_cron_try_debit(text,timestamptz,text,integer,numeric,numeric);

create or replace function public.pi_supply_cron_try_debit(
  p_month text,
  p_occurred_at timestamptz,
  p_outcome text,
  p_duration_ms integer,
  p_estimated_usd numeric,
  p_budget_usd numeric
) returns jsonb
language plpgsql
security invoker
set search_path = ''
as $$
declare
  spent numeric;
  remaining numeric;
  new_id bigint;
begin
  if p_month is null or p_month !~ '^[0-9]{4}-[0-9]{2}$'
     or p_occurred_at is null
     or p_outcome is null or char_length(p_outcome) < 1 or char_length(p_outcome) > 64
     or p_duration_ms is null or p_duration_ms < 0 or p_duration_ms > 60000
     or p_estimated_usd is null or p_estimated_usd < 0 or p_estimated_usd >= 1
     or p_budget_usd is null or p_budget_usd <= 0 or p_budget_usd > 1 then
    return jsonb_build_object('admit', false, 'reason', 'BUDGET_UNVERIFIED', 'spentUsd', null);
  end if;

  perform pg_advisory_xact_lock(hashtext('pi_supply_cron_budget'), hashtext(p_month));

  select coalesce(sum(estimated_usd), 0) into spent
    from public.pi_supply_cron_budget_events
   where month = p_month;

  remaining := p_budget_usd - spent;
  if remaining is null or remaining < p_estimated_usd then
    return jsonb_build_object('admit', false, 'reason', 'BUDGET_STOPPED', 'spentUsd', spent);
  end if;

  insert into public.pi_supply_cron_budget_events(month, occurred_at, outcome, duration_ms, estimated_usd)
  values (p_month, p_occurred_at, p_outcome, p_duration_ms, p_estimated_usd)
  returning id into new_id;

  return jsonb_build_object(
    'admit', true,
    'id', new_id,
    'spentUsd', spent + p_estimated_usd
  );
end;
$$;

revoke all on function public.pi_supply_cron_try_debit(text,timestamptz,text,integer,numeric,numeric) from public, anon, authenticated;
grant execute on function public.pi_supply_cron_try_debit(text,timestamptz,text,integer,numeric,numeric) to service_role;
