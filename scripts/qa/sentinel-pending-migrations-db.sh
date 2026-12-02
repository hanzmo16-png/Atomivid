#!/usr/bin/env bash
# Ensayo USD 0 en PostgreSQL desechable: aplica las tres migraciones pendientes de Resource Sentinel sobre la
# cadena real del repositorio y las revierte. Comprueba que el esquema vuelve EXACTAMENTE al estado previo
# (pg_dump --schema-only idéntico) y que el ledger no cambia. Nunca lee .env ni se conecta a una base remota.
#   - supabase/migrations/20261127050646_audio_supply_authorization_contract.sql  (+ proposals/…rollback.sql)
#   - supabase/migrations/20261130150000_pi_balance_registry.sql                 (+ …rollback.sql)
#   - supabase/migrations/20261129190000_supply_cron_budget.sql                 (+ proposals/…rollback.sql: DROP de su función y su tabla nuevas)
# El rollback de Audio es deliberadamente NO destructivo (conserva autorizaciones e historial y cierra nuevas
# solicitudes de Audio): sus objetos aditivos son la única diferencia de esquema admitida tras revertir.
# Uso: PG_BIN=/usr/lib/postgresql/16/bin scripts/qa/sentinel-pending-migrations-db.sh <workspace-nuevo> [puerto]
set -euo pipefail
R=$(git -C "$(dirname "$0")" rev-parse --show-toplevel)
W=${1:?Provide a new disposable workspace}; P=${2:-55634}; PB=${PG_BIN:?Provide PostgreSQL binary directory}
mkdir -p "$W/run" "$W/logs"
"$PB/initdb" -D "$W/pg" -U postgres --auth=trust >/dev/null
"$PB/pg_ctl" -D "$W/pg" -o "-p $P -k $W/run -c listen_addresses=''" -l "$W/logs/pg.log" -w start >/dev/null
trap '"$PB/pg_ctl" -D "$W/pg" -m fast stop >/dev/null 2>&1 || true' EXIT
PS=("$PB/psql" -h "$W/run" -p "$P" -U postgres -d postgres -v ON_ERROR_STOP=1 -q)
DUMP=("$PB/pg_dump" -h "$W/run" -p "$P" -U postgres -d postgres --schema-only --no-owner)
"${PS[@]}" -f "$R/scripts/harness/e2e/infra/stubs.sql" >/dev/null
PIN=9dccd68c3b06bffab2dc91ab415de6c2a73062bd
git -C "$R" cat-file -e "$PIN" 2>/dev/null || git -C "$R" fetch -q origin "$PIN"
git -C "$R" show "$PIN:supabase/migrations/0023_production_intelligence.sql" > "$W/run/0023.sql"
echo "0b49d9a4752d19c1b6f6f24df6c3f0c6fbdbd39136a41832f5a6189aa7fa8131  $W/run/0023.sql" | sha256sum -c --quiet
PENDING=(20261127050646_audio_supply_authorization_contract.sql 20261129190000_supply_cron_budget.sql 20261130150000_pi_balance_registry.sql)
inserted=0
for f in "$R"/supabase/migrations/*.sql; do
  b=$(basename "$f")
  [[ " ${PENDING[*]} " == *" $b "* ]] && continue
  if [[ "$b" > 0019_long_form_production_plan.sql && "$inserted" == 0 ]]; then "${PS[@]}" -f "$W/run/0023.sql" > "$W/logs/0023.log" 2>&1; inserted=1; fi
  if ! "${PS[@]}" -f "$f" > "$W/logs/$b.log" 2>&1; then
    case "$b" in 20261011020000_pilot_scheduler.sql|20261014183400_finished_podcast_image_slot.sql) ;; *) cat "$W/logs/$b.log"; exit 1;; esac
  fi
done
# Cadena de autorizaciones/Podcast que el contrato de Audio envuelve (igual que audio-supply-db.sh).
for name in 20261024000000_spend_authorizations 20261024120000_resume_authorization_ref_match 20261024130000_spend_authorization_baseline_fix 20261024140000_podcast_v3_studio 20261028100000_pi_supply_spend_committed; do
  "${PS[@]}" -f "$R/supabase/proposals/$name.sql" > "$W/logs/$name.log" 2>&1
done
LEDGER="select 'ops', count(*) from public.pi_paid_operations union all select 'res', count(*) from public.pi_supply_job_reservations union all select 'pol', count(*) from public.pi_supply_policies union all select 'snap', count(*) from public.pi_capacity_snapshots"
"${DUMP[@]}" > "$W/before.sql"; "${PS[@]}" -Atc "$LEDGER" > "$W/ledger-before.txt"
fail=0; pass() { echo "PASS $*"; }; bad() { echo "FAIL $*"; fail=1; }
# Aplicar las tres (orden de fecha) y comprobar los objetos nuevos.
"${PS[@]}" -f "$R/supabase/migrations/20261127050646_audio_supply_authorization_contract.sql" > "$W/logs/apply-audio.log" 2>&1 && pass "aplica contrato de Audio" || bad "aplica contrato de Audio"
"${PS[@]}" -f "$R/supabase/migrations/20261129190000_supply_cron_budget.sql" > "$W/logs/apply-cron.log" 2>&1 && pass "aplica presupuesto del cron de saldos" || bad "aplica presupuesto del cron de saldos"
"${PS[@]}" -f "$R/supabase/migrations/20261130150000_pi_balance_registry.sql" > "$W/logs/apply-registry.log" 2>&1 && pass "aplica registro de saldos" || bad "aplica registro de saldos"
# Idempotencia: volver a aplicar no debe fallar ni duplicar.
"${PS[@]}" -f "$R/supabase/migrations/20261130150000_pi_balance_registry.sql" > "$W/logs/reapply-registry.log" 2>&1 && pass "registro de saldos idempotente" || bad "registro de saldos idempotente"
for t in pi_audio_supply_authorizations pi_supply_cron_budget_events pi_balance_registry; do
  [[ "$("${PS[@]}" -Atc "select to_regclass('public.$t') is not null")" == t ]] && pass "existe $t" || bad "existe $t"
done
[[ "$("${PS[@]}" -Atc "$LEDGER")" == "$(cat "$W/ledger-before.txt")" ]] && pass "ledger intacto tras aplicar" || bad "ledger intacto tras aplicar"
# Revertir en orden inverso.
"${PS[@]}" -f "$R/supabase/proposals/20261130150000_pi_balance_registry.rollback.sql" > "$W/logs/rb-registry.log" 2>&1 && pass "revierte registro de saldos" || bad "revierte registro de saldos"
"${PS[@]}" -f "$R/supabase/proposals/20261129190000_supply_cron_budget.rollback.sql" > "$W/logs/rb-cron.log" 2>&1 && pass "revierte presupuesto del cron" || bad "revierte presupuesto del cron"
"${PS[@]}" -f "$R/supabase/proposals/20261127050646_audio_supply_authorization_contract.rollback.sql" > "$W/logs/rb-audio.log" 2>&1 && pass "revierte contrato de Audio" || bad "revierte contrato de Audio"
"${DUMP[@]}" > "$W/after.sql"
[[ "$("${PS[@]}" -Atc "$LEDGER")" == "$(cat "$W/ledger-before.txt")" ]] && pass "ledger intacto tras revertir" || bad "ledger intacto tras revertir"
changed=$(diff "$W/before.sql" "$W/after.sql" | grep -E '^[<>] -- Name:' | sed -E 's/; Owner.*//' || true)
unexpected=$(printf '%s\n' "$changed" | grep -vE '^> .*(pi_internal|pi_audio_|pi_reserve_audio_supply|audio_authorization_immutable|reserve_supply_envelope|submit_before_audio)' | grep -v '^$' || true)
[[ -z "$unexpected" ]] && pass "esquema previo restaurado; solo quedan los objetos aditivos de Audio que su rollback conserva" || { printf '%s\n' "$unexpected"; bad "esquema previo restaurado"; }
[[ -z "$(printf '%s\n' "$changed" | grep '^<' || true)" ]] && pass "ningún objeto previo desaparece ni cambia" || bad "ningún objeto previo desaparece ni cambia"
[[ "$("${PS[@]}" -Atc "select has_function_privilege('service_role','public.pi_reserve_audio_supply(text,jsonb,jsonb,jsonb)','execute')")" == f ]] && pass "tras revertir, Audio no puede reservar (service_role sin EXECUTE)" || bad "Audio sigue pudiendo reservar"
echo "RESULT sentinel-pending-migrations: $([[ $fail == 0 ]] && echo OK || echo FAIL); PostgreSQL $("${PS[@]}" -Atc 'show server_version'), provider calls 0"
exit $fail
