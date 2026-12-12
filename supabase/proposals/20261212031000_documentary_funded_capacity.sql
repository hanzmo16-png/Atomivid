-- Prepared only. Do not apply without the owner's migration authorization and exact-SHA gates.
BEGIN;
DO $guard$ BEGIN
 IF md5(pg_get_functiondef('public.pi_submit_with_supply_core(text,numeric)'::regprocedure)) <> '97aeba022fb4f71641915fb7f51e1ebb'
 OR md5(pg_get_functiondef('pi_internal.reserve_supply_envelope(text,integer,jsonb)'::regprocedure)) <> 'a0c4c85cdad26d680c692c259315e582'
 OR md5(pg_get_functiondef('public.podcast_studio_operations_cap()'::regprocedure)) <> 'de755ed30235d5a713b360133c00f8f5' THEN
  RAISE EXCEPTION 'DOCUMENTARY_SUPPLY_BASELINE_CHANGED';
 END IF;
END $guard$;
CREATE OR REPLACE FUNCTION pi_internal.funded_documentary_calls(p_provider text,p_start timestamptz)
RETURNS integer LANGUAGE sql VOLATILE SET search_path='' AS $quota$
 SELECT count(*)::integer FROM public.pi_paid_operations o
 JOIN public.pi_supply_job_reservations r ON r.id=o.supply_job_key
 WHERE p_provider='anthropic' AND o.provider=p_provider AND r.provider=o.provider
 AND o.method='generate_script' AND r.project_id=o.project_id
 AND o.project_id ~ '^documentary:[0-9a-f-]{36}:[0-9a-f]{16}$'
 AND o.created_at>=p_start AND o.status<>'RESERVED';
$quota$;
REVOKE ALL ON FUNCTION pi_internal.funded_documentary_calls(text,timestamptz) FROM PUBLIC,anon,authenticated;

CREATE OR REPLACE FUNCTION public.pi_reserve_documentary_supply(p_job_id uuid,p_project_id text,p_usd numeric)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $fn$
DECLARE j public.documentary_script_jobs%rowtype;
BEGIN
 PERFORM 1 FROM public.pi_supply_policies WHERE provider='__global__' FOR UPDATE;
 SELECT * INTO j FROM public.documentary_script_jobs WHERE id=p_job_id FOR UPDATE;
 IF NOT FOUND OR j.status NOT IN ('queued','running','failed') THEN
  RETURN jsonb_build_object('reserved',false,'reason','documentary state changed');
 END IF;
 IF p_project_id IS NULL OR p_project_id !~ ('^documentary:'||j.user_id::text||':[0-9a-f]{16}$')
 OR p_usd IS NULL OR p_usd::text IN ('NaN','Infinity','-Infinity') OR p_usd<=0 OR p_usd>20 THEN
  RETURN jsonb_build_object('reserved',false,'reason','invalid documentary envelope');
 END IF;
 RETURN pi_internal.reserve_supply_envelope(p_project_id,1,jsonb_build_array(
  jsonb_build_object('provider','anthropic','unit','usd','units',p_usd,'usd',p_usd)));
END $fn$;
REVOKE ALL ON FUNCTION public.pi_reserve_documentary_supply(uuid,text,numeric) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.pi_reserve_documentary_supply(uuid,text,numeric) TO service_role;

CREATE OR REPLACE FUNCTION public.pi_release_documentary_supply(p_job_id uuid,p_project_id text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $fn$
DECLARE j public.documentary_script_jobs%rowtype;
BEGIN
 PERFORM 1 FROM public.pi_supply_policies WHERE provider='__global__' FOR UPDATE;
 SELECT * INTO j FROM public.documentary_script_jobs WHERE id=p_job_id FOR UPDATE;
 IF NOT FOUND OR j.status<>'completed' OR p_project_id IS NULL
 OR p_project_id !~ ('^documentary:'||j.user_id::text||':[0-9a-f]{16}$') THEN
  RAISE EXCEPTION 'documentary release state changed';
 END IF;
 UPDATE public.pi_supply_job_reservations SET status='RELEASED',updated_at=clock_timestamp()
 WHERE project_id=p_project_id AND provider='anthropic' AND render_attempt=1 AND status='OPEN';
END $fn$;
REVOKE ALL ON FUNCTION public.pi_release_documentary_supply(uuid,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.pi_release_documentary_supply(uuid,text) TO service_role;

CREATE OR REPLACE FUNCTION public.pi_submit_with_supply_core(p_key text, p_units numeric DEFAULT NULL::numeric)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare o public.pi_paid_operations%rowtype; p public.pi_supply_policies%rowtype; g public.pi_supply_policies%rowtype;
 r public.pi_supply_job_reservations%rowtype; state jsonb; units numeric; own_units numeric:=0; own_usd numeric:=0; rid text;
 day_start timestamptz; month_start timestamptz; free_spend numeric;
begin
 select * into g from public.pi_supply_policies where provider='__global__' for update;
 if not found or not g.enabled or g.daily_cap_usd<=0 or g.monthly_cap_usd<=0 or length(trim(g.evidence))=0 then
 return jsonb_build_object('submitted',false,'reason','funded global budget unconfigured'); end if;
 select * into o from public.pi_paid_operations where idempotency_key=p_key;
 if not found or o.status<>'RESERVED' then return jsonb_build_object('submitted',false,'reason','already_claimed'); end if;
 if exists(select 1 from public.pi_paid_operations where project_id=o.project_id and provider=o.provider
 and idempotency_key<>p_key and (status='RECONCILIATION_REQUIRED' or (o.provider='anthropic' and status='SUBMITTED'))) then
 return jsonb_build_object('submitted',false,'reason','previous consumption requires reconciliation'); end if;
 select * into p from public.pi_supply_policies where provider=o.provider for update;
 state:=public.pi_supply_state(o.provider);
 if state->>'level'='UNKNOWN' then return jsonb_build_object('submitted',false,'reason',state->>'reason'); end if;
 select * into r from public.pi_supply_job_reservations where project_id=o.project_id and provider=o.provider and status='OPEN' order by render_attempt desc limit 1 for update;
 if found then rid:=r.id; own_units:=r.reserved_units-r.consumed_units; own_usd:=r.reserved_usd-r.consumed_usd; end if;
 if o.provider='anthropic' and o.method='generate_script' and o.project_id ~ '^documentary:[0-9a-f-]{36}:[0-9a-f]{16}$' and rid is null then
 return jsonb_build_object('submitted',false,'reason','documentary envelope unavailable'); end if;
 if state->>'level'='RED' and rid is null then return jsonb_build_object('submitted',false,'reason','new work paused'); end if;
 if (select health from public.pi_capacity_snapshots where provider=o.provider and unit=p.unit order by checked_at desc limit 1)='DOWN' then
 return jsonb_build_object('submitted',false,'reason','supplier unavailable'); end if;
 units:=coalesce(p_units,o.capacity_units,o.reserved_usd/p.unit_cost_usd);
 if units is null or units<0 or units='NaN'::numeric or (o.reserved_usd>0 and units<=0)
 or units>coalesce((state->>'unreserved')::numeric,(state->>'free')::numeric)+own_units then return jsonb_build_object('submitted',false,'reason','insufficient unreserved balance'); end if;
 if rid is not null and (units>own_units or o.reserved_usd>own_usd) then return jsonb_build_object('submitted',false,'reason','job envelope exhausted'); end if;
 if (state->>'activeCalls')::integer>=p.max_concurrent then return jsonb_build_object('submitted',false,'reason','concurrency'); end if;
 -- A funded documentary envelope replaces the arbitrary account-wide call count.
 -- Monetary/global ceilings, reconciliation, availability, per-call CAS and concurrency remain below/above intact.
 if greatest(0,(state->>'todayCalls')::integer - pi_internal.funded_documentary_calls(o.provider,
       date_trunc('day',clock_timestamp() at time zone p.timezone) at time zone p.timezone))>=p.max_daily_calls
 and not (o.provider='anthropic' and o.method='generate_script' and rid is not null
          and o.project_id ~ '^documentary:[0-9a-f-]{36}:[0-9a-f]{16}$') then
 return jsonb_build_object('submitted',false,'reason','daily request quota'); end if;
 day_start:=date_trunc('day',clock_timestamp() at time zone p.timezone) at time zone p.timezone;
 month_start:=date_trunc('month',clock_timestamp() at time zone p.timezone) at time zone p.timezone;
 if public.pi_supply_spend(p.provider,day_start)+(case when rid is null then o.reserved_usd else 0 end)>p.daily_cap_usd
 or public.pi_supply_spend(p.provider,month_start)+(case when rid is null then o.reserved_usd else 0 end)>p.monthly_cap_usd then
 return jsonb_build_object('submitted',false,'reason','provider funded spend ceiling'); end if;
 day_start:=date_trunc('day',clock_timestamp() at time zone g.timezone) at time zone g.timezone;
 month_start:=date_trunc('month',clock_timestamp() at time zone g.timezone) at time zone g.timezone;
 if public.pi_supply_spend(null,day_start)+(case when rid is null then o.reserved_usd else 0 end)>g.daily_cap_usd
 or public.pi_supply_spend(null,month_start)+(case when rid is null then o.reserved_usd else 0 end)>g.monthly_cap_usd then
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
-- Funded documentary calls must not consume the unchanged legacy quota of other studios.
-- Only this call-counter term changes; all studio monetary/owner/concurrency guards remain exact.
CREATE OR REPLACE FUNCTION public.podcast_studio_operations_cap()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare e public.podcast_studio_episodes%rowtype; used numeric; prev numeric; g public.pi_supply_policies%rowtype; p public.pi_supply_policies%rowtype; st jsonb; c jsonb;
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
  if public.pi_supply_spend(null, date_trunc('day', clock_timestamp() at time zone g.timezone) at time zone g.timezone) - prev + new.reserved_usd > g.daily_cap_usd
     or public.pi_supply_spend(null, date_trunc('month', clock_timestamp() at time zone g.timezone) at time zone g.timezone) - prev + new.reserved_usd > g.monthly_cap_usd then
    raise exception 'STUDIO_CAP: global funded spend ceiling'; end if;
  select * into p from public.pi_supply_policies where provider = new.provider for update;
  if found then
    if not p.enabled then raise exception 'STUDIO_CAP: provider % disabled', new.provider; end if;
    if public.pi_supply_spend(p.provider, date_trunc('day', clock_timestamp() at time zone p.timezone) at time zone p.timezone) - prev + new.reserved_usd > p.daily_cap_usd
       or public.pi_supply_spend(p.provider, date_trunc('month', clock_timestamp() at time zone p.timezone) at time zone p.timezone) - prev + new.reserved_usd > p.monthly_cap_usd then
      raise exception 'STUDIO_CAP: provider funded spend ceiling (%)', p.provider; end if;
    -- Same concurrency / daily-call limits pi_submit_with_supply applies (platform calls + other studio calls, not this key).
    st := public.pi_supply_state_pre_studio(p.provider);
    c := public.pi_studio_call_counts(p.provider, date_trunc('day', clock_timestamp() at time zone p.timezone) at time zone p.timezone, new.key);
    if coalesce((st->>'activeCalls')::integer, 0) + (c->>'active')::integer >= p.max_concurrent then raise exception 'STUDIO_CAP: concurrency (%)', p.provider; end if;
    if greatest(0,coalesce((st->>'todayCalls')::integer, 0) - pi_internal.funded_documentary_calls(p.provider, date_trunc('day',clock_timestamp() at time zone p.timezone) at time zone p.timezone)) + (c->>'today')::integer >= p.max_daily_calls then raise exception 'STUDIO_CAP: daily request quota (%)', p.provider; end if;
  end if;
  return new;
end $function$;

COMMIT;
