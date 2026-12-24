-- 20261213200000_supply_scale_fuse_owner.sql — Escala de Atomivid, fases 1–3 (aprobado por Hans 2026-12-13 17:01 Cancún, «Sí, todo el plan completo»).
-- PROPUESTA de aplicación manual (contiene cuerpos con UPDATE, que scripts/apply-supabase-migration.ts detiene a propósito).
-- Deshacer: 20261213200000_supply_scale_fuse_owner.rollback.sql (restaura byte a byte los cuerpos de producción leídos el 2026-12-13, md5 en el rollback).
--
-- Qué cambia (sin tocar ninguna fila existente de pi_supply_policies):
--  1. pi_quota_exempt_users: cuentas exentas de topes/cuotas DIARIOS (semilla: Hans). NO exentas del tope por episodio (USD 50),
--     de los topes MENSUALES, del saldo verificado, de las reservas ni de la conciliación.
--  2. pi_supply_policies.fuse_daily_usd / fuse_daily_calls (NULL por defecto = comportamiento actual). Con valor, el tope diario
--     (USD y llamadas) deja de ser una cuota y pasa a ser un FUSIBLE de anomalía alto; daily_cap_usd/max_daily_calls se ignoran.
--     Los valores se activan aparte con 20261213200200_supply_fuse_values.sql (decisión de Hans).
--  3. Un solo punto de verdad para los topes diarios: pi_supply_daily_refusal(), usado por pi_submit_with_supply_core,
--     pi_internal.reserve_supply_envelope y el disparador podcast_studio_operations_cap (antes cada uno tenía su copia).
--  4. pi_studio_call_counts: la retención de concurrencia de una fila 'reserved' baja de 4 h a 30 min.
--  5. Nivel RED (pausa de trabajo nuevo) solo sin saldo libre o proveedor caído; saldo bajo / cobertura corta = YELLOW (alerta).
-- La concurrencia (max_concurrent) NO cambia aquí: la aplicación ahora ESPERA turno en vez de fallar (cola en la app).
begin;

create table if not exists public.pi_quota_exempt_users (
  user_id uuid primary key,
  reason text not null check (length(trim(reason)) > 0),
  granted_by text not null check (length(trim(granted_by)) > 0),
  created_at timestamptz not null default now()
);
alter table public.pi_quota_exempt_users enable row level security;
revoke all on table public.pi_quota_exempt_users from public, anon, authenticated;
grant select, insert, update, delete on table public.pi_quota_exempt_users to service_role;
insert into public.pi_quota_exempt_users (user_id, reason, granted_by)
values ('d2064950-7a95-4208-8dfb-d93b470d141d',
        'Dueño (Hans): sin cuotas ni topes DIARIOS; mantiene tope por episodio, topes mensuales y chequeo de saldo',
        'Hans 2026-12-13 17:01 Cancún «Sí, todo el plan completo»')
on conflict (user_id) do nothing;

alter table public.pi_supply_policies add column if not exists fuse_daily_usd numeric;
alter table public.pi_supply_policies add column if not exists fuse_daily_calls integer;
do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'pi_supply_policies_fuse_daily_usd_check') then
    alter table public.pi_supply_policies add constraint pi_supply_policies_fuse_daily_usd_check
      check (fuse_daily_usd is null or (fuse_daily_usd > 0 and fuse_daily_usd::text not in ('NaN','Infinity','-Infinity')));
  end if;
  if not exists (select 1 from pg_constraint where conname = 'pi_supply_policies_fuse_daily_calls_check') then
    alter table public.pi_supply_policies add constraint pi_supply_policies_fuse_daily_calls_check
      check (fuse_daily_calls is null or fuse_daily_calls > 0);
  end if;
end $$;
comment on column public.pi_supply_policies.fuse_daily_usd is 'Fusible diario de anomalía (USD). Con valor reemplaza a daily_cap_usd como tope diario. NULL = tope diario heredado.';
comment on column public.pi_supply_policies.fuse_daily_calls is 'Fusible diario de anomalía (llamadas). Con valor reemplaza a max_daily_calls. NULL = cuota heredada.';

-- Dueño de un proyecto del libro pi_paid_operations (formatos verificados en producción 2026-12-13). Desconocido → NULL (no exento).
create or replace function public.pi_supply_project_owner(p_project_id text)
 returns uuid language plpgsql stable set search_path to '' as $function$
declare u uuid; re constant text := '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
begin
  if p_project_id is null then return null; end if;
  if p_project_id ~ ('^(documentary|studio-script|audio|audio-script):' || re || '(:|$)') then return split_part(p_project_id, ':', 2)::uuid; end if;
  if p_project_id ~ ('^podcast-' || re || '$') then
    select e.user_id into u from public.podcast_episodes e where e.id = substring(p_project_id from 9)::uuid; return u; end if;
  if p_project_id ~ ('^' || re || '$') then
    select v.user_id into u from public.video_requests v where v.id = p_project_id::uuid; return u; end if;
  return null;
end $function$;

create or replace function public.pi_supply_quota_exempt(p_user uuid)
 returns boolean language sql stable set search_path to '' as $function$
  select p_user is not null and exists (select 1 from public.pi_quota_exempt_users x where x.user_id = p_user)
$function$;

-- Único punto de verdad de los topes DIARIOS (USD y llamadas). Devuelve el motivo de rechazo o NULL.
--  * exenta → NULL (sin topes diarios). * fuse_* configurado → fusible de anomalía. * si no → tope/cuota heredados.
-- Misma forma que antes: gasto_del_día + lo_nuevo > tope ; llamadas_de_hoy + nuevas > máximo.
create or replace function public.pi_supply_daily_refusal(p_provider text, p_exempt boolean, p_spend_today numeric, p_add_usd numeric,
  p_calls_today integer, p_add_calls integer, p_global boolean default false)
 returns text language plpgsql stable set search_path to '' as $function$
declare p public.pi_supply_policies%rowtype;
begin
  if coalesce(p_exempt, false) then return null; end if;
  select * into p from public.pi_supply_policies where provider = p_provider;
  if not found then return case when p_global then 'funded global budget unconfigured' else 'supplier unconfigured' end; end if;
  if p_spend_today is null then return 'spend unavailable'; end if;
  if p.fuse_daily_usd is not null then
    if p_spend_today + coalesce(p_add_usd, 0) > p.fuse_daily_usd then
      return case when p_global then 'global daily anomaly fuse' else 'daily anomaly fuse' end; end if;
  elsif p_spend_today + coalesce(p_add_usd, 0) > p.daily_cap_usd then
    return case when p_global then 'global funded spend ceiling' else 'provider funded spend ceiling' end;
  end if;
  if not p_global and p_add_calls is not null then
    if p_calls_today is null then return 'daily request quota unavailable'; end if;
    if p_calls_today + p_add_calls > coalesce(p.fuse_daily_calls, p.max_daily_calls) then
      return case when p.fuse_daily_calls is not null then 'daily anomaly fuse' else 'daily request quota' end; end if;
  end if;
  return null;
end $function$;

revoke all on function public.pi_supply_project_owner(text) from public, anon, authenticated;
revoke all on function public.pi_supply_quota_exempt(uuid) from public, anon, authenticated;
revoke all on function public.pi_supply_daily_refusal(text, boolean, numeric, numeric, integer, integer, boolean) from public, anon, authenticated;
grant execute on function public.pi_supply_project_owner(text) to service_role;
grant execute on function public.pi_supply_quota_exempt(uuid) to service_role;
grant execute on function public.pi_supply_daily_refusal(text, boolean, numeric, numeric, integer, integer, boolean) to service_role;

-- Funciones existentes (cuerpo de producción 2026-12-13 + cambios marcados «20261213 escala»):
CREATE OR REPLACE FUNCTION public.pi_studio_call_counts(p_provider text, p_day_start timestamp with time zone, p_exclude_key text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE sql
 STABLE
 SET search_path TO ''
AS $function$
  -- 20261213 escala: la retención de concurrencia de una fila 'reserved' sin actividad baja de 4 h a 30 min (la llamada más
  -- larga del estudio, un clip de HeyGen, sondea hasta 10 min). Sigue contando como gasto hasta conciliarse.
  -- Audit E6 (#200): a 'reserved' row untouched for longer than any studio runner can live (podcast-video.yml job
  -- timeout 200 min → 4 h) has no call in flight; it stops holding a concurrency slot. It still counts as possibly
  -- charged in every spend total (cap trigger, pi_supply_spend) until mark-failed turns it 'uncertain'.
  select jsonb_build_object('active', count(*) filter (where s.state = 'reserved' and greatest(s.created_at, s.updated_at) > clock_timestamp() - interval '30 minutes'),
    'today', count(*) filter (where s.created_at >= p_day_start))
  from public.podcast_studio_operations s where s.provider = p_provider and s.key is distinct from p_exclude_key
$function$;

CREATE OR REPLACE FUNCTION public.pi_supply_state_without_jobs(p_provider text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare
 p public.pi_supply_policies%rowtype;
 s public.pi_capacity_snapshots%rowtype;
 held numeric := 0; free_units numeric; ratio numeric; daily_units numeric; coverage numeric;
 level text; daily_spend numeric; monthly_spend numeric; active_calls integer; today_calls integer;
 day_start timestamptz; month_start timestamptz;
begin
 select * into p from public.pi_supply_policies where provider=p_provider;
 if not found or not p.enabled or p.baseline <= 0 or p.unit_cost_usd <= 0
   or p.max_concurrent <= 0 or p.max_daily_calls <= 0 or p.daily_cap_usd <= 0 or p.monthly_cap_usd <= 0
   or length(trim(p.evidence))=0 then
   return jsonb_build_object('provider',p_provider,'level','UNKNOWN','reason','policy unconfigured');
 end if;
 select * into s from public.pi_capacity_snapshots where provider=p_provider and unit=p.unit order by checked_at desc limit 1;
 if not found or s.available is null or s.available < 0 or s.reliability not in ('provider_api','manual_entry')
   or not public.pi_supply_balance_is_fresh(s.reliability, s.checked_at, clock_timestamp()) then
   return jsonb_build_object('provider',p_provider,'level','UNKNOWN','reason','balance unverified or stale');
 end if;
 day_start := date_trunc('day',clock_timestamp() at time zone p.timezone) at time zone p.timezone;
 month_start := date_trunc('month',clock_timestamp() at time zone p.timezone) at time zone p.timezone;
 select coalesce(sum(case when status='COMMITTED' and p.unit='usd' then coalesce(committed_usd,reserved_usd)
   else coalesce(capacity_units,reserved_usd/p.unit_cost_usd) end),0) into held
 from public.pi_paid_operations where provider=p_provider and method <> 'capacity_hold' and
 (status in ('SUBMITTED','PROVIDER_JOB_RECORDED','RECONCILIATION_REQUIRED')
  or (status='COMMITTED' and updated_at >= s.checked_at)
  or (status='REFUNDED' and not supply_reconciled));
 select coalesce(sum(greatest(reserved_usd,coalesce(committed_usd,0))),0) into daily_spend
 from public.pi_paid_operations where provider=p_provider and method <> 'capacity_hold' and created_at >= day_start
 and (status not in ('RESERVED','REFUNDED') or (status='REFUNDED' and not supply_reconciled));
 select coalesce(sum(greatest(reserved_usd,coalesce(committed_usd,0))),0) into monthly_spend
 from public.pi_paid_operations where provider=p_provider and method <> 'capacity_hold' and created_at >= month_start
 and (status not in ('RESERVED','REFUNDED') or (status='REFUNDED' and not supply_reconciled));
 select count(*) into active_calls from public.pi_paid_operations o where provider=p_provider
 and method <> 'capacity_hold' and status in ('SUBMITTED','PROVIDER_JOB_RECORDED','RECONCILIATION_REQUIRED')
 -- Synchronous script execution has ended when its owning request failed.
 -- Billing remains uncertain: keep the ledger row, held amount and same-project
 -- reconciliation gate. Only release its concurrency slot after a one-hour grace.
 and not (o.status='RECONCILIATION_REQUIRED' and o.provider='anthropic'
   and o.method='generate_script' and o.provider_job_id is null
   and o.updated_at < clock_timestamp()-interval '1 hour'
   and exists(select 1 from public.video_requests v where v.id::text=o.project_id and v.status='failed'))
 -- A synchronous podcast image request has no provider job to poll. After
 -- its caller has stopped and the one-hour grace has elapsed, it must not
 -- occupy a worker slot forever. Financial holds and same-project replay
 -- protection remain unchanged, including RECONCILIATION_REQUIRED.
 and not (o.status='RECONCILIATION_REQUIRED' and o.provider='openai'
   and o.method='generate_image' and o.provider_job_id is null
   and o.updated_at < clock_timestamp()-interval '1 hour'
   and exists(select 1 from public.podcast_episodes e
     where 'podcast-'||e.id::text=o.project_id
       and e.status in ('draft','ready','failed') and e.run_token is null
       and e.video_status in ('none','ready','failed','blocked') and e.video_run_token is null))
 and not (o.status='RECONCILIATION_REQUIRED' and o.provider='openai'
   and o.method='visual_relevance_review' and o.provider_job_id is null
   and exists(select 1 from public.video_requests v where v.id::text=o.project_id and v.status='completed'));
 select count(*) into today_calls from public.pi_paid_operations where provider=p_provider
 and method <> 'capacity_hold' and created_at >= day_start and status <> 'RESERVED'
 and not (status='REFUNDED' and supply_reconciled and committed_usd=0 and provider_job_id is null
          and result_ref like 'cancelled-before-submission:%');
 select greatest(p.daily_forecast,coalesce(max(day_units),0)) into daily_units from (
  select sum(coalesce(capacity_units,reserved_usd/p.unit_cost_usd)) day_units
  from public.pi_paid_operations where provider=p_provider and method <> 'capacity_hold'
  and status not in ('RESERVED','REFUNDED') and created_at >= clock_timestamp()-interval '7 days'
  group by (created_at at time zone p.timezone)::date
 ) usage;
 free_units:=greatest(0,s.available-held); ratio:=free_units/p.baseline;
 coverage:=case when daily_units>0 then free_units/daily_units*24 else null end;
 -- 20261213 escala: RED solo sin saldo libre o proveedor caído (ver pi_supply_state_pre_studio).
 level:=case when s.health='DOWN' or free_units<=0 then 'RED'
  when s.health <> 'OK' or ratio<=.3 or coverage<=72 then 'YELLOW' else 'GREEN' end;
 return jsonb_build_object('provider',p_provider,'level',level,'free',free_units,'held',held,'baseline',p.baseline,
  'remainingRatio',ratio,'coverageHours',coverage,'dailySpend',daily_spend,'monthlySpend',monthly_spend,
  'activeCalls',active_calls,'todayCalls',today_calls,'unit',p.unit,'checkedAt',s.checked_at,'reason',level);
end $function$;

CREATE OR REPLACE FUNCTION public.pi_supply_state_pre_studio(p_provider text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare state jsonb; p public.pi_supply_policies%rowtype; remaining numeric; cash numeric; free_units numeric; daily numeric; coverage numeric; ratio numeric; level text;
begin
 state:=public.pi_supply_state_without_jobs(p_provider);
 if state->>'level'='UNKNOWN' then return state; end if;
 select * into p from public.pi_supply_policies where provider=p_provider;
 select coalesce(sum(reserved_units-consumed_units),0),coalesce(sum(reserved_usd-consumed_usd),0) into remaining,cash
 from public.pi_supply_job_reservations where provider=p_provider and status='OPEN';
 -- Legacy holds remain protected until explicitly reconciled or reflected in a newer balance.
 select remaining+coalesce(sum(substring(result_ref from 7)::numeric),0) into remaining
 from public.pi_paid_operations where provider=p_provider and method='capacity_hold' and result_ref ~ '^units:[0-9]+(\.[0-9]+)?$'
 and (status='RESERVED' or (status='COMMITTED' and updated_at >= (state->>'checkedAt')::timestamptz));
 free_units:=greatest(0,(state->>'free')::numeric-remaining);
 ratio:=free_units/p.baseline;
 daily:=case when (state->>'coverageHours')::numeric>0 then (state->>'free')::numeric/(state->>'coverageHours')::numeric*24 else p.daily_forecast end;
 daily:=greatest(daily,p.daily_forecast,remaining);
 coverage:=case when daily>0 then free_units/daily*24 else null end;
 -- 20261213 escala: RED (pausa trabajo nuevo) solo sin saldo libre o proveedor caído; el saldo bajo/cobertura corta es YELLOW
 -- (alerta). La admisión sigue exigiendo unidades <= saldo libre en cada llamada y en la verificación previa.
 level:=case when state->>'level'='RED' or free_units<=0 then 'RED'
 when state->>'level'='YELLOW' or ratio<=.3 or coverage<=72 then 'YELLOW' else 'GREEN' end;
 return state||jsonb_build_object('level',level,'reason',level,'free',free_units,'unreserved',(state->>'free')::numeric-remaining,'held',(state->>'held')::numeric+remaining,
 'remainingRatio',ratio,'coverageHours',coverage,'dailySpend',(state->>'dailySpend')::numeric+cash,'monthlySpend',(state->>'monthlySpend')::numeric+cash);
end $function$;

CREATE OR REPLACE FUNCTION public.pi_submit_with_supply_core(p_key text, p_units numeric DEFAULT NULL::numeric)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare o public.pi_paid_operations%rowtype; p public.pi_supply_policies%rowtype; g public.pi_supply_policies%rowtype;
 r public.pi_supply_job_reservations%rowtype; state jsonb; units numeric; own_units numeric:=0; own_usd numeric:=0; rid text;
 day_start timestamptz; month_start timestamptz; free_spend numeric; exempt boolean; refusal text;
begin
 select * into g from public.pi_supply_policies where provider='__global__' for update;
 if not found or not g.enabled or g.daily_cap_usd<=0 or g.monthly_cap_usd<=0 or length(trim(g.evidence))=0 then
 return jsonb_build_object('submitted',false,'reason','funded global budget unconfigured'); end if;
 select * into o from public.pi_paid_operations where idempotency_key=p_key;
 if not found or o.status<>'RESERVED' then return jsonb_build_object('submitted',false,'reason','already_claimed'); end if;
 -- 20261213 escala: la cuenta exenta (pi_quota_exempt_users) no tiene topes/cuotas DIARIOS; mensuales, saldo y envelope siguen.
 exempt:=public.pi_supply_quota_exempt(public.pi_supply_project_owner(o.project_id));
 if exists(select 1 from public.pi_paid_operations where project_id=o.project_id and provider=o.provider
 and idempotency_key<>p_key and (status='RECONCILIATION_REQUIRED' or (o.provider='anthropic' and status='SUBMITTED'))) then
 return jsonb_build_object('submitted',false,'reason','previous consumption requires reconciliation'); end if;
 select * into p from public.pi_supply_policies where provider=o.provider for update;
 state:=public.pi_supply_state(o.provider);
 if state->>'level'='UNKNOWN' then return jsonb_build_object('submitted',false,'reason',state->>'reason'); end if;
 select * into r from public.pi_supply_job_reservations where project_id=o.project_id and provider=o.provider and status='OPEN' order by render_attempt desc limit 1 for update;
 if found then rid:=r.id; own_units:=r.reserved_units-r.consumed_units; own_usd:=r.reserved_usd-r.consumed_usd; end if;
 if state->>'level'='RED' and rid is null then return jsonb_build_object('submitted',false,'reason','new work paused'); end if;
 if (select health from public.pi_capacity_snapshots where provider=o.provider and unit=p.unit order by checked_at desc limit 1)='DOWN' then
 return jsonb_build_object('submitted',false,'reason','supplier unavailable'); end if;
 units:=coalesce(p_units,o.capacity_units,o.reserved_usd/p.unit_cost_usd);
 if units is null or units<0 or units='NaN'::numeric or (o.reserved_usd>0 and units<=0)
 or units>coalesce((state->>'unreserved')::numeric,(state->>'free')::numeric)+own_units then return jsonb_build_object('submitted',false,'reason','insufficient unreserved balance'); end if;
 if rid is not null and (units>own_units or o.reserved_usd>own_usd) then return jsonb_build_object('submitted',false,'reason','job envelope exhausted'); end if;
 if (state->>'activeCalls')::integer>=p.max_concurrent then return jsonb_build_object('submitted',false,'reason','concurrency'); end if;
 day_start:=date_trunc('day',clock_timestamp() at time zone p.timezone) at time zone p.timezone;
 month_start:=date_trunc('month',clock_timestamp() at time zone p.timezone) at time zone p.timezone;
 refusal:=public.pi_supply_daily_refusal(p.provider,exempt,public.pi_supply_spend(p.provider,day_start),(case when rid is null then o.reserved_usd else 0 end),(state->>'todayCalls')::integer,1);
 if refusal is not null then return jsonb_build_object('submitted',false,'reason',refusal); end if;
 if public.pi_supply_spend(p.provider,month_start)+(case when rid is null then o.reserved_usd else 0 end)>p.monthly_cap_usd then
 return jsonb_build_object('submitted',false,'reason','provider funded spend ceiling'); end if;
 day_start:=date_trunc('day',clock_timestamp() at time zone g.timezone) at time zone g.timezone;
 month_start:=date_trunc('month',clock_timestamp() at time zone g.timezone) at time zone g.timezone;
 refusal:=public.pi_supply_daily_refusal('__global__',exempt,public.pi_supply_spend(null,day_start),(case when rid is null then o.reserved_usd else 0 end),null,null,true);
 if refusal is not null then return jsonb_build_object('submitted',false,'reason',refusal); end if;
 if public.pi_supply_spend(null,month_start)+(case when rid is null then o.reserved_usd else 0 end)>g.monthly_cap_usd then
 return jsonb_build_object('submitted',false,'reason','global funded spend ceiling'); end if;
 select coalesce(sum(greatest(reserved_usd,coalesce(committed_usd,0))),0) into free_spend from public.pi_paid_operations
 where supply_pool='free' and method<>'capacity_hold' and created_at>=day_start and status<>'RESERVED';
 if o.supply_pool='free' and (g.free_daily_cap_usd<=0 or free_spend+o.reserved_usd>g.free_daily_cap_usd or state->>'level'<>'GREEN') then
 return jsonb_build_object('submitted',false,'reason','free pool closed'); end if;
 update public.pi_paid_operations set status='SUBMITTED',capacity_units=units,supply_job_key=rid,updated_at=clock_timestamp()
 where idempotency_key=p_key and status='RESERVED';
 if not found then return jsonb_build_object('submitted',false,'reason','already_claimed'); end if;
 if rid is not null then update public.pi_supply_job_reservations set consumed_units=consumed_units+units,
 consumed_usd=consumed_usd+o.reserved_usd,updated_at=clock_timestamp() where id=rid; end if;
 return jsonb_build_object('submitted',true,'reason','admitted');
end $function$;

CREATE OR REPLACE FUNCTION pi_internal.reserve_supply_envelope(p_project_id text, p_attempt integer, p_demands jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare g public.pi_supply_policies%rowtype; p public.pi_supply_policies%rowtype; r public.pi_supply_job_reservations%rowtype;
  d jsonb; state jsonb; units numeric; usd numeric; total_usd numeric:=0;
 day_start timestamptz; month_start timestamptz; result jsonb:='[]'::jsonb; rid text; exempt boolean; refusal text;
begin
 select * into g from public.pi_supply_policies where provider='__global__' for update;
 if not found or not g.enabled or g.daily_cap_usd<=0 or g.monthly_cap_usd<=0 or length(trim(g.evidence))=0 then
 return jsonb_build_object('reserved',false,'reason','funded global budget unconfigured'); end if;
 if jsonb_typeof(p_demands)<>'array' or jsonb_array_length(p_demands)>12 then raise exception 'invalid demand list'; end if;
 if p_attempt<1 or length(p_project_id)<1 then raise exception 'invalid envelope identity'; end if;
 if (select count(*)<>count(distinct value->>'provider') from jsonb_array_elements(p_demands)) then raise exception 'duplicate demand'; end if;
 exempt:=public.pi_supply_quota_exempt(public.pi_supply_project_owner(p_project_id));
 -- Validate ALL suppliers and cash before inserting ANY reservation.
 for d in select value from jsonb_array_elements(p_demands) order by value->>'provider' loop
  select * into p from public.pi_supply_policies where provider=d->>'provider' for update;
  if not found then return jsonb_build_object('reserved',false,'reason','supplier unconfigured','provider',d->>'provider'); end if;
  usd:=(d->>'usd')::numeric;
  units:=case when d->>'unit'='character' and p.unit='character' then (d->>'units')::numeric
   when d->>'unit'='usd' and p.unit='usd' then usd
   when d->>'unit'='usd' and p.unit='credit' and p.unit_cost_usd>0 then usd/p.unit_cost_usd else null end;
  if usd is null or usd<=0 or usd='NaN'::numeric or units is null or units<=0 or units='NaN'::numeric then raise exception 'invalid demand'; end if;
  select * into r from public.pi_supply_job_reservations where project_id=p_project_id and render_attempt=p_attempt and provider=p.provider;
  if found then
   if r.status<>'OPEN' or r.reserved_units<units or r.reserved_usd<usd then
    return jsonb_build_object('reserved',false,'reason','job envelope changed','provider',p.provider); end if;
   continue;
  end if;
  state:=public.pi_supply_state(p.provider);
  if state->>'level' in ('RED','UNKNOWN') or units>(state->>'free')::numeric then
   return jsonb_build_object('reserved',false,'reason','supplier balance unavailable','provider',p.provider); end if;
  day_start:=date_trunc('day',clock_timestamp() at time zone p.timezone) at time zone p.timezone;
  month_start:=date_trunc('month',clock_timestamp() at time zone p.timezone) at time zone p.timezone;
  refusal:=public.pi_supply_daily_refusal(p.provider,exempt,public.pi_supply_spend(p.provider,day_start),usd,null,null);
  if refusal is not null then return jsonb_build_object('reserved',false,'reason',refusal,'provider',p.provider); end if;
  if public.pi_supply_spend(p.provider,month_start)+usd>p.monthly_cap_usd then
   return jsonb_build_object('reserved',false,'reason','provider funded spend ceiling','provider',p.provider); end if;
  total_usd:=total_usd+usd;
 end loop;
 day_start:=date_trunc('day',clock_timestamp() at time zone g.timezone) at time zone g.timezone;
 month_start:=date_trunc('month',clock_timestamp() at time zone g.timezone) at time zone g.timezone;
 refusal:=public.pi_supply_daily_refusal('__global__',exempt,public.pi_supply_spend(null,day_start),total_usd,null,null,true);
 if refusal is not null then return jsonb_build_object('reserved',false,'reason',refusal); end if;
 if public.pi_supply_spend(null,month_start)+total_usd>g.monthly_cap_usd then
 return jsonb_build_object('reserved',false,'reason','global funded spend ceiling'); end if;
 for d in select value from jsonb_array_elements(p_demands) order by value->>'provider' loop
  select * into p from public.pi_supply_policies where provider=d->>'provider';
  usd:=(d->>'usd')::numeric; units:=case when p.unit='character' then (d->>'units')::numeric when p.unit='usd' then usd else usd/p.unit_cost_usd end;
  rid:='job:'||p_project_id||':'||p_attempt||':'||p.provider;
  insert into public.pi_supply_job_reservations(id,project_id,render_attempt,provider,reserved_units,reserved_usd)
  values(rid,p_project_id,p_attempt,p.provider,units,usd) on conflict(project_id,render_attempt,provider) do nothing;
  result:=result||jsonb_build_array(jsonb_build_object('key',rid,'provider',p.provider,'units',units));
 end loop;
 return jsonb_build_object('reserved',true,'holds',result);
end $function$;

CREATE OR REPLACE FUNCTION public.podcast_studio_operations_cap()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare e public.podcast_studio_episodes%rowtype; used numeric; prev numeric; g public.pi_supply_policies%rowtype; p public.pi_supply_policies%rowtype; st jsonb; c jsonb;
  exempt boolean; refusal text; g_day timestamptz; p_day timestamptz;
begin
  if new.state <> 'reserved' then return new; end if;
  if tg_op = 'UPDATE' and old.state = 'reserved' and old.reserved_usd >= new.reserved_usd then return new; end if;
  select * into e from public.podcast_studio_episodes where id = new.episode_id for update;
  if not found then raise exception 'STUDIO_CAP: episode missing'; end if;
  if e.user_id <> new.user_id then raise exception 'STUDIO_CAP: owner mismatch'; end if;
  if e.status not in ('authorized','generating') or e.authorized_usd is null then raise exception 'STUDIO_CAP: episode not authorized'; end if;
  select coalesce(sum(case when o.state = 'settled' then coalesce(o.actual_usd, o.reserved_usd) when o.state in ('reserved','uncertain') then o.reserved_usd else 0 end), 0)
    into used from public.podcast_studio_operations o where o.episode_id = new.episode_id and o.key <> new.key;
  if used + new.reserved_usd > least(e.authorized_usd, 50) + 0.00001 then
    raise exception 'STUDIO_CAP: authorization exceeded (used %, requested %, cap %)', used, new.reserved_usd, least(e.authorized_usd, 50); end if;
  -- Platform caps (audit #200 P1-2): the same daily/monthly ceilings pi_submit_with_supply applies, per provider (when the
  -- provider has a policy) and global (required, fail closed). pi_supply_spend already includes the studio ledger, minus
  -- this row's previous amount when it is being re-reserved.
  prev := case when tg_op = 'UPDATE' and old.state in ('reserved','uncertain') then old.reserved_usd else 0 end;
  select * into g from public.pi_supply_policies where provider = '__global__' for update;
  if not found or not g.enabled then raise exception 'STUDIO_CAP: global supply policy unavailable'; end if;
  -- 20261213 escala: tope DIARIO global = fusible de anomalía si fuse_daily_usd está configurado; la cuenta exenta no tiene
  -- topes diarios. El tope MENSUAL y el tope por episodio aplican a todos.
  exempt := public.pi_supply_quota_exempt(new.user_id);
  g_day := date_trunc('day', clock_timestamp() at time zone g.timezone) at time zone g.timezone;
  refusal := public.pi_supply_daily_refusal('__global__', exempt, public.pi_supply_spend(null, g_day) - prev, new.reserved_usd, null, null, true);
  if refusal is not null then raise exception 'STUDIO_CAP: %', refusal; end if;
  if public.pi_supply_spend(null, date_trunc('month', clock_timestamp() at time zone g.timezone) at time zone g.timezone) - prev + new.reserved_usd > g.monthly_cap_usd then
    raise exception 'STUDIO_CAP: global funded spend ceiling'; end if;
  select * into p from public.pi_supply_policies where provider = new.provider for update;
  if found then
    if not p.enabled then raise exception 'STUDIO_CAP: provider % disabled', new.provider; end if;
    p_day := date_trunc('day', clock_timestamp() at time zone p.timezone) at time zone p.timezone;
    if public.pi_supply_spend(p.provider, date_trunc('month', clock_timestamp() at time zone p.timezone) at time zone p.timezone) - prev + new.reserved_usd > p.monthly_cap_usd then
      raise exception 'STUDIO_CAP: provider funded spend ceiling (%)', p.provider; end if;
    -- Same concurrency / daily-call limits pi_submit_with_supply applies (platform calls + other studio calls, not this key).
    st := public.pi_supply_state_pre_studio(p.provider);
    c := public.pi_studio_call_counts(p.provider, date_trunc('day', clock_timestamp() at time zone p.timezone) at time zone p.timezone, new.key);
    if coalesce((st->>'activeCalls')::integer, 0) + (c->>'active')::integer >= p.max_concurrent then raise exception 'STUDIO_CAP: concurrency (%)', p.provider; end if;
    -- Topes diarios (USD y llamadas) del proveedor: fusible de anomalía o tope heredado; exenta → sin topes diarios.
    refusal := public.pi_supply_daily_refusal(p.provider, exempt, public.pi_supply_spend(p.provider, p_day) - prev, new.reserved_usd,
      coalesce((st->>'todayCalls')::integer, 0) + (c->>'today')::integer, 1);
    if refusal is not null then raise exception 'STUDIO_CAP: % (%)', refusal, p.provider; end if;
  end if;
  return new;
end $function$;

commit;
