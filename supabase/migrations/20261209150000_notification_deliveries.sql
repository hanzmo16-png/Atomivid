-- Vigilante · canal WhatsApp: registro PERSISTENTE de entregas por incidente y canal (aditivo).
-- Una fila por (incident_key, channel, kind): ninguna corrida, reintento o corrida concurrente puede volver a
-- reclamar el mismo envío. Los topes diarios/mensuales y el presupuesto USD se verifican en la MISMA transacción
-- que inserta (con candado consultivo), no solo en el código.
-- Sin datos de clientes: solo clave hasheada del incidente, tipo, número de issue/PR, plantilla, estado y códigos.
-- Solo `service_role` (job notify del vigilante y webhook de Vercel). NO se aplica sola: requiere el workflow
-- manual «Aplicar migración de Supabase» con autorización de Hans.
-- Deshacer: drop function public.notification_claim(text,text,text,text,integer,text,numeric,integer,integer,numeric,text);
--           drop function public.notification_mark(bigint,text,text,text,integer);
--           drop function public.notification_unconfirmed(timestamptz,integer);
--           drop function public.notification_webhook_status(text,text,text,timestamptz,text);
--           drop table public.notification_deliveries;

create table if not exists public.notification_deliveries (
  id bigint generated always as identity primary key,
  incident_key text not null check (incident_key ~ '^[a-f0-9]{24}$'),
  channel text not null check (channel in ('whatsapp', 'email')),
  kind text not null check (kind in ('customer_failure', 'critical_balance', 'abnormal_spend', 'proposed_fix', 'incident_resolved')),
  idempotency_key text not null unique check (idempotency_key ~ '^atv-[a-f0-9]{24}$'),
  status text not null check (status in ('sending', 'accepted', 'sent', 'delivered', 'read', 'failed', 'uncertain', 'queued', 'blocked')),
  reason text check (reason is null or reason in ('day_cap', 'month_cap', 'budget')),
  ref_type text not null check (ref_type in ('issue', 'pull')),
  ref_number integer not null check (ref_number > 0),
  template text check (template is null or template ~ '^[a-z0-9_]{1,64}$'),
  cost_usd numeric(10, 4) not null default 0 check (cost_usd >= 0),
  attempts integer not null default 0 check (attempts between 0 and 10),
  provider_message_id text unique check (provider_message_id is null or provider_message_id ~ '^[A-Za-z0-9._=:+/-]{8,200}$'),
  error_code text check (error_code is null or error_code ~ '^[A-Za-z0-9_:.-]{1,64}$'),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  status_at timestamptz,
  unique (incident_key, channel, kind)
);
create index if not exists notification_deliveries_wa_created_idx on public.notification_deliveries (created_at) where channel = 'whatsapp';
alter table public.notification_deliveries enable row level security;
revoke all on public.notification_deliveries from public, anon, authenticated;
grant select, insert, update on public.notification_deliveries to service_role;

-- Reclama UN envío. Devuelve {claimed, reason, id, idempotency_key}. Duplicado → claimed=false reason='duplicate'.
-- WhatsApp: si se alcanzó el tope diario/mensual o el presupuesto, inserta la fila como 'blocked' (no cuenta en los
-- topes y evita que se reintente mañana) y devuelve claimed=false con el motivo; el llamador pasa al correo.
create or replace function public.notification_claim(
  p_incident_key text, p_channel text, p_kind text, p_ref_type text, p_ref_number integer, p_template text,
  p_cost_usd numeric, p_day_cap integer, p_month_cap integer, p_month_budget_usd numeric, p_tz text)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  v_existing public.notification_deliveries%rowtype;
  v_reason text := null;
  v_day_start timestamptz; v_month_start timestamptz;
  v_day integer; v_month integer; v_spent numeric;
  v_id bigint; v_key text;
begin
  if p_day_cap is null or p_month_cap is null or p_month_budget_usd is null or p_cost_usd is null or p_tz is null
     or p_day_cap < 0 or p_day_cap > 200 or p_month_cap < 0 or p_month_cap > 2000
     or p_month_budget_usd < 0 or p_month_budget_usd > 20 or p_cost_usd < 0 or p_cost_usd > 1
     or p_tz not in ('America/Cancun') then
    raise exception 'NOTIFICATION_CLAIM_INVALID_CAPS';
  end if;
  -- Serializa los reclamos por canal: el conteo de topes y la inserción son atómicos.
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
  insert into public.notification_deliveries (incident_key, channel, kind, idempotency_key, status, reason, ref_type, ref_number, template, cost_usd)
  values (p_incident_key, p_channel, p_kind, v_key,
          case when v_reason is not null then 'blocked' when p_channel = 'whatsapp' then 'sending' else 'queued' end,
          v_reason, p_ref_type, p_ref_number, p_template,
          case when v_reason is null and p_channel = 'whatsapp' then p_cost_usd else 0 end)
  returning id into v_id;
  return jsonb_build_object('claimed', v_reason is null, 'reason', v_reason, 'id', v_id, 'idempotency_key', case when v_reason is null then v_key end);
end;
$$;

-- Resultado del envío: solo desde 'sending' (un registro nunca se reenvía ni se reabre).
create or replace function public.notification_mark(p_id bigint, p_status text, p_provider_message_id text, p_error_code text, p_attempts integer)
returns boolean language plpgsql volatile security definer set search_path = '' as $$
begin
  if p_status not in ('accepted', 'failed', 'uncertain') then raise exception 'NOTIFICATION_MARK_INVALID'; end if;
  update public.notification_deliveries
     set status = p_status, provider_message_id = coalesce(p_provider_message_id, provider_message_id), error_code = p_error_code,
         attempts = coalesce(p_attempts, attempts), updated_at = now(), status_at = now()
   where id = p_id and channel = 'whatsapp' and status = 'sending';
  return found;
end;
$$;

-- WhatsApp sin confirmación (delivered/read) antes de p_cutoff, o fallido/incierto, y sin correo de respaldo aún.
create or replace function public.notification_unconfirmed(p_cutoff timestamptz, p_limit integer)
returns table (id bigint, incident_key text, kind text, ref_type text, ref_number integer, status text)
language sql stable security definer set search_path = '' as $$
  select w.id, w.incident_key, w.kind, w.ref_type, w.ref_number, w.status
    from public.notification_deliveries w
   where w.channel = 'whatsapp'
     and ((w.status in ('sending', 'accepted', 'sent') and w.created_at < p_cutoff) or w.status in ('failed', 'uncertain'))
     and not exists (select 1 from public.notification_deliveries e
                      where e.channel = 'email' and e.incident_key = w.incident_key and e.kind = w.kind)
   order by w.created_at
   limit least(greatest(coalesce(p_limit, 50), 1), 200);
$$;

-- Estado desde el webhook firmado de Meta. Monótono: sending < accepted < sent < delivered < read; nunca retrocede.
-- 'failed' solo antes de delivered. Se ubica por id de Meta o por biz_opaque_callback_data (idempotency_key).
create or replace function public.notification_webhook_status(p_message_id text, p_idempotency_key text, p_status text, p_at timestamptz, p_error_code text)
returns boolean language plpgsql volatile security definer set search_path = '' as $$
declare
  v public.notification_deliveries%rowtype;
  rank_old integer; rank_new integer;
begin
  if p_status not in ('sent', 'delivered', 'read', 'failed') or p_message_id is null or p_message_id !~ '^[A-Za-z0-9._=:+/-]{8,200}$' then return false; end if;
  select * into v from public.notification_deliveries d
   where d.channel = 'whatsapp' and (d.provider_message_id = p_message_id or (p_idempotency_key is not null and d.idempotency_key = p_idempotency_key))
   order by (d.provider_message_id = p_message_id) desc nulls last
   limit 1 for update;
  if not found then return false; end if;
  if p_status = 'failed' then
    if v.status not in ('sending', 'accepted', 'sent', 'uncertain') then return false; end if;
    update public.notification_deliveries set status = 'failed', error_code = left(p_error_code, 64), provider_message_id = coalesce(provider_message_id, p_message_id),
           updated_at = now(), status_at = coalesce(p_at, now()) where id = v.id;
    return true;
  end if;
  rank_old := case v.status when 'sending' then 0 when 'uncertain' then 0 when 'accepted' then 1 when 'sent' then 2 when 'delivered' then 3 when 'read' then 4 else null end;
  rank_new := case p_status when 'sent' then 2 when 'delivered' then 3 when 'read' then 4 end;
  if rank_old is null or rank_new <= rank_old then return false; end if;
  update public.notification_deliveries set status = p_status, provider_message_id = coalesce(provider_message_id, p_message_id),
         updated_at = now(), status_at = coalesce(p_at, now()) where id = v.id;
  return true;
end;
$$;

revoke all on function public.notification_claim(text,text,text,text,integer,text,numeric,integer,integer,numeric,text) from public, anon, authenticated;
revoke all on function public.notification_mark(bigint,text,text,text,integer) from public, anon, authenticated;
revoke all on function public.notification_unconfirmed(timestamptz,integer) from public, anon, authenticated;
revoke all on function public.notification_webhook_status(text,text,text,timestamptz,text) from public, anon, authenticated;
grant execute on function public.notification_claim(text,text,text,text,integer,text,numeric,integer,integer,numeric,text) to service_role;
grant execute on function public.notification_mark(bigint,text,text,text,integer) to service_role;
grant execute on function public.notification_unconfirmed(timestamptz,integer) to service_role;
grant execute on function public.notification_webhook_status(text,text,text,timestamptz,text) to service_role;
