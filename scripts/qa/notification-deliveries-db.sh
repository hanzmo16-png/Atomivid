#!/usr/bin/env bash
# Postgres DESECHABLE únicamente. Nunca lee .env ni se conecta a una base remota.
# Uso: PG_BIN=$(pg_config --bindir) bash scripts/qa/notification-deliveries-db.sh <dir-nuevo> [puerto]
set -euo pipefail
R=$(git -C "$(dirname "$0")" rev-parse --show-toplevel)
W=${1:?Indica un directorio desechable nuevo}; P=${2:-55641}; PB=${PG_BIN:?Indica el directorio de binarios de PostgreSQL}
mkdir -p "$W/run" "$W/logs"
"$PB/initdb" -D "$W/pg" -U postgres --auth=trust >/dev/null
"$PB/pg_ctl" -D "$W/pg" -o "-p $P -k $W/run -c listen_addresses=''" -l "$W/logs/pg.log" -w start >/dev/null
trap '"$PB/pg_ctl" -D "$W/pg" -m fast stop >/dev/null 2>&1 || true' EXIT
PS=("$PB/psql" -h "$W/run" -p "$P" -U postgres -d postgres -v ON_ERROR_STOP=1 -q)
"${PS[@]}" -c "create role anon nologin; create role authenticated nologin; create role service_role nologin bypassrls;"
"${PS[@]}" -f "$R/supabase/migrations/20261209150000_notification_deliveries.sql"
"${PS[@]}" -f "$R/supabase/migrations/20261209150000_notification_deliveries.sql" # idempotente (create or replace / if not exists)
"${PS[@]}" -c "begin; set local role service_role;" -f "$R/supabase/migrations/verify/notification_deliveries.sql" -c "rollback;"
# anon/authenticated no pueden leer la tabla ni ejecutar las funciones
for role in anon authenticated; do
  if "${PS[@]}" -c "set role $role; select count(*) from public.notification_deliveries;" >/dev/null 2>&1; then echo "FALLO: $role leyó la tabla"; exit 1; fi
  if "${PS[@]}" -c "set role $role; select public.notification_claim(repeat('a',24),'whatsapp','customer_failure','issue',1,null,0.0085,1,1,1,'America/Cancun');" >/dev/null 2>&1; then echo "FALLO: $role ejecutó notification_claim"; exit 1; fi
done
# Concurrencia real: 8 sesiones reclaman a la vez con tope diario 3 → exactamente 3 'sending'.
for i in 1 2 3 4 5 6 7 8; do
  key=$(printf '%024x' "$i")
  "${PS[@]}" -c "set role service_role; select public.notification_claim('$key','whatsapp','customer_failure','issue',$i,null,0.0085,3,100,1,'America/Cancun');" >/dev/null &
done
wait
n=$("${PS[@]}" -At -c "select count(*) from public.notification_deliveries where channel='whatsapp' and status='sending'")
b=$("${PS[@]}" -At -c "select count(*) from public.notification_deliveries where channel='whatsapp' and status='blocked' and reason='day_cap'")
[[ "$n" == 3 && "$b" == 5 ]] || { echo "FALLO concurrencia: sending=$n blocked=$b"; exit 1; }
echo "OK notification_deliveries (v1): verificación, permisos y concurrencia (sending=$n blocked=$b)"
# ---- v2: bandeja del webhook + arrendamientos (20261209170000) sobre la v1 ya aplicada
M2="$R/supabase/migrations/20261209170000_whatsapp_webhook_inbox.sql"
"${PS[@]}" -c "truncate public.notification_deliveries restart identity cascade;"
"${PS[@]}" -f "$M2"
"${PS[@]}" -f "$M2" # idempotente
"${PS[@]}" -c "begin; set local role service_role;" -f "$R/supabase/migrations/verify/whatsapp_webhook_inbox.sql" -c "rollback;"
for role in anon authenticated; do
  if "${PS[@]}" -c "set role $role; select count(*) from public.whatsapp_webhook_events;" >/dev/null 2>&1; then echo "FALLO: $role leyó la bandeja"; exit 1; fi
  if "${PS[@]}" -c "set role $role; select public.whatsapp_webhook_ingest('[]'::jsonb, null);" >/dev/null 2>&1; then echo "FALLO: $role ejecutó whatsapp_webhook_ingest"; exit 1; fi
  if "${PS[@]}" -c "set role $role; select public.notification_email_pending(now(), 1);" >/dev/null 2>&1; then echo "FALLO: $role leyó correos pendientes"; exit 1; fi
  if "${PS[@]}" -c "set role $role; select public.notification_email_posted(array[]::text[]);" >/dev/null 2>&1; then echo "FALLO: $role confirmó correos"; exit 1; fi
done
CL="select public.notification_claim(%s,'whatsapp','customer_failure','issue',%s,null,0.0085,3,100,1,'America/Cancun',120,null,false);"
# Concurrencia v2: 8 reclamos simultáneos, tope 3 → 3 claimed + 5 blocked
for i in 1 2 3 4 5 6 7 8; do key=$(printf '%024x' "$((i+100))")
  "${PS[@]}" -c "set role service_role; $(printf "$CL" "'$key'" "$i")" >/dev/null & done
wait
n=$("${PS[@]}" -At -c "select count(*) from public.notification_deliveries where channel='whatsapp' and status='claimed'")
b=$("${PS[@]}" -At -c "select count(*) from public.notification_deliveries where channel='whatsapp' and status='blocked'")
[[ "$n" == 3 && "$b" == 5 ]] || { echo "FALLO concurrencia v2: claimed=$n blocked=$b"; exit 1; }
# Concurrencia F1: 6 reentregas simultáneas del MISMO evento de Meta → una sola fila en la bandeja
key=$(printf '%024x' 101); idem=$("${PS[@]}" -At -c "select idempotency_key from public.notification_deliveries where incident_key='$key'")
EV="[{\"message_id\":\"wamid.CONC000001\",\"status\":\"delivered\",\"idempotency_key\":\"$idem\"}]"
for i in 1 2 3 4 5 6; do "${PS[@]}" -c "set role service_role; select public.whatsapp_webhook_ingest('$EV'::jsonb, null);" >/dev/null & done
wait
e=$("${PS[@]}" -At -c "select count(*) from public.whatsapp_webhook_events where message_id='wamid.CONC000001'")
s=$("${PS[@]}" -At -c "select status from public.notification_deliveries where incident_key='$key'")
[[ "$e" == 1 && "$s" == delivered ]] || { echo "FALLO reentrega concurrente: eventos=$e estado=$s"; exit 1; }
# Concurrencia F2/F3: 6 reclamos simultáneos del MISMO correo → una sola fila
for i in 1 2 3 4 5 6; do "${PS[@]}" -c "set role service_role; select public.notification_claim('$key','email','customer_failure','issue',1,null,0,3,100,1,'America/Cancun',120,'not_confirmed',false);" >/dev/null & done
wait
c=$("${PS[@]}" -At -c "select count(*) from public.notification_deliveries where incident_key='$key' and channel='email'")
[[ "$c" == 1 ]] || { echo "FALLO correo concurrente: filas=$c"; exit 1; }
echo "OK whatsapp_webhook_inbox (v2): verificación F1–F5/F7, permisos y concurrencia (claimed=$n blocked=$b eventos=$e correo=$c)"
