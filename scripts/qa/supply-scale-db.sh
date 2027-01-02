#!/usr/bin/env bash
# USD 0. PostgreSQL DESECHABLE (dir temporal, puerto propio, socket unix, sin TCP) con las migraciones del repo + las
# propuestas que ya están en producción, y luego scripts/qa/supply-scale-postgres.sh (propuestas 20261213200000/100/200 de
# escala: fusible diario, cuenta exenta, cuota de minutos, retención 30 min, regla RED, y sus rollbacks byte a byte).
# Nunca toca otra base. Detiene solo su propio clúster (pg_ctl por data dir).
# Uso: bash scripts/qa/supply-scale-db.sh [workdir] [port]
set -euo pipefail
R=$(git -C "$(dirname "$0")" rev-parse --show-toplevel); W=${1:-$(mktemp -d)}; P=${2:-55931}
PB=${PG_BIN:-$( (pg_config --bindir 2>/dev/null) || ls -d /usr/lib/postgresql/*/bin | sort -V | tail -1)}
mkdir -p "$W/logs" "$W/run"
"$PB/initdb" -D "$W/pg" -U postgres --auth=trust >/dev/null
"$PB/pg_ctl" -D "$W/pg" -o "-p $P -k $W/run -c listen_addresses=''" -l "$W/logs/pg.log" -w start >/dev/null
trap '"$PB/pg_ctl" -D "$W/pg" -m fast stop >/dev/null 2>&1 || true' EXIT
DB=atomivid_scale; PS="psql -h $W/run -p $P -U postgres -v ON_ERROR_STOP=1 -q"
$PS -d postgres -c "create database $DB"
$PS -d $DB -f "$R/scripts/harness/e2e/infra/stubs.sql" >/dev/null
git -C "$R" cat-file -e 9dccd68c3b06bffab2dc91ab415de6c2a73062bd 2>/dev/null || git -C "$R" fetch -q origin 9dccd68c3b06bffab2dc91ab415de6c2a73062bd
git -C "$R" show 9dccd68c3b06bffab2dc91ab415de6c2a73062bd:supabase/migrations/0023_production_intelligence.sql > "$W/run/0023.sql"
echo "0b49d9a4752d19c1b6f6f24df6c3f0c6fbdbd39136a41832f5a6189aa7fa8131  $W/run/0023.sql" | sha256sum -c --quiet
KNOWN="20261011020000_pilot_scheduler.sql 20261014183400_finished_podcast_image_slot.sql" # mismas fallas solo-locales que setup.sh
d23=0; for f in $(ls "$R"/supabase/migrations/*.sql | sort); do b=$(basename "$f")
  if [ "$b" \> "0019_long_form_production_plan.sql" ] && [ $d23 = 0 ]; then $PS -d $DB -f "$W/run/0023.sql" > "$W/logs/mig-0023.log" 2>&1; d23=1; fi
  if ! $PS -d $DB -f "$f" > "$W/logs/mig-$b.log" 2>&1; then
    case " $KNOWN " in *" $b "*) echo "NOTICE migración solo-local omitida: $b";; *) echo "FAIL migración $b"; cat "$W/logs/mig-$b.log"; exit 1;; esac; fi
done
$PS -d $DB -f "$R/scripts/harness/e2e/infra/seed-config.sql" >/dev/null
# Estado de producción 2026-12-13: estas propuestas ya están aplicadas allí.
for n in 20261024000000_spend_authorizations 20261024120000_resume_authorization_ref_match 20261024130000_spend_authorization_baseline_fix \
         20261024140000_podcast_v3_studio 20261028100000_pi_supply_spend_committed 20261212220000_project_archive_activity_guard; do
  $PS -d $DB -f "$R/supabase/proposals/$n.sql" >/dev/null; done
echo "esquema base: $(ls "$R"/supabase/migrations/*.sql | wc -l) migraciones + propuestas en producción, $("$PB/postgres" --version)"
PGHOST=$W/run PGPORT=$P DB=$DB bash "$R/scripts/qa/supply-scale-postgres.sh"
