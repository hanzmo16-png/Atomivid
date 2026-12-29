-- ATOMIVID — Persistencia de perfiles de calidad (Motion Studio vs Cinema Ultra),
-- reservas de créditos diferenciadas y conciliación financiera idempotente.
--
-- SEGURIDAD:
-- - 100% aditiva e idempotente (IF NOT EXISTS / DO $$ ... $$).
-- - Valores por defecto ('motion_studio') preservan sin cambios todas las filas existentes.
-- - NO altera precios de Stripe, NO elimina datos y mantiene RLS estricto.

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

-- 2. YouTube Long Form (si la tabla existe en el entorno)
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

-- 3. Video Podcast (si la tabla existe en el entorno; Audio Podcast queda intacto)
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

-- 4. Ledger durable de reservas de créditos diferenciadas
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
  on public.production_credit_reservations
  for select
  using (auth.uid() = user_id);

-- 5. RPC atómica e idempotente de reserva de créditos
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

-- 6. RPC atómica de conciliación / liquidación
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

revoke all on function public.reserve_production_credits(text, text, uuid, text, integer, numeric, integer, numeric, numeric) from public;
revoke all on function public.settle_production_credits(text, text, text, numeric) from public;
