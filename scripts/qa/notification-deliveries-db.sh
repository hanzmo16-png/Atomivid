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
echo "OK notification_deliveries: verificación, permisos y concurrencia (sending=$n blocked=$b)"
