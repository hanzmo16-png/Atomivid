-- Vigilante de fallas de clientes (solo lectura, aditivo).
-- Expone ÚNICAMENTE metadatos técnicos de trabajos fallidos: tabla, id, etapa (texto del sistema), tipo de falla,
-- código/firma de error, intento y horas. NUNCA tema, guion, entradas, mensajes al cliente, user_id ni correo.
-- Para tablas sin código de error se entrega una FIRMA (md5 recortado del mensaje), no el mensaje.
-- Solo `service_role` puede ejecutarla; anon/authenticated/public quedan revocados.
create or replace function public.watcher_customer_failures(p_since timestamptz, p_limit integer default 50)
returns table (
  job_table text,
  job_id uuid,
  stage text,
  failure_kind text,
  error_code text,
  attempt integer,
  created_at timestamptz,
  failed_at timestamptz
)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  -- plpgsql (no sql): el cuerpo se valida al ejecutarse, así que la migración se crea también en las bases de prueba
  -- de CI que no tienen todas las tablas de Producción (p. ej. tts_jobs, avatars, user_voices).
  return query
  select f.* from (
    select 'documentary_script_jobs'::text, d.id, left(d.stage, 120), d.failure_kind, d.error_code,
           coalesce(d.retry_count, 0), d.created_at, d.updated_at
      from public.documentary_script_jobs d
     where d.status = 'failed' and d.updated_at >= p_since
    union all
    select 'video_requests', v.id, left(coalesce(v.long_form_stage, v.progress_stage), 120), v.mode,
           'h' || left(md5(coalesce(v.error_message, '')), 7), coalesce(v.render_attempts, 0), v.created_at,
           greatest(v.created_at, v.render_started_at, v.avatar_generation_started_at, v.supply_wait_started_at, v.long_form_confirmed_at)
      from public.video_requests v
     where v.status = 'failed'
       and greatest(v.created_at, v.render_started_at, v.avatar_generation_started_at, v.supply_wait_started_at, v.long_form_confirmed_at) >= p_since
    union all
    select 'tts_jobs', t.id, case when t.status = 'failed' then 'narracion' else 'mezcla' end, null,
           'h' || left(md5(coalesce(case when t.status = 'failed' then t.error_message else t.mix_error end, '')), 7),
           coalesce(case when t.status = 'failed' then t.attempts else t.mix_attempts end, 0), t.created_at, t.updated_at
      from public.tts_jobs t
     where (t.status = 'failed' or t.mix_status = 'failed') and t.updated_at >= p_since
    union all
    select 'podcast_episodes', p.id, case when p.status in ('failed', 'error') then 'audio' else 'video:' || coalesce(left(p.video_stage, 60), '-') end, null,
           'h' || left(md5(coalesce(case when p.status in ('failed', 'error') then p.error else p.video_error end, '')), 7),
           coalesce(p.video_attempts, p.retry_count, 0), p.created_at, p.updated_at
      from public.podcast_episodes p
     where (p.status in ('failed', 'error') or p.video_status in ('failed', 'error')) and p.updated_at >= p_since
    union all
    select 'podcast_studio_episodes', s.id, s.mode, null, 'h' || left(md5(coalesce(s.error, '')), 7), 0, s.created_at, s.updated_at
      from public.podcast_studio_episodes s
     where s.status = 'failed' and s.updated_at >= p_since
    union all
    select 'avatars', a.id, a.provider, null, 'h' || left(md5(coalesce(a.error_message, '')), 7), 0, a.created_at, a.updated_at
      from public.avatars a
     where a.status = 'failed' and a.updated_at >= p_since
    union all
    select 'user_voices', u.id, u.provider, null, 'h' || left(md5(coalesce(u.error_message, '')), 7), coalesce(u.attempts, 0), u.created_at, u.updated_at
      from public.user_voices u
     where u.status = 'failed' and u.updated_at >= p_since
  ) f(job_table, job_id, stage, failure_kind, error_code, attempt, created_at, failed_at)
  order by f.failed_at desc
  limit least(greatest(coalesce(p_limit, 50), 1), 200);
end;
$$;

revoke all on function public.watcher_customer_failures(timestamptz, integer) from public;
revoke all on function public.watcher_customer_failures(timestamptz, integer) from anon;
revoke all on function public.watcher_customer_failures(timestamptz, integer) from authenticated;
grant execute on function public.watcher_customer_failures(timestamptz, integer) to service_role;

comment on function public.watcher_customer_failures(timestamptz, integer) is
  'Vigilante de fallas de clientes: solo metadatos técnicos (sin contenido ni datos personales). Solo service_role.';
