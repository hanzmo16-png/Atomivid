-- Vigilante: fallas del RECORRIDO del cliente que no dejan fila de trabajo (incidente 2026-12-12, «Razas alienígenas»:
-- 4 × POST /api/podcast/v3 rechazados en 2 minutos; el vigilante solo leía filas status='failed' y no vio nada).
-- Además corrige defectos conocidos de watcher_customer_failures (issues #436/#437 del 12/12, cuenta QA 95c182e1…):
--   1) etapa nula («sin etapa registrada»)      → etapa derivada del modo y de la etapa registrada;
--   2) el MODO del video usado como tipo de falla → tipo de falla nulo para video (el modo va en la etapa);
--   3) un hash nuevo por intento                → código estable: el mensaje se normaliza (uuids y números) antes del md5;
--   4) cuentas QA incluidas                     → se excluyen las cuentas internas/QA y una lista explícita (p_exclude_users).
-- SOLO ARCHIVO: no aplicado en Producción (requiere autorización de Hans).

create table if not exists public.customer_failure_events (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null,
  surface text not null check (surface ~ '^[a-z0-9_-]{1,40}$'),
  action text not null check (action ~ '^[a-z0-9_-]{1,32}$'),
  http_status integer not null check (http_status between 400 and 599),
  code text not null check (code ~ '^[A-Z0-9_]{1,40}$'),
  created_at timestamptz not null default now()
);
comment on table public.customer_failure_events is 'Rechazos de la API que bloquean a un cliente antes de existir un trabajo. Solo metadatos (sin contenido). Escribe service_role; lee el vigilante.';
create index if not exists customer_failure_events_created_idx on public.customer_failure_events (created_at desc);
create index if not exists customer_failure_events_user_idx on public.customer_failure_events (user_id, created_at desc);
alter table public.customer_failure_events enable row level security;
revoke all on table public.customer_failure_events from public, anon, authenticated;
grant select, insert on table public.customer_failure_events to service_role;

-- Firma nueva (tercer parámetro): se elimina la anterior para que PostgREST no tenga dos sobrecargas ambiguas.
drop function if exists public.watcher_customer_failures(timestamptz, integer);

create or replace function public.watcher_customer_failures(p_since timestamptz, p_limit integer default 50, p_exclude_users uuid[] default '{}'::uuid[])
returns table(job_table text, job_id uuid, stage text, failure_kind text, error_code text, attempt integer, created_at timestamptz, failed_at timestamptz)
language plpgsql stable security definer set search_path to ''
as $function$
begin
  return query
  with qa as (
    -- Cuentas internas y de QA (no son clientes): dominios de prueba y prefijos qa./qa-.
    select u.id from auth.users u
     where u.email ~* '(@atomivid-internal\.test|@example\.com)$' or u.email ~* '^qa[.-]'
  ),
  excluded as (select id from qa union select x from unnest(coalesce(p_exclude_users, '{}'::uuid[])) x where x is not null)
  select f.* from (
    select 'documentary_script_jobs'::text, d.id, left(coalesce(d.stage, 'guion: sin etapa'), 120), d.failure_kind,
           coalesce(d.error_code, public.watcher_stable_code(d.error_message)),
           coalesce(d.retry_count, 0), d.created_at, d.updated_at
      from public.documentary_script_jobs d
     where d.status = 'failed' and d.updated_at >= p_since and d.user_id not in (select id from excluded)
    union all
    select 'video_requests', v.id,
           left(coalesce(v.mode, 'video') || ': ' || coalesce(v.long_form_stage, v.progress_stage, v.avatar_render_status, 'sin etapa'), 120),
           null::text,
           public.watcher_stable_code(v.error_message), coalesce(v.render_attempts, 0), v.created_at,
           greatest(v.created_at, v.render_started_at, v.avatar_generation_started_at, v.supply_wait_started_at, v.long_form_confirmed_at)
      from public.video_requests v
     where v.status = 'failed'
       and greatest(v.created_at, v.render_started_at, v.avatar_generation_started_at, v.supply_wait_started_at, v.long_form_confirmed_at) >= p_since
       and v.user_id not in (select id from excluded)
    union all
    select 'tts_jobs', t.id, case when t.status = 'failed' then 'narracion' else 'mezcla' end, null,
           public.watcher_stable_code(case when t.status = 'failed' then t.error_message else t.mix_error end),
           coalesce(case when t.status = 'failed' then t.attempts else t.mix_attempts end, 0), t.created_at, t.updated_at
      from public.tts_jobs t
     where (t.status = 'failed' or t.mix_status = 'failed') and t.updated_at >= p_since and t.user_id not in (select id from excluded)
    union all
    select 'podcast_episodes', p.id, case when p.status in ('failed', 'error') then 'audio' else 'video: ' || coalesce(left(p.video_stage, 60), 'sin etapa') end, null,
           public.watcher_stable_code(case when p.status in ('failed', 'error') then p.error else p.video_error end),
           coalesce(p.video_attempts, p.retry_count, 0), p.created_at, p.updated_at
      from public.podcast_episodes p
     where (p.status in ('failed', 'error') or p.video_status in ('failed', 'error')) and p.updated_at >= p_since and p.user_id not in (select id from excluded)
    union all
    select 'podcast_studio_episodes', s.id, 'estudio: ' || coalesce(s.mode, 'sin modo'), null, public.watcher_stable_code(s.error), 0, s.created_at, s.updated_at
      from public.podcast_studio_episodes s
     where s.status = 'failed' and s.updated_at >= p_since and s.user_id not in (select id from excluded)
    union all
    select 'avatars', a.id, 'avatar: ' || coalesce(a.provider, 'sin proveedor'), null, public.watcher_stable_code(a.error_message), 0, a.created_at, a.updated_at
      from public.avatars a
     where a.status = 'failed' and a.updated_at >= p_since and a.user_id not in (select id from excluded)
    union all
    select 'user_voices', u.id, 'voz: ' || coalesce(u.provider, 'sin proveedor'), null, public.watcher_stable_code(u.error_message), coalesce(u.attempts, 0), u.created_at, u.updated_at
      from public.user_voices u
     where u.status = 'failed' and u.updated_at >= p_since and u.user_id not in (select id from excluded)
    union all
    -- Recorrido bloqueado SIN fila de trabajo: una falla por (cliente, superficie, acción, código, día de Cancún).
    -- Umbral: cualquier 5xx, o el mismo rechazo 4xx dos o más veces (una validación aislada que guía al cliente no es una falla).
    -- job_id estable (md5 → uuid): los 4 intentos del 12/12 son UNA falla, no cuatro.
    select 'customer_failure_events',
           (substr(h, 1, 8) || '-' || substr(h, 9, 4) || '-' || substr(h, 13, 4) || '-' || substr(h, 17, 4) || '-' || substr(h, 21, 12))::uuid,
           replace(e.surface, '_', '-') || ': ' || replace(e.action, '_', '-'),  -- el aviso quita '_' (Markdown)
           case when max(e.http_status) >= 500 then 'server_error' else 'rejected' end,
           left(lower(regexp_replace(e.code, '[^A-Za-z0-9]', '', 'g')), 16),
           count(*)::integer, min(e.created_at), max(e.created_at)
      from (select c.*, md5(c.user_id::text || '|' || c.surface || '|' || c.action || '|' || c.code || '|' || ((c.created_at at time zone 'America/Cancun')::date)::text) h
              from public.customer_failure_events c
             where c.created_at >= p_since and c.user_id not in (select id from excluded)) e
     group by e.h, e.surface, e.action, e.code
    having max(e.http_status) >= 500 or count(*) >= 2
  ) f(job_table, job_id, stage, failure_kind, error_code, attempt, created_at, failed_at)
  order by f.failed_at desc
  limit least(greatest(coalesce(p_limit, 50), 1), 200);
end;
$function$;

-- Código estable de un mensaje de error: sin uuids, números ni espacios variables (el mismo error = el mismo código).
create or replace function public.watcher_stable_code(p_message text)
returns text language sql immutable set search_path to ''
as $$ select 'h' || left(md5(regexp_replace(regexp_replace(regexp_replace(lower(coalesce(p_message, '')),
  '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}', 'u', 'g'), '[0-9]+([.,][0-9]+)?', 'n', 'g'), '\s+', ' ', 'g')), 7) $$;

revoke all on function public.watcher_customer_failures(timestamptz, integer, uuid[]) from public, anon, authenticated;
grant execute on function public.watcher_customer_failures(timestamptz, integer, uuid[]) to service_role;
revoke all on function public.watcher_stable_code(text) from public, anon, authenticated;
grant execute on function public.watcher_stable_code(text) to service_role;
