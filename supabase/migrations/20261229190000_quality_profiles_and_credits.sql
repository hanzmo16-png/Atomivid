-- ATOMIVID — Persistencia de perfiles de calidad (Motion Studio vs Cinema Ultra),
-- cotizaciones inmutables, billetera de créditos, ledger append-only y conciliación.
--
-- SEGURIDAD:
-- - 100% aditiva e idempotente (IF NOT EXISTS / DO $$ ... $$).
-- - Valores por defecto ('motion_studio') preservan sin cambios todas las filas existentes.
-- - NO altera precios de Stripe, NO elimina datos y mantiene RLS estricto por propietario.

-- 1. Reels (video_requests)
alter table public.video_requests
  add column if not exists production_quality_profile text not null default 'motion_studio'
    check (production_quality_profile in ('motion_studio', 'cinema_ultra'));

alter table public.video_requests
  add column if not exists quoted_credits integer
    check (quoted_credits is null or quoted_credits >= 1);

alter table public.video_requests
  add column if not exists quoted_safe_cost_usd numeric(12,4)
    check (quoted_safe_cost_usd is null or quoted_safe_cost_usd >= 0);

alter table public.video_requests
  add column if not exists settled_actual_cost_usd numeric(12,4)
    check (settled_actual_cost_usd is null or settled_actual_cost_usd >= 0);

alter table public.video_requests
  add column if not exists settlement_status text not null default 'pending'
    check (settlement_status in ('pending', 'reserved', 'settled', 'released', 'uncertain'));

-- 2. YouTube Long Form (si la tabla existe)
do $$
begin
  if exists (select 1 from information_schema.tables where table_schema = 'public' and table_name = 'long_form_jobs') then
    alter table public.long_form_jobs
      add column if not exists production_quality_profile text not null default 'motion_studio'
        check (production_quality_profile in ('motion_studio', 'cinema_ultra'));
    alter table public.long_form_jobs
      add column if not exists quoted_credits integer
        check (quoted_credits is null or quoted_credits >= 1);
    alter table public.long_form_jobs
      add column if not exists quoted_safe_cost_usd numeric(12,4)
        check (quoted_safe_cost_usd is null or quoted_safe_cost_usd >= 0);
    alter table public.long_form_jobs
      add column if not exists settled_actual_cost_usd numeric(12,4)
        check (settled_actual_cost_usd is null or settled_actual_cost_usd >= 0);
  end if;
end $$;

-- 3. Video Podcast (si la tabla existe; Audio Podcast queda intacto)
do $$
begin
  if exists (select 1 from information_schema.tables where table_schema = 'public' and table_name = 'podcast_episodes') then
    alter table public.podcast_episodes
      add column if not exists production_quality_profile text not null default 'motion_studio'
        check (production_quality_profile in ('motion_studio', 'cinema_ultra'));
    alter table public.podcast_episodes
      add column if not exists presenter_minutes numeric(6,2)
        check (presenter_minutes is null or presenter_minutes >= 0);
    alter table public.podcast_episodes
      add column if not exists quoted_credits integer
        check (quoted_credits is null or quoted_credits >= 1);
    alter table public.podcast_episodes
      add column if not exists quoted_safe_cost_usd numeric(12,4)
        check (quoted_safe_cost_usd is null or quoted_safe_cost_usd >= 0);
  end if;
end $$;

-- 4. Snapshots inmutables de cotización confirmada (cambios futuros de precios nunca afectan operaciones aceptadas)
create table if not exists public.production_quote_snapshots (
  id uuid primary key default gen_random_uuid(),
  product text not null check (product in ('reels', 'long_form', 'video_podcast')),
  request_id text not null,
  user_id uuid not null,
  profile_id text not null check (profile_id in ('motion_studio', 'cinema_ultra')),
  duration_seconds integer not null check (duration_seconds >= 15 and duration_seconds <= 3600),
  presenter_minutes numeric(6,2) not null default 0 check (presenter_minutes >= 0),
  quoted_credits integer not null check (quoted_credits >= 1),
  quoted_safe_cost_usd numeric(12,4) not null check (quoted_safe_cost_usd >= 0),
  suggested_retail_usd numeric(12,4) not null check (suggested_retail_usd >= 0),
  quote_hash text not null,
  breakdown_json jsonb not null,
  created_at timestamptz not null default now(),
  constraint production_quote_snapshots_unique_request unique (product, request_id)
);

alter table public.production_quote_snapshots enable row level security;
drop policy if exists "quote_snapshots_owner_read" on public.production_quote_snapshots;
create policy "quote_snapshots_owner_read"
  on public.production_quote_snapshots for select using (auth.uid() = user_id);

create or replace function public.block_quote_snapshot_mutation()
returns trigger language plpgsql as $$
begin
  raise exception 'production_quote_snapshots is immutable once recorded';
end;
$$;

drop trigger if exists trg_quote_snapshots_immutable on public.production_quote_snapshots;
create trigger trg_quote_snapshots_immutable
  before update or delete on public.production_quote_snapshots
  for each row execute function public.block_quote_snapshot_mutation();

-- 5. Billetera de créditos por cliente (bloquea sobregiro en PostgreSQL)
create table if not exists public.customer_credit_wallets (
  user_id uuid primary key,
  balance_credits integer not null default 0 check (balance_credits >= 0),
  reserved_credits integer not null default 0 check (reserved_credits >= 0),
  updated_at timestamptz not null default now(),
  constraint customer_credit_wallets_reserved_lte_balance check (reserved_credits <= balance_credits)
);

alter table public.customer_credit_wallets enable row level security;
drop policy if exists "credit_wallets_owner_read" on public.customer_credit_wallets;
create policy "credit_wallets_owner_read"
  on public.customer_credit_wallets for select using (auth.uid() = user_id);

-- 6. Ledger financiero append-only visible al cliente
create table if not exists public.credit_ledger_entries (
  id uuid primary key default gen_random_uuid(),
  idempotency_key text not null unique,
  user_id uuid not null,
  entry_type text not null check (entry_type in ('grant', 'purchase', 'reserve', 'consume', 'release', 'refund')),
  credits_delta integer not null,
  product text,
  request_id text,
  profile_id text,
  note text,
  created_at timestamptz not null default now()
);

alter table public.credit_ledger_entries enable row level security;
drop policy if exists "credit_ledger_owner_read" on public.credit_ledger_entries;
create policy "credit_ledger_owner_read"
  on public.credit_ledger_entries for select using (auth.uid() = user_id);

-- 7. Reservas durables por producción
create table if not exists public.production_credit_reservations (
  id uuid primary key default gen_random_uuid(),
  product text not null check (product in ('reels', 'long_form', 'video_podcast')),
  request_id text not null,
  user_id uuid not null,
  profile_id text not null check (profile_id in ('motion_studio', 'cinema_ultra')),
  duration_seconds integer not null check (duration_seconds >= 15 and duration_seconds <= 3600),
  presenter_minutes numeric(6,2) not null default 0 check (presenter_minutes >= 0),
  reserved_credits integer not null check (reserved_credits >= 1),
  reserved_cap_usd numeric(12,4) not null check (reserved_cap_usd > 0),
  quoted_safe_cost_usd numeric(12,4) not null check (quoted_safe_cost_usd >= 0),
  status text not null default 'reserved' check (status in ('reserved', 'settled', 'released', 'uncertain')),
  actual_cost_usd numeric(12,4) check (actual_cost_usd is null or actual_cost_usd >= 0),
  variance_usd numeric(12,4),
  created_at timestamptz not null default now(),
  reconciled_at timestamptz,
  constraint production_credit_reservations_cap_covers_quote check (reserved_cap_usd >= quoted_safe_cost_usd),
  constraint production_credit_reservations_unique_request unique (product, request_id)
);

alter table public.production_credit_reservations enable row level security;
drop policy if exists "credit_reservations_owner_read" on public.production_credit_reservations;
create policy "credit_reservations_owner_read"
  on public.production_credit_reservations for select using (auth.uid() = user_id);

-- 8. RPCs atómicas de billetera (con FOR UPDATE para concurrencia segura)
create or replace function public.grant_wallet_credits(
  p_user_id uuid,
  p_credits integer,
  p_idempotency_key text,
  p_entry_type text default 'purchase',
  p_note text default null
) returns public.customer_credit_wallets
language plpgsql
security definer
set search_path = public
as $$
declare
  v_wallet public.customer_credit_wallets;
  v_inserted integer;
begin
  if p_credits <= 0 then
    raise exception 'credits must be positive';
  end if;
  if p_entry_type not in ('grant', 'purchase', 'refund') then
    raise exception 'invalid grant entry type: %', p_entry_type;
  end if;

  insert into public.credit_ledger_entries (idempotency_key, user_id, entry_type, credits_delta, note)
  values (p_idempotency_key, p_user_id, p_entry_type, p_credits, p_note)
  on conflict (idempotency_key) do nothing;
  get diagnostics v_inserted = row_count;

  insert into public.customer_credit_wallets (user_id, balance_credits, reserved_credits)
  values (p_user_id, 0, 0)
  on conflict (user_id) do nothing;

  if v_inserted > 0 then
    update public.customer_credit_wallets
    set balance_credits = balance_credits + p_credits, updated_at = now()
    where user_id = p_user_id;
  end if;

  select * into v_wallet from public.customer_credit_wallets where user_id = p_user_id;
  return v_wallet;
end;
$$;

create or replace function public.reserve_wallet_credits(
  p_user_id uuid,
  p_product text,
  p_request_id text,
  p_profile_id text,
  p_credits integer
) returns public.customer_credit_wallets
language plpgsql
security definer
set search_path = public
as $$
declare
  v_wallet public.customer_credit_wallets;
  v_key text := 'reserve:' || p_product || ':' || p_request_id;
  v_inserted integer;
begin
  if p_credits <= 0 then
    raise exception 'credits must be positive';
  end if;

  -- Idempotente: si ya existe la reserva para esta solicitud, no volver a reservar.
  if exists (select 1 from public.credit_ledger_entries where idempotency_key = v_key) then
    select * into v_wallet from public.customer_credit_wallets where user_id = p_user_id;
    return v_wallet;
  end if;

  select * into v_wallet
  from public.customer_credit_wallets
  where user_id = p_user_id
  for update;

  if v_wallet.user_id is null then
    raise exception 'wallet not found for user %', p_user_id;
  end if;

  if (v_wallet.balance_credits - v_wallet.reserved_credits) < p_credits then
    raise exception 'insufficient available credits: available=%, required=%',
      (v_wallet.balance_credits - v_wallet.reserved_credits), p_credits;
  end if;

  insert into public.credit_ledger_entries (idempotency_key, user_id, entry_type, credits_delta, product, request_id, profile_id)
  values (v_key, p_user_id, 'reserve', 0, p_product, p_request_id, p_profile_id)
  on conflict (idempotency_key) do nothing;
  get diagnostics v_inserted = row_count;

  if v_inserted > 0 then
    update public.customer_credit_wallets
    set reserved_credits = reserved_credits + p_credits, updated_at = now()
    where user_id = p_user_id
    returning * into v_wallet;
  end if;

  return v_wallet;
end;
$$;

create or replace function public.consume_wallet_credits(
  p_user_id uuid,
  p_product text,
  p_request_id text,
  p_profile_id text,
  p_credits integer
) returns public.customer_credit_wallets
language plpgsql
security definer
set search_path = public
as $$
declare
  v_wallet public.customer_credit_wallets;
  v_key text := 'consume:' || p_product || ':' || p_request_id;
  v_inserted integer;
begin
  select * into v_wallet from public.customer_credit_wallets where user_id = p_user_id for update;
  if v_wallet.user_id is null then raise exception 'wallet not found'; end if;

  insert into public.credit_ledger_entries (idempotency_key, user_id, entry_type, credits_delta, product, request_id, profile_id)
  values (v_key, p_user_id, 'consume', -p_credits, p_product, p_request_id, p_profile_id)
  on conflict (idempotency_key) do nothing;
  get diagnostics v_inserted = row_count;

  if v_inserted > 0 then
    update public.customer_credit_wallets
    set
      reserved_credits = greatest(0, reserved_credits - p_credits),
      balance_credits = balance_credits - p_credits,
      updated_at = now()
    where user_id = p_user_id
    returning * into v_wallet;
  end if;

  return v_wallet;
end;
$$;

create or replace function public.release_wallet_credits(
  p_user_id uuid,
  p_product text,
  p_request_id text,
  p_profile_id text,
  p_credits integer
) returns public.customer_credit_wallets
language plpgsql
security definer
set search_path = public
as $$
declare
  v_wallet public.customer_credit_wallets;
  v_key text := 'release:' || p_product || ':' || p_request_id;
  v_inserted integer;
begin
  select * into v_wallet from public.customer_credit_wallets where user_id = p_user_id for update;
  if v_wallet.user_id is null then raise exception 'wallet not found'; end if;

  insert into public.credit_ledger_entries (idempotency_key, user_id, entry_type, credits_delta, product, request_id, profile_id)
  values (v_key, p_user_id, 'release', 0, p_product, p_request_id, p_profile_id)
  on conflict (idempotency_key) do nothing;
  get diagnostics v_inserted = row_count;

  if v_inserted > 0 then
    update public.customer_credit_wallets
    set reserved_credits = greatest(0, reserved_credits - p_credits), updated_at = now()
    where user_id = p_user_id
    returning * into v_wallet;
  end if;

  return v_wallet;
end;
$$;

-- 9. RPCs atómicas e idempotentes de reserva y conciliación de producción
create or replace function public.reserve_production_credits(
  p_product text,
  p_request_id text,
  p_user_id uuid,
  p_profile_id text,
  p_duration_seconds integer,
  p_presenter_minutes numeric,
  p_reserved_credits integer,
  p_reserved_cap_usd numeric,
  p_quoted_safe_cost_usd numeric
) returns public.production_credit_reservations
language plpgsql
security definer
set search_path = public
as $$
declare
  v_row public.production_credit_reservations;
begin
  if p_reserved_cap_usd < p_quoted_safe_cost_usd then
    raise exception 'reserved cap % is below quoted safe cost %', p_reserved_cap_usd, p_quoted_safe_cost_usd;
  end if;

  insert into public.production_credit_reservations (
    product, request_id, user_id, profile_id, duration_seconds, presenter_minutes,
    reserved_credits, reserved_cap_usd, quoted_safe_cost_usd, status
  ) values (
    p_product, p_request_id, p_user_id, p_profile_id, p_duration_seconds, coalesce(p_presenter_minutes, 0),
    p_reserved_credits, p_reserved_cap_usd, p_quoted_safe_cost_usd, 'reserved'
  )
  on conflict (product, request_id) do nothing;

  select * into v_row
  from public.production_credit_reservations
  where product = p_product and request_id = p_request_id;

  return v_row;
end;
$$;

create or replace function public.settle_production_credits(
  p_product text,
  p_request_id text,
  p_status text,
  p_actual_cost_usd numeric
) returns public.production_credit_reservations
language plpgsql
security definer
set search_path = public
as $$
declare
  v_row public.production_credit_reservations;
begin
  if p_status not in ('settled', 'released', 'uncertain') then
    raise exception 'invalid settlement status: %', p_status;
  end if;

  update public.production_credit_reservations
  set
    status = p_status,
    actual_cost_usd = case when p_status = 'released' then 0 else p_actual_cost_usd end,
    variance_usd = case
      when p_status = 'uncertain' then null
      when p_status = 'released' then -quoted_safe_cost_usd
      else coalesce(p_actual_cost_usd, 0) - quoted_safe_cost_usd
    end,
    reconciled_at = case when p_status = 'uncertain' then null else now() end
  where product = p_product and request_id = p_request_id
  returning * into v_row;

  if v_row.id is null then
    raise exception 'credit reservation not found for %:%', p_product, p_request_id;
  end if;

  return v_row;
end;
$$;

revoke all on function public.grant_wallet_credits(uuid, integer, text, text, text) from public;
revoke all on function public.reserve_wallet_credits(uuid, text, text, text, integer) from public;
revoke all on function public.consume_wallet_credits(uuid, text, text, text, integer) from public;
revoke all on function public.release_wallet_credits(uuid, text, text, text, integer) from public;
revoke all on function public.reserve_production_credits(text, text, uuid, text, integer, numeric, integer, numeric, numeric) from public;
revoke all on function public.settle_production_credits(text, text, text, numeric) from public;
