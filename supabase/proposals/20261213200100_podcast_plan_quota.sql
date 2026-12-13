-- 20261213200100_podcast_plan_quota.sql — cuota mensual de MINUTOS de podcast por cliente según su plan (respaldo atómico en la base).
-- Requiere 20261213200000_supply_scale_fuse_owner.sql (pi_supply_quota_exempt). Deshacer: 20261213200100_podcast_plan_quota.rollback.sql.
-- La app calcula el límite del plan (src/lib/billing/plans.ts, configurable por variables de entorno) y lo escribe junto con la
-- autorización (billable_minutes, quota_limit_minutes). Este disparador cuenta, con candado por cliente, los minutos ya
-- autorizados en el mes natural (UTC, igual que la cuota de Reels) y rechaza si se excede: dos autorizaciones simultáneas
-- nunca pasan juntas del límite. Cuenta exenta (Hans) → sin cuota. quota_limit_minutes NULL → escritor anterior a esta
-- versión de la app (compatibilidad durante el despliegue); la app nueva siempre lo envía.
begin;
alter table public.podcast_studio_episodes add column if not exists billable_minutes numeric;
alter table public.podcast_studio_episodes add column if not exists quota_limit_minutes integer;
do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'podcast_studio_episodes_billable_minutes_check') then
    alter table public.podcast_studio_episodes add constraint podcast_studio_episodes_billable_minutes_check
      check (billable_minutes is null or (billable_minutes > 0 and billable_minutes <= 600));
  end if;
  if not exists (select 1 from pg_constraint where conname = 'podcast_studio_episodes_quota_limit_minutes_check') then
    alter table public.podcast_studio_episodes add constraint podcast_studio_episodes_quota_limit_minutes_check
      check (quota_limit_minutes is null or quota_limit_minutes >= 0);
  end if;
end $$;

create or replace function public.podcast_studio_quota()
 returns trigger language plpgsql security definer set search_path to '' as $function$
declare used numeric; month_start timestamptz;
begin
  -- Solo la transición a «authorized» desde borrador o fallo (un reintento del mismo episodio no cuenta dos veces).
  if new.status <> 'authorized' or old.status not in ('draft', 'failed') then return new; end if;
  if public.pi_supply_quota_exempt(new.user_id) then return new; end if;
  if new.quota_limit_minutes is null then return new; end if;
  if new.billable_minutes is null then raise exception 'STUDIO_QUOTA: billable minutes missing' using errcode = 'P0001'; end if;
  perform pg_advisory_xact_lock(hashtextextended('podcast-studio-quota:' || new.user_id::text, 0));
  month_start := date_trunc('month', clock_timestamp() at time zone 'UTC') at time zone 'UTC';
  select coalesce(sum(coalesce(e.billable_minutes,
           case when e.spec->>'target_minutes' ~ '^[0-9]+(\.[0-9]+)?$' then (e.spec->>'target_minutes')::numeric end, 0)), 0)
    into used
    from public.podcast_studio_episodes e
   where e.user_id = new.user_id and e.id <> new.id and e.authorized_at >= month_start
     and e.status in ('authorized', 'generating', 'ready');
  if used + new.billable_minutes > new.quota_limit_minutes + 0.00001 then
    raise exception 'STUDIO_QUOTA: monthly minutes exceeded (used %, requested %, limit %)', used, new.billable_minutes, new.quota_limit_minutes
      using errcode = 'P0001';
  end if;
  return new;
end $function$;
revoke all on function public.podcast_studio_quota() from public, anon, authenticated;

drop trigger if exists podcast_studio_quota on public.podcast_studio_episodes;
create trigger podcast_studio_quota before update of status on public.podcast_studio_episodes
  for each row execute function public.podcast_studio_quota();

-- Lectura para la pantalla y la API (minutos usados este mes). Solo service_role.
create or replace function public.podcast_studio_minutes_used(p_user uuid)
 returns numeric language sql stable set search_path to '' as $function$
  select coalesce(sum(coalesce(e.billable_minutes,
           case when e.spec->>'target_minutes' ~ '^[0-9]+(\.[0-9]+)?$' then (e.spec->>'target_minutes')::numeric end, 0)), 0)
    from public.podcast_studio_episodes e
   where e.user_id = p_user and e.authorized_at >= date_trunc('month', clock_timestamp() at time zone 'UTC') at time zone 'UTC'
     and e.status in ('authorized', 'generating', 'ready')
$function$;
revoke all on function public.podcast_studio_minutes_used(uuid) from public, anon, authenticated;
grant execute on function public.podcast_studio_minutes_used(uuid) to service_role;
commit;
