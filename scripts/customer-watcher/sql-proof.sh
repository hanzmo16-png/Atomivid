#!/usr/bin/env bash
# Prueba REAL en Postgres 17 local (nunca Producción): aplica la migración vigente del vigilante y la nueva encima,
# siembra el patrón del 12/12 y escribe lo que devuelve watcher_customer_failures en un JSON que leen las pruebas TS.
# Uso: PG_BIN=/ruta/a/bin bash scripts/customer-watcher/sql-proof.sh <salida.json>
set -euo pipefail
OUT="${1:?salida.json}"
PG_BIN="${PG_BIN:?PG_BIN}"
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
DATA="$(mktemp -d)"; PORT="${PG_PORT:-55433}"
export LD_LIBRARY_PATH="$PG_BIN/../lib:${LD_LIBRARY_PATH:-}"
"$PG_BIN/initdb" -D "$DATA" -U postgres -A trust >/dev/null
"$PG_BIN/pg_ctl" -D "$DATA" -o "-p $PORT -k $DATA -c listen_addresses=''" -l "$DATA/log" -w start >/dev/null
trap '"$PG_BIN/pg_ctl" -D "$DATA" -m fast stop >/dev/null; rm -rf "$DATA"' EXIT
P() { "$PG_BIN/psql" -v ON_ERROR_STOP=1 -q -X -h "$DATA" -p "$PORT" -U postgres -d postgres "$@"; }
P <<'SQL'
create role anon; create role authenticated; create role service_role;
create schema auth; create table auth.users (id uuid primary key, email text);
create table public.documentary_script_jobs (id uuid primary key, user_id uuid, status text, stage text, error_message text, failure_kind text, error_code text, retry_count int, created_at timestamptz, updated_at timestamptz);
create table public.video_requests (id uuid primary key, user_id uuid, mode text, status text, error_message text, progress_stage text, long_form_stage text, avatar_render_status text, render_attempts int, created_at timestamptz, render_started_at timestamptz, avatar_generation_started_at timestamptz, supply_wait_started_at timestamptz, long_form_confirmed_at timestamptz);
create table public.tts_jobs (id uuid primary key, user_id uuid, status text, attempts int, error_message text, mix_status text, mix_error text, mix_attempts int, created_at timestamptz, updated_at timestamptz);
create table public.podcast_episodes (id uuid primary key, user_id uuid, status text, error text, video_status text, video_stage text, video_error text, video_attempts int, retry_count int, created_at timestamptz, updated_at timestamptz);
create table public.podcast_studio_episodes (id uuid primary key, user_id uuid, mode text, status text, error text, created_at timestamptz, updated_at timestamptz);
create table public.avatars (id uuid primary key, user_id uuid, provider text, status text, error_message text, created_at timestamptz, updated_at timestamptz);
create table public.user_voices (id uuid primary key, user_id uuid, provider text, status text, error_message text, attempts int, created_at timestamptz, updated_at timestamptz);
SQL
P -f "$ROOT/supabase/migrations/20261209042448_customer_failure_watcher.sql"
P <<'SQL'
insert into auth.users values ('d2064950-7a95-4208-8dfb-d93b470d141d', 'cliente@gmail.com'), ('95c182e1-2549-4ef8-a4a4-924fd2890683', 'qa-longform@atomivid-internal.test');
insert into public.video_requests (id, user_id, mode, status, error_message, render_attempts, created_at)
 values ('0719dfbd-60ee-46ca-bf0e-e6fc859b01b0', '95c182e1-2549-4ef8-a4a4-924fd2890683', 'long_form', 'failed', 'IMPEDIMENTO ANTES DE GASTAR: no existe material para 10 escena(s) (beat-1-shot-5)', 2, '2026-12-12 06:22:37+00'),
        ('1111aaaa-0000-4000-8000-000000000001', 'd2064950-7a95-4208-8dfb-d93b470d141d', 'visual', 'failed', 'Render falló en la escena 7 tras 312 s (job 9f1c2d3e-0000-4000-8000-000000000abc)', 1, '2026-12-12 15:00:00+00');
SQL
P -At -c "select coalesce(json_agg(r), '[]') from public.watcher_customer_failures('2026-12-11', 100) r" > "$OUT.before"
P -f "$ROOT/supabase/migrations/20261212190000_customer_failure_events.sql"
P <<'SQL'
update public.video_requests set error_message = 'Render falló en la escena 9 tras 287 s (job 5a5a5a5a-0000-4000-8000-000000000def)', render_attempts = 2 where id = '1111aaaa-0000-4000-8000-000000000001';
insert into public.customer_failure_events (user_id, surface, action, http_status, code, created_at) values
 ('d2064950-7a95-4208-8dfb-d93b470d141d', 'podcast_v3', 'estimate', 500, 'ERROR_INTERNO', '2026-12-12 17:08:13+00'),
 ('d2064950-7a95-4208-8dfb-d93b470d141d', 'podcast_v3', 'estimate', 500, 'ERROR_INTERNO', '2026-12-12 17:08:34+00'),
 ('d2064950-7a95-4208-8dfb-d93b470d141d', 'podcast_v3', 'estimate', 500, 'ERROR_INTERNO', '2026-12-12 17:08:53+00'),
 ('d2064950-7a95-4208-8dfb-d93b470d141d', 'podcast_v3', 'estimate', 500, 'ERROR_INTERNO', '2026-12-12 17:09:28+00'),
 ('d2064950-7a95-4208-8dfb-d93b470d141d', 'podcast_v3', 'estimate', 422, 'IDEA_SIN_GUION', '2026-12-12 17:20:00+00'),
 ('95c182e1-2549-4ef8-a4a4-924fd2890683', 'podcast_v3', 'create', 500, 'ERROR_INTERNO', '2026-12-12 17:30:00+00');
SQL
P -At -c "select coalesce(json_agg(r), '[]') from public.watcher_customer_failures('2026-12-11', 100) r" > "$OUT"
P -At -c "select count(*) from public.watcher_customer_failures('2026-12-11', 100, array['d2064950-7a95-4208-8dfb-d93b470d141d']::uuid[])" > "$OUT.excluded-count"
P -At -c "select has_function_privilege('anon', 'public.watcher_customer_failures(timestamptz, integer, uuid[])', 'execute'), has_table_privilege('authenticated', 'public.customer_failure_events', 'select'), has_function_privilege('service_role', 'public.watcher_customer_failures(timestamptz, integer, uuid[])', 'execute'), (select count(*) from pg_proc where proname = 'watcher_customer_failures')" > "$OUT.privileges"
P -At -c "select public.watcher_stable_code('Render falló en la escena 7 tras 312 s (job 9f1c2d3e-0000-4000-8000-000000000abc)') = public.watcher_stable_code('Render falló en la escena 9 tras 287 s (job 5a5a5a5a-0000-4000-8000-000000000def)'), public.watcher_stable_code('Render falló') <> public.watcher_stable_code('Sin saldo del proveedor')" > "$OUT.stable"
echo "ok: $OUT"
