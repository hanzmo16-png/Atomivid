-- Vigilante · WhatsApp v2 (revisión NO-GO de Codex en #429, SHA e5ad67ab). Aditiva sobre 20261209150000 (ninguna de
-- las dos está aplicada en la nube). Corrige:
--  F1 bandeja durable de eventos del webhook (whatsapp_webhook_events): cada estado firmado se GUARDA antes de responder
--     200; si no se puede guardar, la ruta responde 503 y Meta reintenta (idempotente por event_key). Aplicación en línea
--     (mejor esfuerzo) + whatsapp_inbox_replay para lo pendiente → recuperación automática tras una caída de Supabase.
--  F2/F3 correo de respaldo: fila 'email' (queued/suppressed) con motivo; notification_email_pending la vuelve a entregar
--     al job fallback hasta 24 h (el job publica con un marcador oculto por idempotency_key → nunca dos veces).
--  F3 máquina de estados con arrendamiento: claimed → sending → accepted/uncertain/failed; arrendamiento vencido:
--     claimed → failed (no salió), sending → uncertain (pudo salir) → correo tras la ventana, NUNCA reenvío.
--  F4 carrera webhook→mark: el webhook enlaza por biz_opaque_callback_data aunque mark no haya guardado el wamid; sin
--     biz_opaque el evento queda «huérfano» en la bandeja y se aplica cuando mark guarda el wamid.
--  F5 un callback cuyo idempotency_key apunta a un registro ya enlazado a OTRO wamid es conflicto: no cambia nada.
--  F7 incierto no manda correo de inmediato: se espera la ventana de confirmación (el webhook puede confirmarlo).
-- Sin datos de clientes ni teléfonos: la bandeja guarda solo id de Meta, estado, hora, clave idempotente, código y el
-- sha256 del cuerpo (no el cuerpo: trae el teléfono del destinatario).
-- Deshacer: drop function public.whatsapp_webhook_ingest(jsonb,text); drop function public.whatsapp_inbox_replay(integer);
--   drop function public.whatsapp_apply_event(bigint); drop function public.notification_begin_send(bigint,integer);
--   drop function public.notification_reap(); drop function public.notification_email_pending(timestamptz,integer);
--   drop function public.notification_email_posted(text[]);
--   drop function public.notification_claim(text,text,text,text,integer,text,numeric,integer,integer,numeric,text,integer,text,boolean);
--   drop function public.notification_mark(bigint,text,text,text,integer); drop table public.whatsapp_webhook_events;
--   alter table public.notification_deliveries drop column lease_expires_at, drop column fallback_reason,
--     drop column emitted_at, drop column emit_count;
--   y volver a correr 20261209150000 para restaurar las funciones originales.

alter table public.notification_deliveries add column if not exists lease_expires_at timestamptz;
alter table public.notification_deliveries add column if not exists fallback_reason text;
alter table public.notification_deliveries add column if not exists emitted_at timestamptz;
alter table public.notification_deliveries add column if not exists emit_count integer not null default 0;
alter table public.notification_deliveries drop constraint if exists notification_deliveries_status_check;
alter table public.notification_deliveries add constraint notification_deliveries_status_check
  check (status in ('claimed', 'sending', 'accepted', 'sent', 'delivered', 'read', 'failed', 'uncertain', 'queued', 'posted', 'suppressed', 'blocked'));
alter table public.notification_deliveries drop constraint if exists notification_deliveries_fallback_reason_check;
alter table public.notification_deliveries add constraint notification_deliveries_fallback_reason_check
  check (fallback_reason is null or fallback_reason ~ '^[a-z_]{3,32}$');

create table if not exists public.whatsapp_webhook_events (
  id bigint generated always as identity primary key,
  event_key text not null unique check (event_key ~ '^[a-f0-9]{64}$'),
  message_id text not null check (message_id ~ '^[A-Za-z0-9._=:+/-]{8,200}$'),
  status text not null check (status in ('sent', 'delivered', 'read', 'failed')),
  idempotency_key text check (idempotency_key is null or idempotency_key ~ '^atv-[a-f0-9]{24}$'),
  status_at timestamptz,
  error_code text check (error_code is null or error_code ~ '^[A-Za-z0-9_:.-]{1,64}$'),
  body_sha256 text check (body_sha256 is null or body_sha256 ~ '^[a-f0-9]{64}$'),
  received_at timestamptz not null default now(),
  attempts integer not null default 0,
  outcome text check (outcome is null or outcome in ('applied', 'ignored', 'orphan', 'conflict', 'expired', 'error')),
  applied_at timestamptz,
  delivery_id bigint references public.notification_deliveries (id)
);
create index if not exists whatsapp_webhook_events_pending_idx on public.whatsapp_webhook_events (id) where applied_at is null;
create index if not exists whatsapp_webhook_events_message_idx on public.whatsapp_webhook_events (message_id);
alter table public.whatsapp_webhook_events enable row level security;
revoke all on public.whatsapp_webhook_events from public, anon, authenticated;
grant select, insert, update on public.whatsapp_webhook_events to service_role;

drop function if exists public.notification_claim(text,text,text,text,integer,text,numeric,integer,integer,numeric,text);
drop function if exists public.notification_mark(bigint,text,text,text,integer);
drop function if exists public.notification_webhook_status(text,text,text,timestamptz,text);

-- Reclama UN aviso. WhatsApp: 'claimed' con arrendamiento (p_lease_seconds) y topes en la misma transacción.
-- Correo: 'queued' (pendiente de publicar) o 'suppressed' (GitHub ya mandó el correo al abrir el issue), con motivo.
create or replace function public.notification_claim(
  p_incident_key text, p_channel text, p_kind text, p_ref_type text, p_ref_number integer, p_template text,
  p_cost_usd numeric, p_day_cap integer, p_month_cap integer, p_month_budget_usd numeric, p_tz text,
  p_lease_seconds integer, p_fallback_reason text, p_suppressed boolean)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  v_existing public.notification_deliveries%rowtype;
  v_reason text := null;
  v_day_start timestamptz; v_month_start timestamptz;
  v_day integer; v_month integer; v_spent numeric;
  v_id bigint; v_key text; v_status text;
begin
  if p_day_cap is null or p_month_cap is null or p_month_budget_usd is null or p_cost_usd is null or p_tz is null
     or p_day_cap < 0 or p_day_cap > 200 or p_month_cap < 0 or p_month_cap > 2000
     or p_month_budget_usd < 0 or p_month_budget_usd > 20 or p_cost_usd < 0 or p_cost_usd > 1
     or p_tz not in ('America/Cancun') or p_lease_seconds is null or p_lease_seconds < 30 or p_lease_seconds > 900
     or p_channel not in ('whatsapp', 'email') then
    raise exception 'NOTIFICATION_CLAIM_INVALID_CAPS';
  end if;
  perform pg_advisory_xact_lock(hashtext('notification_deliveries:' || p_channel));
  select * into v_existing from public.notification_deliveries
   where incident_key = p_incident_key and channel = p_channel and kind = p_kind;
  if found then
    return jsonb_build_object('claimed', false, 'reason', 'duplicate', 'id', v_existing.id, 'idempotency_key', null);
  end if;
  if p_channel = 'whatsapp' then
    v_day_start := date_trunc('day', now() at time zone p_tz) at time zone p_tz;
    v_month_start := date_trunc('month', now() at time zone p_tz) at time zone p_tz;
    select count(*) filter (where created_at >= v_day_start), count(*), coalesce(sum(cost_usd), 0)
      into v_day, v_month, v_spent
      from public.notification_deliveries
     where channel = 'whatsapp' and status <> 'blocked' and created_at >= v_month_start;
    if v_day >= p_day_cap then v_reason := 'day_cap';
    elsif v_month >= p_month_cap then v_reason := 'month_cap';
    elsif v_spent + p_cost_usd > p_month_budget_usd then v_reason := 'budget';
    end if;
  end if;
  v_key := 'atv-' || left(md5(p_incident_key || ':' || p_channel || ':' || p_kind), 24);
  v_status := case when v_reason is not null then 'blocked' when p_channel = 'whatsapp' then 'claimed'
                   when coalesce(p_suppressed, false) then 'suppressed' else 'queued' end;
  insert into public.notification_deliveries (incident_key, channel, kind, idempotency_key, status, reason, ref_type, ref_number,
                                              template, cost_usd, lease_expires_at, fallback_reason)
  values (p_incident_key, p_channel, p_kind, v_key, v_status, v_reason, p_ref_type, p_ref_number, p_template,
          case when v_reason is null and p_channel = 'whatsapp' then p_cost_usd else 0 end,
          case when v_status = 'claimed' then now() + make_interval(secs => p_lease_seconds) end,
          case when p_channel = 'email' then p_fallback_reason end)
  returning id into v_id;
  return jsonb_build_object('claimed', v_reason is null, 'reason', v_reason, 'id', v_id, 'idempotency_key', case when v_reason is null then v_key end);
end;
$$;

-- claimed (arrendamiento vigente) → sending, justo ANTES de llamar a Meta. Si devuelve false no se llama a Meta.
create or replace function public.notification_begin_send(p_id bigint, p_lease_seconds integer)
returns boolean language plpgsql volatile security definer set search_path = '' as $$
begin
  if p_lease_seconds is null or p_lease_seconds < 30 or p_lease_seconds > 900 then raise exception 'NOTIFICATION_LEASE_INVALID'; end if;
  update public.notification_deliveries
     set status = 'sending', lease_expires_at = now() + make_interval(secs => p_lease_seconds), updated_at = now(), status_at = now()
   where id = p_id and channel = 'whatsapp' and status = 'claimed' and lease_expires_at > now();
  return found;
end;
$$;

-- Arrendamientos vencidos (caída del job): claimed → failed (no se llamó a Meta), sending → uncertain (pudo salir).
-- Nunca se reenvía: ambos terminan en el correo de respaldo (failed de inmediato, uncertain tras la ventana).
create or replace function public.notification_reap()
returns integer language plpgsql volatile security definer set search_path = '' as $$
declare n integer; m integer;
begin
  update public.notification_deliveries set status = 'failed', error_code = 'LEASE_EXPIRED_BEFORE_SEND', updated_at = now(), status_at = now()
   where channel = 'whatsapp' and status = 'claimed' and lease_expires_at <= now();
  get diagnostics n = row_count;
  update public.notification_deliveries set status = 'uncertain', error_code = 'LEASE_EXPIRED_DURING_SEND', updated_at = now(), status_at = now()
   where channel = 'whatsapp' and status = 'sending' and lease_expires_at <= now();
  get diagnostics m = row_count;
  return n + m;
end;
$$;

-- Aplica UN evento de la bandeja a notification_deliveries. Devuelve el resultado y lo deja en la bandeja.
--  applied  = cambió el estado (o enlazó el wamid) · ignored = duplicado o retroceso · conflict = contradice un wamid ya
--  enlazado · orphan = aún no hay registro con ese wamid ni ese idempotency_key (se reintenta en replay / en mark).
create or replace function public.whatsapp_apply_event(p_event_id bigint)
returns text language plpgsql volatile security definer set search_path = '' as $$
declare
  e public.whatsapp_webhook_events%rowtype;
  v public.notification_deliveries%rowtype;
  v_out text; rank_old integer; rank_new integer; v_found boolean := false;
begin
  select * into e from public.whatsapp_webhook_events where id = p_event_id for update;
  if not found or e.applied_at is not null then return coalesce(e.outcome, 'missing'); end if;
  select * into v from public.notification_deliveries where channel = 'whatsapp' and provider_message_id = e.message_id for update;
  if found then
    v_found := true;
    if e.idempotency_key is not null and e.idempotency_key <> v.idempotency_key then v_out := 'conflict'; end if;
  elsif e.idempotency_key is not null then
    select * into v from public.notification_deliveries where channel = 'whatsapp' and idempotency_key = e.idempotency_key for update;
    if found then
      v_found := true;
      if v.provider_message_id is not null and v.provider_message_id <> e.message_id then v_out := 'conflict'; end if;
    end if;
  end if;
  if not v_found then
    update public.whatsapp_webhook_events set outcome = 'orphan', attempts = attempts + 1 where id = e.id;
    return 'orphan';
  end if;
  if v_out is null then
    if v.provider_message_id is null then
      update public.notification_deliveries set provider_message_id = e.message_id, updated_at = now() where id = v.id;
    end if;
    if e.status = 'failed' then
      if v.status in ('claimed', 'sending', 'accepted', 'sent', 'uncertain') then
        update public.notification_deliveries set status = 'failed', error_code = e.error_code, updated_at = now(), status_at = coalesce(e.status_at, now()) where id = v.id;
        v_out := 'applied';
      else v_out := 'ignored'; end if;
    else
      rank_old := case v.status when 'claimed' then 0 when 'sending' then 0 when 'uncertain' then 0 when 'accepted' then 1
                                when 'sent' then 2 when 'delivered' then 3 when 'read' then 4 else null end;
      rank_new := case e.status when 'sent' then 2 when 'delivered' then 3 when 'read' then 4 end;
      if rank_old is not null and rank_new > rank_old then
        update public.notification_deliveries set status = e.status, updated_at = now(), status_at = coalesce(e.status_at, now()) where id = v.id;
        v_out := 'applied';
      else v_out := 'ignored'; end if;
    end if;
  end if;
  update public.whatsapp_webhook_events set outcome = v_out, applied_at = now(), attempts = attempts + 1, delivery_id = v.id where id = e.id;
  return v_out;
end;
$$;

-- Resultado del envío, desde 'sending'. Si el webhook llegó ANTES (carrera) y ya enlazó ESTE wamid, se acepta sin
-- retroceder el estado. Otro wamid → 'conflict' (no se sobrescribe). Después aplica los eventos huérfanos de ese wamid.
create or replace function public.notification_mark(p_id bigint, p_status text, p_provider_message_id text, p_error_code text, p_attempts integer)
returns text language plpgsql volatile security definer set search_path = '' as $$
declare v public.notification_deliveries%rowtype; v_out text; ev record;
begin
  if p_status not in ('accepted', 'failed', 'uncertain') then raise exception 'NOTIFICATION_MARK_INVALID'; end if;
  if p_provider_message_id is not null and p_provider_message_id !~ '^[A-Za-z0-9._=:+/-]{8,200}$' then raise exception 'NOTIFICATION_MARK_INVALID'; end if;
  select * into v from public.notification_deliveries where id = p_id and channel = 'whatsapp' for update;
  if not found then return 'conflict'; end if;
  if p_provider_message_id is not null and exists (select 1 from public.notification_deliveries o where o.provider_message_id = p_provider_message_id and o.id <> p_id) then
    return 'conflict';
  end if;
  if v.status = 'sending' and (v.provider_message_id is null or v.provider_message_id = p_provider_message_id) then
    update public.notification_deliveries
       set status = p_status, provider_message_id = coalesce(p_provider_message_id, provider_message_id), error_code = p_error_code,
           attempts = coalesce(p_attempts, attempts), lease_expires_at = null, updated_at = now(), status_at = now()
     where id = p_id;
    v_out := 'ok';
  elsif p_provider_message_id is not null and v.provider_message_id = p_provider_message_id then
    update public.notification_deliveries set attempts = coalesce(p_attempts, attempts), lease_expires_at = null, updated_at = now() where id = p_id;
    v_out := 'ok';
  elsif p_status = 'accepted' and p_provider_message_id is not null and v.provider_message_id is null and v.status in ('uncertain') then
    -- Arrendamiento vencido mientras esperábamos a Meta: se enlaza el wamid sin cambiar 'uncertain' (el webhook confirmará).
    update public.notification_deliveries set provider_message_id = p_provider_message_id, attempts = coalesce(p_attempts, attempts), updated_at = now() where id = p_id;
    v_out := 'ok';
  else
    return 'conflict';
  end if;
  if p_provider_message_id is not null then
    for ev in select id from public.whatsapp_webhook_events where message_id = p_provider_message_id and applied_at is null order by id loop
      perform public.whatsapp_apply_event(ev.id);
    end loop;
  end if;
  return v_out;
end;
$$;

-- Guarda los estados firmados (idempotente por event_key = sha256(wamid:estado)) y los aplica en línea. Un error al
-- APLICAR no pierde el evento (queda pendiente para replay); un error al GUARDAR aborta la llamada → la ruta responde 503.
create or replace function public.whatsapp_webhook_ingest(p_events jsonb, p_body_sha256 text)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  x jsonb; v_id bigint; v_key text; v_out text;
  n_stored integer := 0; n_dup integer := 0; n_invalid integer := 0;
  n_applied integer := 0; n_ignored integer := 0; n_orphan integer := 0; n_conflict integer := 0; n_error integer := 0;
begin
  if jsonb_typeof(p_events) <> 'array' or jsonb_array_length(p_events) > 5000 then raise exception 'WA_INGEST_INVALID'; end if;
  if p_body_sha256 is not null and p_body_sha256 !~ '^[a-f0-9]{64}$' then raise exception 'WA_INGEST_INVALID'; end if;
  for x in select * from jsonb_array_elements(p_events) loop
    if coalesce(x->>'message_id', '') !~ '^[A-Za-z0-9._=:+/-]{8,200}$' or coalesce(x->>'status', '') not in ('sent', 'delivered', 'read', 'failed')
       or (x->>'idempotency_key' is not null and x->>'idempotency_key' !~ '^atv-[a-f0-9]{24}$')
       or (x->>'error_code' is not null and x->>'error_code' !~ '^[A-Za-z0-9_:.-]{1,64}$') then
      n_invalid := n_invalid + 1; continue;
    end if;
    v_key := encode(sha256(convert_to((x->>'message_id') || ':' || (x->>'status'), 'UTF8')), 'hex');
    insert into public.whatsapp_webhook_events (event_key, message_id, status, idempotency_key, status_at, error_code, body_sha256)
    values (v_key, x->>'message_id', x->>'status', x->>'idempotency_key', (x->>'at')::timestamptz, x->>'error_code', p_body_sha256)
    on conflict (event_key) do nothing
    returning id into v_id;
    if v_id is null then
      n_dup := n_dup + 1;
      select id into v_id from public.whatsapp_webhook_events where event_key = v_key and applied_at is null;
      if v_id is null then continue; end if;
    else
      n_stored := n_stored + 1;
    end if;
    begin
      v_out := public.whatsapp_apply_event(v_id);
    exception when others then
      v_out := 'error';
    end;
    if v_out = 'error' then
      update public.whatsapp_webhook_events set outcome = 'error', attempts = attempts + 1 where id = v_id;
    end if;
    case v_out when 'applied' then n_applied := n_applied + 1; when 'ignored' then n_ignored := n_ignored + 1;
               when 'orphan' then n_orphan := n_orphan + 1; when 'conflict' then n_conflict := n_conflict + 1; else n_error := n_error + 1; end case;
    v_id := null;
  end loop;
  return jsonb_build_object('stored', n_stored, 'duplicates', n_dup, 'invalid', n_invalid, 'applied', n_applied, 'ignored', n_ignored,
                            'orphan', n_orphan, 'conflict', n_conflict, 'errors', n_error);
end;
$$;

-- Reaplica lo pendiente de la bandeja (huérfanos, errores de una caída). Lo llama el job notify en cada revisión.
-- Pendientes de más de 7 días (lo que Meta conserva sus reintentos) se cierran como 'expired'.
create or replace function public.whatsapp_inbox_replay(p_limit integer)
returns integer language plpgsql volatile security definer set search_path = '' as $$
declare ev record; n integer := 0; v_out text;
begin
  update public.whatsapp_webhook_events set outcome = 'expired', applied_at = now()
   where applied_at is null and received_at < now() - interval '7 days';
  -- Solo eventos aplicables: nuevos/errores, o huérfanos que YA tienen registro enlazable. Los huérfanos sin registro
  -- (p. ej. otros envíos del mismo número) no ocupan el lote y no pueden bloquear confirmaciones (Codex #429 r1).
  for ev in select x.id from public.whatsapp_webhook_events x
             where x.applied_at is null
               and (x.outcome is null or x.outcome = 'error'
                    or exists (select 1 from public.notification_deliveries d where d.channel = 'whatsapp'
                                and (d.provider_message_id = x.message_id or (x.idempotency_key is not null and d.idempotency_key = x.idempotency_key))))
             order by x.id limit least(greatest(coalesce(p_limit, 200), 1), 1000) loop
    begin
      v_out := public.whatsapp_apply_event(ev.id);
    exception when others then
      update public.whatsapp_webhook_events set outcome = 'error', attempts = attempts + 1 where id = ev.id;
      v_out := 'error';
    end;
    if v_out in ('applied', 'ignored', 'conflict') then n := n + 1; end if;
  end loop;
  return n;
end;
$$;

-- WhatsApp sin confirmación: 'failed' de inmediato; el resto (claimed/sending/accepted/sent/uncertain) solo después de
-- p_cutoff (ventana de confirmación). Sin correo de respaldo aún.
create or replace function public.notification_unconfirmed(p_cutoff timestamptz, p_limit integer)
returns table (id bigint, incident_key text, kind text, ref_type text, ref_number integer, status text)
language sql stable security definer set search_path = '' as $$
  select w.id, w.incident_key, w.kind, w.ref_type, w.ref_number, w.status
    from public.notification_deliveries w
   where w.channel = 'whatsapp'
     and (w.status = 'failed' or (w.status in ('claimed', 'sending', 'accepted', 'sent', 'uncertain') and w.created_at < p_cutoff))
     and not exists (select 1 from public.notification_deliveries e
                      where e.channel = 'email' and e.incident_key = w.incident_key and e.kind = w.kind)
   order by w.created_at
   limit least(greatest(coalesce(p_limit, 50), 1), 200);
$$;

-- Correos de respaldo pendientes de publicar (para el job fallback), en ROTACIÓN: primero los nunca entregados y luego
-- los entregados hace más tiempo (emitted_at), así un lote grande no deja a nadie fuera (Codex #429 r1). Ventana: p_since
-- (7 días). El job publica con marcador oculto <!-- atv-fallback:<idempotency_key> --> y omite los ya publicados; el job
-- fallback-confirm marca 'posted' con notification_email_posted (confirmación durable).
drop function if exists public.notification_email_pending(timestamptz, integer);
create or replace function public.notification_email_pending(p_since timestamptz, p_limit integer)
returns table (id bigint, incident_key text, kind text, ref_type text, ref_number integer, idempotency_key text, fallback_reason text)
language plpgsql volatile security definer set search_path = '' as $$
begin
  return query
  with pick as (
    select e.id from public.notification_deliveries e
     where e.channel = 'email' and e.status = 'queued' and e.created_at >= p_since
     order by e.emitted_at nulls first, e.id
     limit least(greatest(coalesce(p_limit, 50), 1), 200)
     for update skip locked
  ), upd as (
    update public.notification_deliveries d set emitted_at = now(), emit_count = d.emit_count + 1, updated_at = now()
      from pick where d.id = pick.id
    returning d.id, d.incident_key, d.kind, d.ref_type, d.ref_number, d.idempotency_key, d.fallback_reason, d.created_at
  )
  select u.id, u.incident_key, u.kind, u.ref_type, u.ref_number, u.idempotency_key, u.fallback_reason from upd u order by u.created_at, u.id;
end;
$$;

-- Confirmación durable: el job fallback-confirm (solo Supabase) marca 'posted' las claves que el job fallback publicó o
-- encontró ya publicadas (marcador). Idempotente.
create or replace function public.notification_email_posted(p_keys text[])
returns integer language plpgsql volatile security definer set search_path = '' as $$
declare n integer;
begin
  if p_keys is null or cardinality(p_keys) > 1000 or exists (select 1 from unnest(p_keys) k where k !~ '^atv-[a-f0-9]{24}$') then
    raise exception 'NOTIFICATION_POSTED_INVALID';
  end if;
  update public.notification_deliveries set status = 'posted', updated_at = now(), status_at = now()
   where channel = 'email' and status = 'queued' and idempotency_key = any (p_keys);
  get diagnostics n = row_count;
  return n;
end;
$$;

do $grants$
declare f text;
begin
  foreach f in array array[
    'public.notification_claim(text,text,text,text,integer,text,numeric,integer,integer,numeric,text,integer,text,boolean)',
    'public.notification_begin_send(bigint,integer)', 'public.notification_reap()',
    'public.whatsapp_apply_event(bigint)', 'public.notification_mark(bigint,text,text,text,integer)',
    'public.whatsapp_webhook_ingest(jsonb,text)', 'public.whatsapp_inbox_replay(integer)',
    'public.notification_unconfirmed(timestamptz,integer)', 'public.notification_email_pending(timestamptz,integer)',
    'public.notification_email_posted(text[])'] loop
    execute format('revoke all on function %s from public, anon, authenticated', f);
    execute format('grant execute on function %s to service_role', f);
  end loop;
end
$grants$;
