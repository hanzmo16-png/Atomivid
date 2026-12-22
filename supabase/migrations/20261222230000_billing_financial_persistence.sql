-- Atomivid — Cierre definitivo de persistencia financiera (LOCAL ONLY — NO aplicada en Supabase productivo).
-- Aditiva sobre 0003_billing.sql: no modifica precios, cuotas, RLS ni filas existentes en public.subscriptions.
--
-- Garantías a nivel PostgreSQL:
--   1. Exclusión mutua distribuida por user_id (advisory xact lock + índice único parcial en estados abiertos).
--   2. Registro persistente de intentos de checkout con idempotency_key estable durante toda la vida lógica
--      de la operación y tokens de cercado (lock_token + fence_version) contra propietarios obsoletos.
--   3. Expiración de lease nunca borra ni permite reintento ciego: transiciona 'acquiring' -> 'uncertain'
--      exigiendo reconciliación contra Stripe antes de abrir un nuevo intento.
--   4. Deduplicación persistente de webhooks Stripe (stripe_webhook_events) con recuperación de eventos
--      abandonados en 'processing' tras expiración de lease.
--   5. Consistencia transaccional ACID: aplicación a public.subscriptions, cierre de intento de checkout y
--      confirmación de stripe_webhook_events ocurren en UNA SOLA transacción.
--   6. Seguridad estricta: RLS activado, search_path='', referencias calificadas, REVOKE a PUBLIC/anon/authenticated,
--      GRANT EXECUTE exclusivamente a service_role.
--
-- Reversión exacta: supabase/proposals/20261222230000_billing_financial_persistence.rollback.sql

begin;
set local lock_timeout = '3s';

-- ============================================================================
-- 1. Tabla de intentos persistentes de checkout (lock + cercado + idempotencia)
-- ============================================================================
create table if not exists public.billing_checkout_attempts (
  id uuid primary key default pg_catalog.gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  plan_id text not null check (plan_id in ('starter', 'pro', 'business')),
  price_id text not null check (pg_catalog.char_length(price_id) between 3 and 128),
  idempotency_key text not null unique check (pg_catalog.char_length(idempotency_key) between 16 and 255),
  stripe_customer_id text check (stripe_customer_id is null or pg_catalog.char_length(stripe_customer_id) between 3 and 128),
  stripe_session_id text unique check (stripe_session_id is null or pg_catalog.char_length(stripe_session_id) between 3 and 255),
  checkout_url text check (checkout_url is null or pg_catalog.char_length(checkout_url) <= 2048),
  status text not null check (status in (
    'acquiring',
    'session_created',
    'uncertain',
    'completed',
    'expired',
    'failed'
  )),
  lock_token uuid not null,
  fence_version bigint not null default 1 check (fence_version >= 1),
  lease_expires_at timestamptz,
  last_error_code text check (last_error_code is null or pg_catalog.char_length(last_error_code) <= 128),
  created_at timestamptz not null default pg_catalog.clock_timestamp(),
  updated_at timestamptz not null default pg_catalog.clock_timestamp()
);

-- Invariante duro de almacenamiento: a lo sumo UN intento abierto/incierto por cuenta en todo el clúster.
create unique index if not exists billing_checkout_attempts_one_open_per_user_idx
  on public.billing_checkout_attempts (user_id)
  where status in ('acquiring', 'session_created', 'uncertain');

create index if not exists billing_checkout_attempts_user_created_idx
  on public.billing_checkout_attempts (user_id, created_at desc);

alter table public.billing_checkout_attempts enable row level security;
revoke all on table public.billing_checkout_attempts from public, anon, authenticated;
grant select, insert, update on table public.billing_checkout_attempts to service_role;

comment on table public.billing_checkout_attempts is
  'Server-only distributed checkout coordination, stable operation idempotency, and fencing tokens.';

-- ============================================================================
-- 2. Tabla de deduplicación persistente y recuperación de webhooks Stripe
-- ============================================================================
create table if not exists public.stripe_webhook_events (
  event_id text primary key check (pg_catalog.char_length(event_id) between 3 and 255),
  event_type text not null check (pg_catalog.char_length(event_type) between 3 and 128),
  status text not null check (status in ('processing', 'processed', 'ignored')),
  claim_token uuid not null,
  attempt_count integer not null default 1 check (attempt_count >= 1),
  lease_expires_at timestamptz,
  claimed_at timestamptz not null default pg_catalog.clock_timestamp(),
  processed_at timestamptz,
  last_error_code text check (last_error_code is null or pg_catalog.char_length(last_error_code) <= 128),
  updated_at timestamptz not null default pg_catalog.clock_timestamp()
);

create index if not exists stripe_webhook_events_processing_lease_idx
  on public.stripe_webhook_events (lease_expires_at)
  where status = 'processing';

alter table public.stripe_webhook_events enable row level security;
revoke all on table public.stripe_webhook_events from public, anon, authenticated;
grant select, insert, update, delete on table public.stripe_webhook_events to service_role;

comment on table public.stripe_webhook_events is
  'Server-only persistent Stripe webhook event deduplication and abandoned processing recovery.';

-- ============================================================================
-- 3. RPCs de coordinación distribuida de checkout (SECURITY DEFINER + search_path='')
-- ============================================================================

create or replace function public.billing_checkout_begin(
  p_user_id uuid,
  p_plan_id text,
  p_price_id text,
  p_lease_seconds integer default 30
) returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_sub public.subscriptions%rowtype;
  v_open public.billing_checkout_attempts%rowtype;
  v_new_id uuid;
  v_new_token uuid;
  v_new_key text;
  v_lease_until timestamptz;
begin
  if p_user_id is null
     or p_plan_id is null or p_plan_id not in ('starter', 'pro', 'business')
     or p_price_id is null or pg_catalog.char_length(pg_catalog.btrim(p_price_id)) < 3
     or pg_catalog.char_length(p_price_id) > 128
     or p_lease_seconds is null or p_lease_seconds < 5 or p_lease_seconds > 300 then
    raise exception 'BILLING_CHECKOUT_INVALID_ARGS';
  end if;

  -- Serialización estricta por UUID canónico del usuario en todo el clúster PostgreSQL.
  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtext('billing_checkout_user'),
    pg_catalog.hashtext(p_user_id::text)
  );

  -- Comprobación fail-closed de suscripción existente en la misma transacción serializada.
  select * into v_sub
    from public.subscriptions
   where user_id = p_user_id;

  if found and v_sub.status not in ('none', 'canceled', 'incomplete_expired') then
    return pg_catalog.jsonb_build_object(
      'action', 'blocked_existing_subscription',
      'subscription_status', v_sub.status,
      'stripe_customer_id', v_sub.stripe_customer_id
    );
  end if;

  v_lease_until := v_now + pg_catalog.make_interval(secs => p_lease_seconds);

  select * into v_open
    from public.billing_checkout_attempts
   where user_id = p_user_id
     and status in ('acquiring', 'session_created', 'uncertain')
   for update;

  if found then
    -- Caso A: operación en vuelo con lease vigente -> rechazar concurrencia sin tocar Stripe.
    if v_open.status = 'acquiring' and v_open.lease_expires_at is not null and v_open.lease_expires_at > v_now then
      return pg_catalog.jsonb_build_object(
        'action', 'busy',
        'attempt_id', v_open.id,
        'plan_id', v_open.plan_id,
        'price_id', v_open.price_id,
        'status', v_open.status
      );
    end if;

    -- Caso B: lease vencido en 'acquiring' o intento ya 'uncertain' con lease vencido ->
    -- NUNCA borrar ni abrir un segundo intento a ciegas; elevar fence_version y exigir reconciliación.
    if v_open.status = 'acquiring' or v_open.status = 'uncertain' then
      if v_open.status = 'uncertain' and v_open.lease_expires_at is not null and v_open.lease_expires_at > v_now then
        return pg_catalog.jsonb_build_object(
          'action', 'busy',
          'attempt_id', v_open.id,
          'plan_id', v_open.plan_id,
          'price_id', v_open.price_id,
          'status', v_open.status
        );
      end if;

      v_new_token := pg_catalog.gen_random_uuid();
      update public.billing_checkout_attempts
         set status = 'uncertain',
             lock_token = v_new_token,
             fence_version = v_open.fence_version + 1,
             lease_expires_at = v_lease_until,
             updated_at = v_now
       where id = v_open.id
         and user_id = p_user_id
      returning * into v_open;

      return pg_catalog.jsonb_build_object(
        'action', 'reconcile_uncertain',
        'attempt_id', v_open.id,
        'plan_id', v_open.plan_id,
        'price_id', v_open.price_id,
        'idempotency_key', v_open.idempotency_key,
        'stripe_customer_id', coalesce(v_open.stripe_customer_id, v_sub.stripe_customer_id),
        'stripe_session_id', v_open.stripe_session_id,
        'checkout_url', v_open.checkout_url,
        'lock_token', v_open.lock_token,
        'fence_version', v_open.fence_version
      );
    end if;

    -- Caso C: ya existe una sesión Stripe creada ('session_created').
    if v_open.status = 'session_created' then
      if v_open.lease_expires_at is not null and v_open.lease_expires_at > v_now then
        return pg_catalog.jsonb_build_object(
          'action', 'busy',
          'attempt_id', v_open.id,
          'plan_id', v_open.plan_id,
          'price_id', v_open.price_id,
          'status', v_open.status
        );
      end if;

      v_new_token := pg_catalog.gen_random_uuid();
      update public.billing_checkout_attempts
         set lock_token = v_new_token,
             fence_version = v_open.fence_version + 1,
             lease_expires_at = v_lease_until,
             updated_at = v_now
       where id = v_open.id
         and user_id = p_user_id
      returning * into v_open;

      if v_open.price_id = p_price_id and v_open.checkout_url is not null then
        return pg_catalog.jsonb_build_object(
          'action', 'reuse_session',
          'attempt_id', v_open.id,
          'plan_id', v_open.plan_id,
          'price_id', v_open.price_id,
          'idempotency_key', v_open.idempotency_key,
          'stripe_customer_id', coalesce(v_open.stripe_customer_id, v_sub.stripe_customer_id),
          'stripe_session_id', v_open.stripe_session_id,
          'checkout_url', v_open.checkout_url,
          'lock_token', v_open.lock_token,
          'fence_version', v_open.fence_version
        );
      end if;

      return pg_catalog.jsonb_build_object(
        'action', 'switch_plan_expire_first',
        'attempt_id', v_open.id,
        'plan_id', v_open.plan_id,
        'price_id', v_open.price_id,
        'idempotency_key', v_open.idempotency_key,
        'stripe_customer_id', coalesce(v_open.stripe_customer_id, v_sub.stripe_customer_id),
        'stripe_session_id', v_open.stripe_session_id,
        'checkout_url', v_open.checkout_url,
        'lock_token', v_open.lock_token,
        'fence_version', v_open.fence_version
      );
    end if;
  end if;

  -- Sin intentos abiertos: crear nuevo intento persistente con idempotency_key estable de por vida.
  v_new_id := pg_catalog.gen_random_uuid();
  v_new_token := pg_catalog.gen_random_uuid();
  v_new_key := 'billing:checkout:' || v_new_id::text;

  insert into public.billing_checkout_attempts (
    id, user_id, plan_id, price_id, idempotency_key, stripe_customer_id,
    status, lock_token, fence_version, lease_expires_at, created_at, updated_at
  ) values (
    v_new_id, p_user_id, p_plan_id, p_price_id, v_new_key, v_sub.stripe_customer_id,
    'acquiring', v_new_token, 1, v_lease_until, v_now, v_now
  );

  return pg_catalog.jsonb_build_object(
    'action', 'acquired',
    'attempt_id', v_new_id,
    'plan_id', p_plan_id,
    'price_id', p_price_id,
    'idempotency_key', v_new_key,
    'stripe_customer_id', v_sub.stripe_customer_id,
    'stripe_session_id', null,
    'checkout_url', null,
    'lock_token', v_new_token,
    'fence_version', 1
  );
end;
$$;

-- Extiende el lease de un propietario vigente (protege operaciones largas y rechaza propietarios obsoletos).
create or replace function public.billing_checkout_extend_lease(
  p_attempt_id uuid,
  p_user_id uuid,
  p_lock_token uuid,
  p_fence_version bigint,
  p_lease_seconds integer default 30,
  p_stripe_customer_id text default null
) returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_updated integer;
begin
  if p_attempt_id is null or p_user_id is null or p_lock_token is null
     or p_fence_version is null or p_fence_version < 1
     or p_lease_seconds is null or p_lease_seconds < 5 or p_lease_seconds > 300 then
    raise exception 'BILLING_CHECKOUT_INVALID_ARGS';
  end if;

  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtext('billing_checkout_user'),
    pg_catalog.hashtext(p_user_id::text)
  );

  update public.billing_checkout_attempts
     set lease_expires_at = v_now + pg_catalog.make_interval(secs => p_lease_seconds),
         stripe_customer_id = coalesce(p_stripe_customer_id, stripe_customer_id),
         updated_at = v_now
   where id = p_attempt_id
     and user_id = p_user_id
     and lock_token = p_lock_token
     and fence_version = p_fence_version
     and status in ('acquiring', 'uncertain', 'session_created')
     and (lease_expires_at is null or lease_expires_at > v_now);

  get diagnostics v_updated = row_count;
  if v_updated = 0 then
    return pg_catalog.jsonb_build_object('ok', false, 'reason', 'stale_lock_owner');
  end if;

  return pg_catalog.jsonb_build_object('ok', true);
end;
$$;

-- Registra la Checkout Session aceptada por Stripe (solo si el propietario sigue vigente) y libera el lease.
create or replace function public.billing_checkout_record_session(
  p_attempt_id uuid,
  p_user_id uuid,
  p_lock_token uuid,
  p_fence_version bigint,
  p_stripe_customer_id text,
  p_stripe_session_id text,
  p_checkout_url text
) returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_updated integer;
  v_attempt_status text;
  v_session_referenced boolean;
begin
  if p_attempt_id is null or p_user_id is null or p_lock_token is null
     or p_fence_version is null or p_fence_version < 1
     or p_stripe_session_id is null or pg_catalog.char_length(pg_catalog.btrim(p_stripe_session_id)) < 3
     or p_checkout_url is null or pg_catalog.char_length(pg_catalog.btrim(p_checkout_url)) < 8 then
    raise exception 'BILLING_CHECKOUT_INVALID_ARGS';
  end if;

  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtext('billing_checkout_user'),
    pg_catalog.hashtext(p_user_id::text)
  );

  update public.billing_checkout_attempts
     set status = 'session_created',
         stripe_customer_id = coalesce(p_stripe_customer_id, stripe_customer_id),
         stripe_session_id = p_stripe_session_id,
         checkout_url = p_checkout_url,
         lease_expires_at = null,
         last_error_code = null,
         updated_at = v_now
   where id = p_attempt_id
     and user_id = p_user_id
     and lock_token = p_lock_token
     and fence_version = p_fence_version
     and status in ('acquiring', 'uncertain', 'session_created');

  get diagnostics v_updated = row_count;
  if v_updated = 0 then
    select status into v_attempt_status
      from public.billing_checkout_attempts
     where id = p_attempt_id
       and user_id = p_user_id;

    select exists (
      select 1
        from public.billing_checkout_attempts
       where user_id = p_user_id
         and stripe_session_id = p_stripe_session_id
    ) into v_session_referenced;

    -- Solo es seguro expirar una sesión huérfana si el intento fue abandonado ('expired'/'failed')
    -- y ningún intento del usuario referencia esa misma sesión (evita expirar una sesión recuperada por otro propietario).
    return pg_catalog.jsonb_build_object(
      'ok', false,
      'reason', 'stale_lock_owner',
      'safe_to_expire', (v_attempt_status in ('expired', 'failed') and not coalesce(v_session_referenced, false))
    );
  end if;

  return pg_catalog.jsonb_build_object('ok', true);
end;
$$;

-- Transiciona el intento a 'uncertain', 'completed', 'expired' o 'failed' bajo verificación estricta de cercado.
create or replace function public.billing_checkout_transition(
  p_attempt_id uuid,
  p_user_id uuid,
  p_lock_token uuid,
  p_fence_version bigint,
  p_next_status text,
  p_error_code text default null,
  p_stripe_customer_id text default null
) returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_updated integer;
begin
  if p_attempt_id is null or p_user_id is null or p_lock_token is null
     or p_fence_version is null or p_fence_version < 1
     or p_next_status is null or p_next_status not in ('uncertain', 'completed', 'expired', 'failed', 'session_created') then
    raise exception 'BILLING_CHECKOUT_INVALID_ARGS';
  end if;

  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtext('billing_checkout_user'),
    pg_catalog.hashtext(p_user_id::text)
  );

  update public.billing_checkout_attempts
     set status = p_next_status,
         stripe_customer_id = coalesce(p_stripe_customer_id, stripe_customer_id),
         last_error_code = case when p_error_code is not null then pg_catalog.left(p_error_code, 128) else last_error_code end,
         lease_expires_at = null,
         updated_at = v_now
   where id = p_attempt_id
     and user_id = p_user_id
     and lock_token = p_lock_token
     and fence_version = p_fence_version
     and status in ('acquiring', 'uncertain', 'session_created');

  get diagnostics v_updated = row_count;
  if v_updated = 0 then
    return pg_catalog.jsonb_build_object('ok', false, 'reason', 'stale_lock_owner');
  end if;

  return pg_catalog.jsonb_build_object('ok', true);
end;
$$;

-- ============================================================================
-- 4. RPCs transaccionales de webhooks Stripe (deduplicación + recuperación + ACID)
-- ============================================================================

-- Reclama atómicamente un evento de Stripe o recupera uno abandonado cuyo lease venció en 'processing'.
create or replace function public.billing_webhook_claim_event(
  p_event_id text,
  p_event_type text,
  p_lease_seconds integer default 60
) returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_row public.stripe_webhook_events%rowtype;
  v_token uuid := pg_catalog.gen_random_uuid();
  v_lease_until timestamptz;
begin
  if p_event_id is null or pg_catalog.char_length(pg_catalog.btrim(p_event_id)) < 3 or pg_catalog.char_length(p_event_id) > 255
     or p_event_type is null or pg_catalog.char_length(pg_catalog.btrim(p_event_type)) < 3 or pg_catalog.char_length(p_event_type) > 128
     or p_lease_seconds is null or p_lease_seconds < 5 or p_lease_seconds > 600 then
    raise exception 'BILLING_WEBHOOK_INVALID_ARGS';
  end if;

  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtext('stripe_webhook_event'),
    pg_catalog.hashtext(p_event_id)
  );

  v_lease_until := v_now + pg_catalog.make_interval(secs => p_lease_seconds);

  select * into v_row
    from public.stripe_webhook_events
   where event_id = p_event_id
   for update;

  if not found then
    insert into public.stripe_webhook_events (
      event_id, event_type, status, claim_token, attempt_count,
      lease_expires_at, claimed_at, updated_at
    ) values (
      p_event_id, p_event_type, 'processing', v_token, 1,
      v_lease_until, v_now, v_now
    );
    return pg_catalog.jsonb_build_object(
      'outcome', 'claimed',
      'claim_token', v_token,
      'attempt_count', 1
    );
  end if;

  if v_row.status in ('processed', 'ignored') then
    return pg_catalog.jsonb_build_object(
      'outcome', 'duplicate',
      'status', v_row.status,
      'attempt_count', v_row.attempt_count
    );
  end if;

  if v_row.lease_expires_at is not null and v_row.lease_expires_at > v_now then
    return pg_catalog.jsonb_build_object(
      'outcome', 'in_progress',
      'attempt_count', v_row.attempt_count
    );
  end if;

  -- Evento abandonado en 'processing' con lease vencido: recuperar con nuevo claim_token.
  update public.stripe_webhook_events
     set claim_token = v_token,
         attempt_count = v_row.attempt_count + 1,
         lease_expires_at = v_lease_until,
         updated_at = v_now
   where event_id = p_event_id
     and status = 'processing';

  return pg_catalog.jsonb_build_object(
    'outcome', 'reclaimed',
    'claim_token', v_token,
    'attempt_count', v_row.attempt_count + 1
  );
end;
$$;

-- Aplica el estado de suscripción en public.subscriptions, cierra intentos abiertos si aplica y marca
-- el evento en stripe_webhook_events como 'processed' en UNA SOLA transacción ACID.
create or replace function public.billing_webhook_apply_subscription(
  p_event_id text,
  p_claim_token uuid,
  p_user_id uuid,
  p_stripe_customer_id text,
  p_stripe_subscription_id text,
  p_status text,
  p_price_id text,
  p_current_period_end timestamptz,
  p_cancel_at_period_end boolean
) returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_evt public.stripe_webhook_events%rowtype;
  v_existing public.subscriptions%rowtype;
  v_customer_owner uuid;
  v_terminal boolean;
  v_active boolean;
  v_applied boolean := false;
  v_reason text := 'applied';
begin
  if p_event_id is null or p_claim_token is null or p_user_id is null
     or p_stripe_customer_id is null or pg_catalog.char_length(pg_catalog.btrim(p_stripe_customer_id)) < 3
     or p_stripe_subscription_id is null or pg_catalog.char_length(pg_catalog.btrim(p_stripe_subscription_id)) < 3
     or p_status is null or p_status not in (
       'none', 'active', 'trialing', 'past_due', 'paused', 'canceled', 'unpaid', 'incomplete', 'incomplete_expired'
     ) then
    raise exception 'BILLING_WEBHOOK_INVALID_ARGS';
  end if;

  -- Orden canónico de bloqueos (event -> user) para prevenir interbloqueos.
  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtext('stripe_webhook_event'),
    pg_catalog.hashtext(p_event_id)
  );
  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtext('billing_checkout_user'),
    pg_catalog.hashtext(p_user_id::text)
  );

  select * into v_evt
    from public.stripe_webhook_events
   where event_id = p_event_id
   for update;

  if not found or v_evt.status <> 'processing' or v_evt.claim_token <> p_claim_token then
    return pg_catalog.jsonb_build_object('applied', false, 'reason', 'stale_claim_token');
  end if;

  -- Aislamiento estricto: un stripe_customer_id ya vinculado a OTRA cuenta jamás se reasigna.
  select user_id into v_customer_owner
    from public.subscriptions
   where stripe_customer_id = p_stripe_customer_id;

  if found and v_customer_owner <> p_user_id then
    update public.stripe_webhook_events
       set status = 'ignored',
           last_error_code = 'customer_ownership_conflict',
           lease_expires_at = null,
           processed_at = v_now,
           updated_at = v_now
     where event_id = p_event_id
       and claim_token = p_claim_token;
    return pg_catalog.jsonb_build_object('applied', false, 'reason', 'ownership_conflict');
  end if;

  v_terminal := p_status in ('canceled', 'incomplete_expired');
  v_active := p_status in ('active', 'trialing');

  select * into v_existing
    from public.subscriptions
   where user_id = p_user_id
   for update;

  if v_terminal then
    -- Una cancelación/expiración retrasada de una suscripción anterior jamás cancela una suscripción de reemplazo.
    if found and v_existing.stripe_subscription_id = p_stripe_subscription_id then
      update public.subscriptions
         set stripe_customer_id = p_stripe_customer_id,
             status = p_status,
             price_id = p_price_id,
             current_period_end = p_current_period_end,
             cancel_at_period_end = coalesce(p_cancel_at_period_end, false),
             updated_at = v_now
       where user_id = p_user_id
         and stripe_subscription_id = p_stripe_subscription_id;
      v_applied := true;
    else
      v_applied := false;
      v_reason := 'stale_terminal_ignored';
    end if;
  elsif not v_active
        and found
        and v_existing.status in ('active', 'trialing')
        and v_existing.stripe_subscription_id is not null
        and v_existing.stripe_subscription_id <> p_stripe_subscription_id then
    -- Un evento retrasado degraded (incomplete, past_due, unpaid, paused) de una suscripción vieja
    -- jamás degrada una suscripción activa de reemplazo.
    v_applied := false;
    v_reason := 'stale_non_active_ignored';
  else
    insert into public.subscriptions (
      user_id, stripe_customer_id, stripe_subscription_id, status,
      price_id, current_period_end, cancel_at_period_end, updated_at
    ) values (
      p_user_id, p_stripe_customer_id, p_stripe_subscription_id, p_status,
      p_price_id, p_current_period_end, coalesce(p_cancel_at_period_end, false), v_now
    )
    on conflict (user_id) do update
      set stripe_customer_id = excluded.stripe_customer_id,
          stripe_subscription_id = excluded.stripe_subscription_id,
          status = excluded.status,
          price_id = excluded.price_id,
          current_period_end = excluded.current_period_end,
          cancel_at_period_end = excluded.cancel_at_period_end,
          updated_at = excluded.updated_at;
    v_applied := true;
  end if;

  if v_applied and v_active then
    update public.billing_checkout_attempts
       set status = 'completed',
           stripe_customer_id = coalesce(stripe_customer_id, p_stripe_customer_id),
           fence_version = fence_version + 1,
           lease_expires_at = null,
           updated_at = v_now
     where user_id = p_user_id
       and status in ('acquiring', 'session_created', 'uncertain');
  end if;

  update public.stripe_webhook_events
     set status = 'processed',
         lease_expires_at = null,
         processed_at = v_now,
         last_error_code = null,
         updated_at = v_now
   where event_id = p_event_id
     and claim_token = p_claim_token;

  return pg_catalog.jsonb_build_object('applied', v_applied, 'reason', v_reason);
end;
$$;

-- Completa ('processed'/'ignored') o libera ('release' tras fallo transitorio) un evento bajo claim_token vigente.
create or replace function public.billing_webhook_complete_event(
  p_event_id text,
  p_claim_token uuid,
  p_action text,
  p_error_code text default null
) returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_updated integer;
begin
  if p_event_id is null or p_claim_token is null
     or p_action is null or p_action not in ('processed', 'ignored', 'release') then
    raise exception 'BILLING_WEBHOOK_INVALID_ARGS';
  end if;

  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtext('stripe_webhook_event'),
    pg_catalog.hashtext(p_event_id)
  );

  if p_action = 'release' then
    -- Expira inmediatamente el lease (manteniendo attempt_count e historial) para permitir reintento de Stripe.
    update public.stripe_webhook_events
       set lease_expires_at = v_now - interval '1 second',
           last_error_code = case when p_error_code is not null then pg_catalog.left(p_error_code, 128) else last_error_code end,
           updated_at = v_now
     where event_id = p_event_id
       and claim_token = p_claim_token
       and status = 'processing';
  else
    update public.stripe_webhook_events
       set status = p_action,
           lease_expires_at = null,
           processed_at = v_now,
           last_error_code = case when p_error_code is not null then pg_catalog.left(p_error_code, 128) else last_error_code end,
           updated_at = v_now
     where event_id = p_event_id
       and claim_token = p_claim_token
       and status = 'processing';
  end if;

  get diagnostics v_updated = row_count;
  if v_updated = 0 then
    return pg_catalog.jsonb_build_object('ok', false, 'reason', 'stale_claim_token');
  end if;

  return pg_catalog.jsonb_build_object('ok', true);
end;
$$;

-- ============================================================================
-- 5. Privilegios explícitos: revocar PUBLIC, anon y authenticated; solo service_role
-- ============================================================================
revoke all on function public.billing_checkout_begin(uuid, text, text, integer) from public, anon, authenticated;
grant execute on function public.billing_checkout_begin(uuid, text, text, integer) to service_role;

revoke all on function public.billing_checkout_extend_lease(uuid, uuid, uuid, bigint, integer, text) from public, anon, authenticated;
grant execute on function public.billing_checkout_extend_lease(uuid, uuid, uuid, bigint, integer, text) to service_role;

revoke all on function public.billing_checkout_record_session(uuid, uuid, uuid, bigint, text, text, text) from public, anon, authenticated;
grant execute on function public.billing_checkout_record_session(uuid, uuid, uuid, bigint, text, text, text) to service_role;

revoke all on function public.billing_checkout_transition(uuid, uuid, uuid, bigint, text, text, text) from public, anon, authenticated;
grant execute on function public.billing_checkout_transition(uuid, uuid, uuid, bigint, text, text, text) to service_role;

revoke all on function public.billing_webhook_claim_event(text, text, integer) from public, anon, authenticated;
grant execute on function public.billing_webhook_claim_event(text, text, integer) to service_role;

revoke all on function public.billing_webhook_apply_subscription(text, uuid, uuid, text, text, text, text, timestamptz, boolean) from public, anon, authenticated;
grant execute on function public.billing_webhook_apply_subscription(text, uuid, uuid, text, text, text, text, timestamptz, boolean) to service_role;

revoke all on function public.billing_webhook_complete_event(text, uuid, text, text) from public, anon, authenticated;
grant execute on function public.billing_webhook_complete_event(text, uuid, text, text) to service_role;

commit;
