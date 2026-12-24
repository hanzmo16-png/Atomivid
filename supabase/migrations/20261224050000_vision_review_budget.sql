-- PREPARED LOCALLY (DO NOT APPLY TO PRODUCTION WITHOUT BACKUP + OWNER APPROVAL).
-- Atomic, persistent, concurrency-safe budget reservation ledger for Cinematic V6
-- multimodal vision asset reviews.
--
-- Does NOT modify pi_paid_operations, pi_supply_job_reservations, policies, or any
-- existing financial table. New empty table + RPCs only.
-- Rollback: supabase/proposals/20261224050000_vision_review_budget.rollback.sql

create table if not exists public.pi_vision_review_reservations (
  request_id uuid not null,
  cache_key text not null check (char_length(cache_key) = 64),
  provider text not null check (char_length(provider) between 1 and 64),
  model text not null check (char_length(model) between 1 and 128),
  status text not null check (status in ('RESERVED', 'COMMITTED', 'RELEASED', 'UNCERTAIN', 'ABANDONED_UNCERTAIN')),
  reserved_usd numeric not null check (reserved_usd >= 0 and reserved_usd <= 1),
  committed_usd numeric check (committed_usd is null or (committed_usd >= 0 and committed_usd <= 1)),
  error_kind text check (error_kind is null or char_length(error_kind) <= 64),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  lease_expires_at timestamptz,
  primary key (request_id, cache_key)
);

create index if not exists pi_vision_review_reservations_req_status_idx
  on public.pi_vision_review_reservations (request_id, status);

create index if not exists pi_vision_review_reservations_lease_idx
  on public.pi_vision_review_reservations (status, lease_expires_at)
  where status = 'RESERVED';

alter table public.pi_vision_review_reservations enable row level security;
revoke all on public.pi_vision_review_reservations from anon, authenticated;
grant all on public.pi_vision_review_reservations to service_role;

comment on table public.pi_vision_review_reservations is
  'Atomic per-documentary budget reservation ledger for Cinematic V6 multimodal vision review. Complements pi_paid_operations; never bypasses it.';

-- Atomic admission serialized per documentary via pg_advisory_xact_lock so two
-- concurrent workers reviewing DIFFERENT images can never exceed max_images or max_total_usd.
create or replace function public.pi_vision_budget_try_reserve(
  p_request_id uuid,
  p_cache_key text,
  p_provider text,
  p_model text,
  p_reserve_usd numeric,
  p_max_images integer,
  p_max_cost_per_image_usd numeric,
  p_max_total_usd numeric,
  p_lease_seconds integer default 900
) returns jsonb
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_existing public.pi_vision_review_reservations%rowtype;
  v_used_count integer;
  v_used_usd numeric;
  v_now timestamptz := now();
  v_lease timestamptz;
begin
  if p_request_id is null
     or p_cache_key is null or char_length(p_cache_key) <> 64
     or p_provider is null or char_length(p_provider) < 1 or char_length(p_provider) > 64
     or p_model is null or char_length(p_model) < 1 or char_length(p_model) > 128
     or p_reserve_usd is null or p_reserve_usd < 0 or p_reserve_usd > 1
     or p_max_images is null or p_max_images < 1 or p_max_images > 500
     or p_max_cost_per_image_usd is null or p_max_cost_per_image_usd <= 0 or p_max_cost_per_image_usd > 1
     or p_max_total_usd is null or p_max_total_usd <= 0 or p_max_total_usd > 10
     or p_lease_seconds is null or p_lease_seconds < 30 or p_lease_seconds > 3600 then
    return jsonb_build_object('admit', false, 'reason', 'INVALID_INPUT');
  end if;

  if p_reserve_usd > p_max_cost_per_image_usd then
    return jsonb_build_object('admit', false, 'reason', 'PER_IMAGE_CAP_EXCEEDED');
  end if;

  -- Serialize all reservations for this documentary across concurrent workers.
  perform pg_advisory_xact_lock(hashtext('pi_vision_budget'), hashtext(p_request_id::text));

  select * into v_existing
    from public.pi_vision_review_reservations
   where request_id = p_request_id and cache_key = p_cache_key;

  if found then
    if v_existing.status = 'COMMITTED' then
      return jsonb_build_object('admit', false, 'reason', 'ALREADY_COMMITTED', 'status', v_existing.status);
    elsif v_existing.status in ('UNCERTAIN', 'ABANDONED_UNCERTAIN') then
      return jsonb_build_object('admit', false, 'reason', 'BILLING_UNCERTAIN', 'status', v_existing.status);
    elsif v_existing.status = 'RESERVED' then
      return jsonb_build_object('admit', false, 'reason', 'IN_FLIGHT', 'status', v_existing.status);
    end if;
    -- RELEASED (provably unbilled failure such as 401/403/429/not_configured): allow one clean re-reservation.
  end if;

  select count(*), coalesce(sum(coalesce(committed_usd, reserved_usd)), 0)
    into v_used_count, v_used_usd
    from public.pi_vision_review_reservations
   where request_id = p_request_id
     and status in ('RESERVED', 'COMMITTED', 'UNCERTAIN', 'ABANDONED_UNCERTAIN');

  if v_used_count >= p_max_images then
    return jsonb_build_object('admit', false, 'reason', 'MAX_IMAGES_EXCEEDED', 'usedCount', v_used_count, 'usedUsd', v_used_usd);
  end if;

  if v_used_usd + p_reserve_usd > p_max_total_usd then
    return jsonb_build_object('admit', false, 'reason', 'MAX_TOTAL_USD_EXCEEDED', 'usedCount', v_used_count, 'usedUsd', v_used_usd);
  end if;

  v_lease := v_now + make_interval(secs => p_lease_seconds);

  if found and v_existing.status = 'RELEASED' then
    update public.pi_vision_review_reservations
       set provider = p_provider,
           model = p_model,
           status = 'RESERVED',
           reserved_usd = p_reserve_usd,
           committed_usd = null,
           error_kind = null,
           updated_at = v_now,
           lease_expires_at = v_lease
     where request_id = p_request_id and cache_key = p_cache_key;
  else
    insert into public.pi_vision_review_reservations(
      request_id, cache_key, provider, model, status, reserved_usd, updated_at, lease_expires_at
    ) values (
      p_request_id, p_cache_key, p_provider, p_model, 'RESERVED', p_reserve_usd, v_now, v_lease
    );
  end if;

  return jsonb_build_object(
    'admit', true,
    'usedCount', v_used_count + 1,
    'usedUsd', v_used_usd + p_reserve_usd,
    'leaseExpiresAt', v_lease
  );
end;
$$;

create or replace function public.pi_vision_budget_settle(
  p_request_id uuid,
  p_cache_key text,
  p_actual_usd numeric
) returns jsonb
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_rows integer;
begin
  if p_actual_usd is null or p_actual_usd < 0 or p_actual_usd > 1 then
    return jsonb_build_object('ok', false, 'reason', 'INVALID_ACTUAL_USD');
  end if;
  update public.pi_vision_review_reservations
     set status = 'COMMITTED',
         committed_usd = p_actual_usd,
         error_kind = null,
         lease_expires_at = null,
         updated_at = now()
   where request_id = p_request_id
     and cache_key = p_cache_key
     and status in ('RESERVED', 'UNCERTAIN', 'ABANDONED_UNCERTAIN');
  get diagnostics v_rows = row_count;
  return jsonb_build_object('ok', v_rows = 1, 'updated', v_rows);
end;
$$;

-- Release ONLY provably unbilled reservations (401/403/429/not_configured).
create or replace function public.pi_vision_budget_release(
  p_request_id uuid,
  p_cache_key text,
  p_error_kind text
) returns jsonb
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_rows integer;
begin
  update public.pi_vision_review_reservations
     set status = 'RELEASED',
         committed_usd = 0,
         error_kind = left(coalesce(p_error_kind, 'unbilled'), 64),
         lease_expires_at = null,
         updated_at = now()
   where request_id = p_request_id
     and cache_key = p_cache_key
     and status = 'RESERVED';
  get diagnostics v_rows = row_count;
  return jsonb_build_object('ok', v_rows = 1, 'updated', v_rows);
end;
$$;

-- Hold billing-uncertain calls (5xx/timeout) so they remain counted against the cap and are never double-billed.
create or replace function public.pi_vision_budget_mark_uncertain(
  p_request_id uuid,
  p_cache_key text,
  p_error_kind text
) returns jsonb
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_rows integer;
begin
  update public.pi_vision_review_reservations
     set status = 'UNCERTAIN',
         error_kind = left(coalesce(p_error_kind, 'uncertain'), 64),
         lease_expires_at = null,
         updated_at = now()
   where request_id = p_request_id
     and cache_key = p_cache_key
     and status = 'RESERVED';
  get diagnostics v_rows = row_count;
  return jsonb_build_object('ok', v_rows = 1, 'updated', v_rows);
end;
$$;

-- Convert expired RESERVED leases (crashed worker) into ABANDONED_UNCERTAIN: still counted in cap until reconciled.
create or replace function public.pi_vision_budget_reclaim_abandoned(
  p_request_id uuid
) returns jsonb
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_rows integer;
begin
  update public.pi_vision_review_reservations
     set status = 'ABANDONED_UNCERTAIN',
         error_kind = 'lease_expired',
         lease_expires_at = null,
         updated_at = now()
   where request_id = p_request_id
     and status = 'RESERVED'
     and lease_expires_at is not null
     and lease_expires_at < now();
  get diagnostics v_rows = row_count;
  return jsonb_build_object('reclaimed', v_rows);
end;
$$;

create or replace function public.pi_vision_budget_snapshot(
  p_request_id uuid
) returns jsonb
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_total_usd numeric;
  v_committed_usd numeric;
  v_reserved_usd numeric;
  v_uncertain_usd numeric;
  v_committed_count integer;
  v_reserved_count integer;
  v_uncertain_count integer;
  v_released_count integer;
begin
  select
    coalesce(sum(case when status in ('RESERVED', 'COMMITTED', 'UNCERTAIN', 'ABANDONED_UNCERTAIN') then coalesce(committed_usd, reserved_usd) else 0 end), 0),
    coalesce(sum(case when status = 'COMMITTED' then coalesce(committed_usd, 0) else 0 end), 0),
    coalesce(sum(case when status = 'RESERVED' then reserved_usd else 0 end), 0),
    coalesce(sum(case when status in ('UNCERTAIN', 'ABANDONED_UNCERTAIN') then reserved_usd else 0 end), 0),
    count(*) filter (where status = 'COMMITTED'),
    count(*) filter (where status = 'RESERVED'),
    count(*) filter (where status in ('UNCERTAIN', 'ABANDONED_UNCERTAIN')),
    count(*) filter (where status = 'RELEASED')
  into v_total_usd, v_committed_usd, v_reserved_usd, v_uncertain_usd,
       v_committed_count, v_reserved_count, v_uncertain_count, v_released_count
  from public.pi_vision_review_reservations
  where request_id = p_request_id;

  return jsonb_build_object(
    'requestId', p_request_id,
    'totalExposureUsd', v_total_usd,
    'committedUsd', v_committed_usd,
    'reservedUsd', v_reserved_usd,
    'uncertainUsd', v_uncertain_usd,
    'committedCount', v_committed_count,
    'reservedCount', v_reserved_count,
    'uncertainCount', v_uncertain_count,
    'releasedCount', v_released_count
  );
end;
$$;

revoke all on function public.pi_vision_budget_try_reserve(uuid,text,text,text,numeric,integer,numeric,numeric,integer) from public, anon, authenticated;
revoke all on function public.pi_vision_budget_settle(uuid,text,numeric) from public, anon, authenticated;
revoke all on function public.pi_vision_budget_release(uuid,text,text) from public, anon, authenticated;
revoke all on function public.pi_vision_budget_mark_uncertain(uuid,text,text) from public, anon, authenticated;
revoke all on function public.pi_vision_budget_reclaim_abandoned(uuid) from public, anon, authenticated;
revoke all on function public.pi_vision_budget_snapshot(uuid) from public, anon, authenticated;

grant execute on function public.pi_vision_budget_try_reserve(uuid,text,text,text,numeric,integer,numeric,numeric,integer) to service_role;
grant execute on function public.pi_vision_budget_settle(uuid,text,numeric) to service_role;
grant execute on function public.pi_vision_budget_release(uuid,text,text) to service_role;
grant execute on function public.pi_vision_budget_mark_uncertain(uuid,text,text) to service_role;
grant execute on function public.pi_vision_budget_reclaim_abandoned(uuid) to service_role;
grant execute on function public.pi_vision_budget_snapshot(uuid) to service_role;

-- Cross-process atomic multimodal review cache (eliminates lost updates across
-- separate worker containers and closes the crash window between settling cost
-- and persisting the verdict JSON).
create table if not exists public.pi_vision_review_cache (
  request_id uuid not null,
  cache_key text not null check (char_length(cache_key) = 64),
  outcome text not null check (outcome in ('RECOMMEND_APPROVE_HUMAN_REQUIRED', 'REJECT_AND_REPLACE', 'NEEDS_HUMAN_REVIEW', 'UNVERIFIED')),
  record jsonb not null,
  updated_at timestamptz not null default now(),
  primary key (request_id, cache_key)
);

alter table public.pi_vision_review_cache enable row level security;
revoke all on public.pi_vision_review_cache from anon, authenticated;
grant all on public.pi_vision_review_cache to service_role;

comment on table public.pi_vision_review_cache is
  'Cross-process atomic cache of Cinematic V6 multimodal vision verdicts. Paired with pi_vision_review_reservations in single-transaction settle_and_cache.';

-- Single-transaction settle + verdict persistence: either BOTH the committed cost
-- and the cached verdict land atomically, or neither does (no orphan charges).
create or replace function public.pi_vision_budget_settle_and_cache(
  p_request_id uuid,
  p_cache_key text,
  p_actual_usd numeric,
  p_outcome text,
  p_record jsonb
) returns jsonb
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_rows integer;
begin
  if p_request_id is null
     or p_cache_key is null or char_length(p_cache_key) <> 64
     or p_actual_usd is null or p_actual_usd < 0 or p_actual_usd > 1
     or p_outcome not in ('RECOMMEND_APPROVE_HUMAN_REQUIRED', 'REJECT_AND_REPLACE', 'NEEDS_HUMAN_REVIEW', 'UNVERIFIED')
     or p_record is null or jsonb_typeof(p_record) <> 'object' then
    return jsonb_build_object('ok', false, 'reason', 'INVALID_INPUT');
  end if;

  update public.pi_vision_review_reservations
     set status = 'COMMITTED',
         committed_usd = p_actual_usd,
         error_kind = null,
         lease_expires_at = null,
         updated_at = now()
   where request_id = p_request_id
     and cache_key = p_cache_key
     and status in ('RESERVED', 'UNCERTAIN', 'ABANDONED_UNCERTAIN');
  get diagnostics v_rows = row_count;
  if v_rows <> 1 then
    return jsonb_build_object('ok', false, 'reason', 'RESERVATION_NOT_SETTLEABLE', 'updated', v_rows);
  end if;

  insert into public.pi_vision_review_cache(request_id, cache_key, outcome, record, updated_at)
  values (p_request_id, p_cache_key, p_outcome, p_record, now())
  on conflict (request_id, cache_key)
  do update set
    outcome = excluded.outcome,
    record = excluded.record,
    updated_at = now();

  return jsonb_build_object('ok', true, 'updated', v_rows);
end;
$$;

create or replace function public.pi_vision_cache_get_all(
  p_request_id uuid
) returns jsonb
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_map jsonb;
begin
  select coalesce(jsonb_object_agg(cache_key, record), '{}'::jsonb)
    into v_map
    from public.pi_vision_review_cache
   where request_id = p_request_id;
  return v_map;
end;
$$;

create or replace function public.pi_vision_cache_upsert(
  p_request_id uuid,
  p_cache_key text,
  p_outcome text,
  p_record jsonb
) returns jsonb
language plpgsql
security invoker
set search_path = ''
as $$
begin
  if p_request_id is null
     or p_cache_key is null or char_length(p_cache_key) <> 64
     or p_outcome not in ('RECOMMEND_APPROVE_HUMAN_REQUIRED', 'REJECT_AND_REPLACE', 'NEEDS_HUMAN_REVIEW', 'UNVERIFIED')
     or p_record is null or jsonb_typeof(p_record) <> 'object' then
    return jsonb_build_object('ok', false, 'reason', 'INVALID_INPUT');
  end if;

  insert into public.pi_vision_review_cache(request_id, cache_key, outcome, record, updated_at)
  values (p_request_id, p_cache_key, p_outcome, p_record, now())
  on conflict (request_id, cache_key)
  do update set
    outcome = excluded.outcome,
    record = excluded.record,
    updated_at = now();

  return jsonb_build_object('ok', true);
end;
$$;

revoke all on function public.pi_vision_budget_settle_and_cache(uuid,text,numeric,text,jsonb) from public, anon, authenticated;
revoke all on function public.pi_vision_cache_get_all(uuid) from public, anon, authenticated;
revoke all on function public.pi_vision_cache_upsert(uuid,text,text,jsonb) from public, anon, authenticated;

grant execute on function public.pi_vision_budget_settle_and_cache(uuid,text,numeric,text,jsonb) to service_role;
grant execute on function public.pi_vision_cache_get_all(uuid) to service_role;
grant execute on function public.pi_vision_cache_upsert(uuid,text,text,jsonb) to service_role;
