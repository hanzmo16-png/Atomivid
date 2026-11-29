#!/usr/bin/env bash
# Extiende el entorno AISLADO de auth-stack.sh con: PostgREST (API de datos local) + stripe-mock (contrato de la API de Stripe).
# Solo 127.0.0.1. Sin claves reales de Stripe, sin clientes, sin dinero. Binarios fijados por SHA-256.
# Uso:  eval "$(scripts/mystery-shopper/isolated/auth-stack.sh)" && eval "$(scripts/mystery-shopper/isolated/billing-stack.sh)"
set -euo pipefail
HOME_DIR=${ISOLATED_HOME:-/tmp/atomivid-isolated}; PGPORT=${ISOLATED_PGPORT:-55499}; REST_PORT=54321; MOCK_PORT=12111
: "${ISOLATED_JWT_SECRET:?ejecuta antes auth-stack.sh}"
ROOT=$(cd "$(dirname "$0")/../../.." && pwd)
PGRST_URL=https://github.com/PostgREST/postgrest/releases/download/v16.6/postgrest-v16.6-linux-static-x86-64.tar.xz
PGRST_SHA=335ea29f00145705fb569b1268b9c8e53d062f8f6f9188192e92ea3781d2dca1
MOCK_URL=https://github.com/stripe/stripe-mock/releases/download/v0.206.0/stripe-mock_0.206.0_linux_amd64.tar.gz
MOCK_SHA=b6fe5a8f02aaeb5a5001710b304fc93a222f1983a9a6050a38f55cfdc48b8d19
mkdir -p "$HOME_DIR/bin" "$HOME_DIR/logs" "$HOME_DIR/dl"
fetch() { [ -f "$HOME_DIR/dl/$3" ] || curl -fsSL "$1" -o "$HOME_DIR/dl/$3"; echo "$2  $HOME_DIR/dl/$3" | sha256sum -c --quiet - >&2; }
[ -x "$HOME_DIR/bin/postgrest" ] || { fetch "$PGRST_URL" "$PGRST_SHA" pgrst.tar.xz; tar xJf "$HOME_DIR/dl/pgrst.tar.xz" -C "$HOME_DIR/bin"; }
[ -x "$HOME_DIR/bin/stripe-mock" ] || { fetch "$MOCK_URL" "$MOCK_SHA" smock.tgz; tar xzf "$HOME_DIR/dl/smock.tgz" -C "$HOME_DIR/bin" stripe-mock; }
for port in $REST_PORT $MOCK_PORT 12112; do ! (exec 3<>/dev/tcp/127.0.0.1/$port) 2>/dev/null || { echo "puerto $port ocupado" >&2; exit 1; }; done
PSQL=(psql -h 127.0.0.1 -p "$PGPORT" -U postgres -v ON_ERROR_STOP=1 -q)
# Roles y auth.uid() equivalentes a los de Supabase, solo en esta base desechable.
"${PSQL[@]}" >/dev/null <<'SQL'
do $$ begin
  if not exists (select from pg_roles where rolname='anon') then create role anon nologin noinherit; end if;
  if not exists (select from pg_roles where rolname='authenticated') then create role authenticated nologin noinherit; end if;
  if not exists (select from pg_roles where rolname='service_role') then create role service_role nologin noinherit bypassrls; end if;
  if not exists (select from pg_roles where rolname='authenticator') then create role authenticator login noinherit password 'isolated-local-only'; end if;
end $$;
grant anon, authenticated, service_role to authenticator;
grant usage on schema public, auth to anon, authenticated, service_role;
grant references, select on auth.users to service_role;
-- Privilegios por defecto de Supabase: RLS decide; las migraciones revocan donde corresponde.
alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
alter default privileges in schema public grant all on sequences to anon, authenticated, service_role;
create or replace function auth.uid() returns uuid language sql stable as
  $f$ select coalesce(nullif(current_setting('request.jwt.claim.sub', true), ''), (nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'sub'))::uuid $f$;
SQL
# Migraciones REALES del repositorio (solo tablas del flujo comercial).
"${PSQL[@]}" -c "select to_regclass('public.subscriptions')" -tA | grep -q subscriptions || "${PSQL[@]}" -f "$ROOT/supabase/migrations/0003_billing.sql" >/dev/null
"${PSQL[@]}" -c "select to_regclass('public.marketing_events')" -tA | grep -q marketing_events || "${PSQL[@]}" -f "$ROOT/supabase/migrations/20261009160000_early_access_and_funnel.sql" >/dev/null
( export PGRST_DB_URI="postgres://authenticator:isolated-local-only@127.0.0.1:$PGPORT/postgres" PGRST_DB_SCHEMAS=public PGRST_DB_ANON_ROLE=anon \
    PGRST_JWT_SECRET="$ISOLATED_JWT_SECRET" PGRST_SERVER_HOST=127.0.0.1 PGRST_SERVER_PORT=$REST_PORT PGRST_ADMIN_SERVER_PORT=
  nohup "$HOME_DIR/bin/postgrest" > "$HOME_DIR/logs/postgrest.log" 2>&1 & )
( nohup "$HOME_DIR/bin/stripe-mock" -http-port $MOCK_PORT -https-port 12112 > "$HOME_DIR/logs/stripe-mock.log" 2>&1 & )
for i in $(seq 1 40); do curl -fsS "http://127.0.0.1:$REST_PORT/" >/dev/null 2>&1 && curl -fsS -o /dev/null -H "Authorization: Bearer sk_test_123" "http://127.0.0.1:$MOCK_PORT/v1/prices" 2>/dev/null && break; sleep 0.5; done
curl -fsS -o /dev/null "http://127.0.0.1:$REST_PORT/" && curl -fsS -o /dev/null -H "Authorization: Bearer sk_test_123" "http://127.0.0.1:$MOCK_PORT/v1/prices"
echo "export ISOLATED_REST_URL=http://127.0.0.1:$REST_PORT ISOLATED_STRIPE_MOCK=http://127.0.0.1:$MOCK_PORT"
