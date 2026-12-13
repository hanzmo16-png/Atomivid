#!/usr/bin/env bash
# USD 0. Lo corre supply-scale-db.sh contra un clúster DESECHABLE (PGHOST/PGPORT/DB). Verifica las propuestas de escala
# 20261213200000 (fusible + exenta + 30 min + RED), 20261213200100 (cuota de minutos) y 20261213200200 (valores del fusible),
# y que sus rollbacks dejan los cuerpos de producción (md5 leídos de producción el 2026-12-13).
set -euo pipefail
R=$(git -C "$(dirname "$0")" rev-parse --show-toplevel); PR="$R/supabase/proposals"
Q="psql -h $PGHOST -p $PGPORT -U postgres -d $DB -v ON_ERROR_STOP=1 -qtA"
fails=0; ok() { echo "PASS $1"; }; bad() { echo "FAIL $1"; fails=$((fails+1)); }
eq() { if [ "$1" = "$2" ]; then ok "$3 ($1)"; else bad "$3 (got $1, want $2)"; fi; }
# Error de SQL esperado: devuelve el mensaje (sin prefijo) o OK si no falló.
err() { local o; if o=$($Q -c "$1" 2>&1); then echo OK; else echo "$o" | sed -n 's/^ERROR: *//p' | head -1; fi; }
H=d2064950-7a95-4208-8dfb-d93b470d141d; U=11111111-1111-4111-8111-111111111111
PROD_MD5="pi_studio_call_counts=fa1817e3ba363bff1c30e173538b5518 pi_supply_state_without_jobs=68b71769cc56c441251fd20fe41b7bbc pi_supply_state_pre_studio=5057aaf5d48eba5e4ad84f09dad0c13b pi_submit_with_supply_core=721e33b885cd90f078e02c15affd78cc reserve_supply_envelope=ad0a92512b2dfbdfb0b88dfa8ec192e9 podcast_studio_operations_cap=8d4ff0a8ca0bb7e6b24f01c44064619d"
md5s() { for kv in $PROD_MD5; do n=${kv%%=*}; printf '%s=%s ' "$n" "$($Q -c "select md5(prosrc) from pg_proc where proname='$n'")"; done; }
eq "$(md5s)" "$PROD_MD5 " "T00 base local == cuerpos de producción (6 funciones que cambia la propuesta A)"

# --- Datos: ElevenLabs habilitado; global 40/300 como producción; un cliente (U) y el dueño (H). -----------------------
$Q <<SQL >/dev/null
update public.pi_supply_policies set enabled=true, unit='character', unit_cost_usd=0.0002, baseline=63002, daily_forecast=1,
  daily_cap_usd=20, monthly_cap_usd=150, max_concurrent=4, max_daily_calls=2, timezone='America/Cancun', evidence='local test' where provider='elevenlabs';
update public.pi_supply_policies set daily_cap_usd=40, monthly_cap_usd=300, timezone='America/Cancun' where provider='__global__';
insert into auth.users(id,email) values ('$H','owner@test.local'),('$U','cliente@test.local');
insert into public.pi_capacity_snapshots(provider,unit,available,reserved,pending,health,reliability,status,checked_at)
  values ('elevenlabs','character',60000,0,0,'OK','provider_api','GREEN',clock_timestamp());
SQL
op() { $Q -c "insert into public.pi_paid_operations(idempotency_key,project_id,shot_id,provider,model,method,attempt_kind,reserved_usd,committed_usd,status,supply_reconciled,created_at)
 values ('$1','$2','s:$1','elevenlabs','m','tts','initial',$3,${5:-null},'$4',false,now())" >/dev/null; }
core() { $Q -c "select public.pi_submit_with_supply_core('$1', 10)->>'reason'"; }
op c1 "audio:$U:old1" 0.01 COMMITTED 0.01
op c2 "audio:$U:old2" 0.01 COMMITTED 0.01
op u1 "audio:$U:new" 0.01 RESERVED
eq "$(core u1)" "daily request quota" "T01 antes: el cliente choca con la cuota diaria de llamadas (2/2)"

$Q -f "$PR/20261213200000_supply_scale_fuse_owner.sql" >/dev/null
eq "$($Q -c "select count(*) from public.pi_supply_policies where fuse_daily_usd is not null or fuse_daily_calls is not null")" "0" "T02 A no cambia ninguna fila de políticas (fusibles NULL)"
eq "$($Q -c "select public.pi_supply_project_owner('documentary:$H:abc')::text||','||public.pi_supply_project_owner('studio-script:$U:j1')::text||','||coalesce(public.pi_supply_project_owner('precampaign-x')::text,'null')||','||coalesce(public.pi_supply_project_owner(null)::text,'null')")" "$H,$U,null,null" "T03 dueño del proyecto por formato; desconocido → NULL"
eq "$($Q -c "select public.pi_supply_quota_exempt('$H')::text||public.pi_supply_quota_exempt('$U')::text||public.pi_supply_quota_exempt(null)::text")" "truefalsefalse" "T04 solo el dueño está exento"
eq "$($Q -c "select has_table_privilege('authenticated','public.pi_quota_exempt_users','select')::text||has_function_privilege('anon','public.pi_supply_daily_refusal(text,boolean,numeric,numeric,integer,integer,boolean)','execute')::text")" "falsefalse" "T05 tabla y funciones nuevas cerradas a anon/authenticated"
eq "$(core u1)" "daily request quota" "T06 sin fusible (NULL) el cliente sigue con la cuota heredada (comportamiento idéntico)"
op h1 "audio:$H:new" 0.01 RESERVED
eq "$(core h1)" "admitted" "T07 el dueño no tiene cuota diaria de llamadas"
d() { $Q -c "select coalesce(public.pi_supply_daily_refusal('elevenlabs',$1,$2,$3,$4,1),'null')"; }
eq "$(d false 19 2 0)" "provider funded spend ceiling" "T08 heredado: 19+2 > tope diario 20"
eq "$(d true 19 2 0)" "null" "T09 exenta: sin tope diario de USD"
$Q -c "update public.pi_supply_policies set fuse_daily_usd=100, fuse_daily_calls=3000 where provider='elevenlabs'" >/dev/null
eq "$(d false 19 2 0)" "null" "T10 con fusible: 19+2 ya no se rechaza (tope heredado ignorado)"
eq "$(d false 99 2 0)" "daily anomaly fuse" "T11 fusible: 99+2 > 100 se rechaza"
eq "$(d false 0 0 3000)" "daily anomaly fuse" "T12 fusible de llamadas: 3000+1 > 3000"
eq "$(core u1)" "admitted" "T13 con fusible el cliente ya no choca con la cuota de 2 llamadas"
$Q -c "update public.pi_supply_policies set fuse_daily_usd=null, fuse_daily_calls=null where provider='elevenlabs'" >/dev/null
eq "$($Q -c "select coalesce(public.pi_supply_daily_refusal('__global__',false,39,2,null,null,true),'null')")" "global funded spend ceiling" "T14 global heredado: 39+2 > 40"
$Q -c "update public.pi_supply_policies set monthly_cap_usd=0.035 where provider='elevenlabs'" >/dev/null
op h2 "audio:$H:mes" 0.02 RESERVED
eq "$(core h2)" "provider funded spend ceiling" "T15 el dueño SÍ respeta el tope MENSUAL"
$Q -c "update public.pi_supply_policies set monthly_cap_usd=150 where provider='elevenlabs'" >/dev/null
op h3 "audio:$H:saldo" 0.01 RESERVED
eq "$($Q -c "select public.pi_submit_with_supply_core('h3', 999999)->>'reason'")" "insufficient unreserved balance" "T16 el dueño SÍ respeta el saldo del proveedor"

# --- Disparador del estudio -------------------------------------------------------------------------------------------
$Q <<SQL >/dev/null
insert into public.podcast_studio_episodes(id,user_id,title,mode,spec,status,authorized_usd,authorized_at)
 values ('aaaaaaaa-0000-4000-8000-000000000001','$U','Cliente','dialogo','{"version":"podcast-studio/3","target_minutes":30}','authorized',50,now()),
        ('aaaaaaaa-0000-4000-8000-000000000002','$H','Dueño','dialogo','{"version":"podcast-studio/3","target_minutes":30}','authorized',50,now());
SQL
k() { printf '%064d' "${1#k}"; }   # clave de 64 hex como exige el CHECK de la tabla
sop() { err "insert into public.podcast_studio_operations(key,user_id,episode_id,provider,op,state,reserved_usd) values ('$(k $1)','$2','aaaaaaaa-0000-4000-8000-00000000000$3','elevenlabs','tts','reserved',$4)"; }
eq "$(sop k1 $U 1 0.01)" "STUDIO_CAP: daily request quota (elevenlabs)" "T17 estudio: cliente sin fusible → cuota diaria heredada"
eq "$(sop k2 $H 2 0.01)" "OK" "T18 estudio: el dueño no tiene cuota diaria"
eq "$(sop k3 $H 2 60 | cut -c1-34)" "STUDIO_CAP: authorization exceeded" "T19 estudio: el dueño SÍ respeta el tope por episodio (USD 50)"
$Q -c "update public.pi_supply_policies set fuse_daily_calls=3000 where provider='elevenlabs'" >/dev/null
eq "$(sop k4 $U 1 0.01)" "OK" "T20 estudio: con fusible el cliente pasa"
$Q -c "update public.pi_supply_policies set fuse_daily_usd=0.01, max_concurrent=10 where provider='elevenlabs'" >/dev/null
eq "$(sop k5 $U 1 0.5)" "STUDIO_CAP: daily anomaly fuse (elevenlabs)" "T21 estudio: el fusible de USD dispara"
$Q -c "update public.pi_supply_policies set fuse_daily_usd=null, fuse_daily_calls=null, max_concurrent=4 where provider='elevenlabs'" >/dev/null
# --- Retención de concurrencia 30 min ---------------------------------------------------------------------------------
$Q -c "update public.podcast_studio_operations set created_at=now()-interval '40 minutes', updated_at=now()-interval '40 minutes' where key='$(k k2)'" >/dev/null
$Q -c "update public.podcast_studio_operations set created_at=now()-interval '10 minutes', updated_at=now()-interval '10 minutes' where key='$(k k4)'" >/dev/null
eq "$($Q -c "select public.pi_studio_call_counts('elevenlabs', now()-interval '1 day')->>'active'")" "1" "T22 una fila 'reserved' quieta 40 min ya no ocupa turno; la de 10 min sí"
# --- Regla RED --------------------------------------------------------------------------------------------------------
$Q -c "insert into public.pi_capacity_snapshots(provider,unit,available,reserved,pending,health,reliability,status,checked_at) values ('elevenlabs','character',5000,0,0,'OK','provider_api','GREEN',clock_timestamp())" >/dev/null
eq "$($Q -c "select public.pi_supply_state('elevenlabs')->>'level'")" "YELLOW" "T23 saldo bajo (8% del baseline) ya no es RED: es YELLOW (alerta)"
$Q -c "insert into public.pi_capacity_snapshots(provider,unit,available,reserved,pending,health,reliability,status,checked_at) values ('elevenlabs','character',0,0,0,'OK','provider_api','GREEN',clock_timestamp())" >/dev/null
eq "$($Q -c "select public.pi_supply_state('elevenlabs')->>'level'")" "RED" "T24 sin saldo libre sigue siendo RED"
$Q -c "insert into public.pi_capacity_snapshots(provider,unit,available,reserved,pending,health,reliability,status,checked_at) values ('elevenlabs','character',60000,0,0,'OK','provider_api','GREEN',clock_timestamp())" >/dev/null

# --- B: cuota de minutos ----------------------------------------------------------------------------------------------
$Q -f "$PR/20261213200100_podcast_plan_quota.sql" >/dev/null
ep() { $Q -c "insert into public.podcast_studio_episodes(id,user_id,title,mode,spec,status) values ('$1','$2','E','dialogo','{\"version\":\"podcast-studio/3\",\"target_minutes\":$3}','draft')" >/dev/null; }
auth() { err "update public.podcast_studio_episodes set status='authorized', authorized_usd=10, authorized_at=now(), billable_minutes=$2, quota_limit_minutes=$3 where id='$1'"; }
ep bbbbbbbb-0000-4000-8000-000000000001 $U 20
eq "$(auth bbbbbbbb-0000-4000-8000-000000000001 20 60)" "OK" "T25 cuota: 30 (episodio ya autorizado, por target_minutes) + 20 ≤ 60"
ep bbbbbbbb-0000-4000-8000-000000000002 $U 15
eq "$(auth bbbbbbbb-0000-4000-8000-000000000002 15 60)" "STUDIO_QUOTA: monthly minutes exceeded (used 50, requested 15, limit 60)" "T26 cuota: 50 + 15 > 60 se rechaza"
ep bbbbbbbb-0000-4000-8000-000000000003 $H 60
eq "$(auth bbbbbbbb-0000-4000-8000-000000000003 60 0)" "OK" "T27 el dueño no tiene cuota mensual de minutos"
eq "$(auth bbbbbbbb-0000-4000-8000-000000000002 15 null)" "OK" "T28 escritor anterior (sin límite) no se bloquea durante el despliegue"
$Q -c "update public.podcast_studio_episodes set status='failed' where id='bbbbbbbb-0000-4000-8000-000000000001'" >/dev/null
eq "$($Q -c "select public.podcast_studio_minutes_used('$U')")" "45" "T29 un episodio fallido no consume cuota (30 + 15)"
eq "$(auth bbbbbbbb-0000-4000-8000-000000000001 null 60)" "STUDIO_QUOTA: billable minutes missing" "T30 la app nueva debe enviar los minutos"

# --- Sobre (envelope) por intento: misma regla diaria (ElevenLabs tope diario 20, demanda USD 25) ----------------------
env() { $Q -c "select coalesce(pi_internal.reserve_supply_envelope('$1',1,'[{\"provider\":\"elevenlabs\",\"unit\":\"character\",\"units\":100,\"usd\":25}]')->>'reason','reserved')"; }
eq "$(env "audio:$U:env")" "provider funded spend ceiling" "T30b sobre: el cliente respeta el tope diario heredado"
eq "$(env "audio:$H:env")" "reserved" "T30c sobre: el dueño no tiene tope diario (sí mensual/saldo, ver T15/T16)"
# --- C: valores del fusible y rollbacks -------------------------------------------------------------------------------
before=$($Q -c "select string_agg(provider||':'||daily_cap_usd||':'||max_daily_calls||':'||monthly_cap_usd||':'||max_concurrent, ',' order by provider) from public.pi_supply_policies")
$Q -f "$PR/20261213200200_supply_fuse_values.sql" >/dev/null
eq "$($Q -c "select fuse_daily_usd||'/'||coalesce(fuse_daily_calls::text,'-') from public.pi_supply_policies where provider in ('__global__','elevenlabs') order by provider")" "150/-
60/3000" "T31 C fija los fusibles propuestos"
eq "$($Q -c "select string_agg(provider||':'||daily_cap_usd||':'||max_daily_calls||':'||monthly_cap_usd||':'||max_concurrent, ',' order by provider) from public.pi_supply_policies")" "$before" "T32 C no toca topes heredados, mensuales ni concurrencia"
$Q -f "$PR/20261213200200_supply_fuse_values.rollback.sql" >/dev/null
eq "$($Q -c "select count(*) from public.pi_supply_policies where fuse_daily_usd is not null or fuse_daily_calls is not null")" "0" "T33 rollback C → fusibles NULL"
$Q -f "$PR/20261213200100_podcast_plan_quota.rollback.sql" >/dev/null
eq "$($Q -c "select count(*) from information_schema.columns where table_name='podcast_studio_episodes' and column_name in ('billable_minutes','quota_limit_minutes')")" "0" "T34 rollback B elimina columnas y disparador"
$Q -f "$PR/20261213200000_supply_scale_fuse_owner.rollback.sql" >/dev/null
eq "$(md5s)" "$PROD_MD5 " "T35 rollback A restaura byte a byte los 6 cuerpos de producción"
eq "$($Q -c "select (to_regclass('public.pi_quota_exempt_users') is null and to_regprocedure('public.pi_supply_daily_refusal(text,boolean,numeric,numeric,integer,integer,boolean)') is null)::text")" "true" "T36 rollback A borra tabla y funciones nuevas"
eq "$($Q -c "select array_to_string(proacl,',') from pg_proc where proname='pi_submit_with_supply_core'")" "postgres=X/postgres" "T37 ACL de core igual que producción"
$Q -f "$PR/20261213200000_supply_scale_fuse_owner.sql" >/dev/null; $Q -f "$PR/20261213200000_supply_scale_fuse_owner.sql" >/dev/null
eq "$($Q -c "select count(*) from public.pi_quota_exempt_users")" "1" "T38 A es re-ejecutable (idempotente)"
echo "RESULT supply-scale-postgres: $fails FAIL"; exit $fails
