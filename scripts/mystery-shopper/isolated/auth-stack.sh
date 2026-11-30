#!/usr/bin/env bash
# Entorno AISLADO de autenticación real (orden t988u, C/D): PostgreSQL local + GoTrue (supabase/auth) + Mailpit.
# Todo en 127.0.0.1, secreto JWT aleatorio por ejecución, sin datos productivos, sin clientes, sin proveedores, USD 0.
# Uso: source <(scripts/mystery-shopper/isolated/auth-stack.sh)   -> exporta ISOLATED_AUTH_URL / ISOLATED_JWT_SECRET / ISOLATED_MAILPIT_URL
set -euo pipefail
HOME_DIR=${ISOLATED_HOME:-${RUNNER_TEMP:-/tmp}/atomivid-isolated}; mkdir -p "$HOME_DIR"/{bin,logs}; chmod 700 "$HOME_DIR"
AUTH_V=v2.199.0; AUTH_SHA=caf7471bab439765aa7ce82d929a71546d2265b22cb3854949138e5c3011856f
MAILPIT_V=v1.34.0; MAILPIT_SHA=af236b42f171b1c74f0ac5ff444f44d36f2f2ecc0134f5a2f1d4e307e56a0d2c
PGPORT=${ISOLATED_PGPORT:-55499}; AUTH_PORT=54329; SMTP_PORT=54325; MAIL_UI=54324
fetch() { # url sha out
  [ -f "$3" ] || curl -fsSL "$1" -o "$3"; echo "$2  $3" | sha256sum -c --quiet - >&2 || { echo "checksum incorrecto: $1" >&2; exit 1; }; }
fetch "https://github.com/supabase/auth/releases/download/$AUTH_V/auth-$AUTH_V-x86.tar.gz" "$AUTH_SHA" "$HOME_DIR/auth.tgz"
fetch "https://github.com/axllent/mailpit/releases/download/$MAILPIT_V/mailpit-linux-amd64.tar.gz" "$MAILPIT_SHA" "$HOME_DIR/mailpit.tgz"
[ -x "$HOME_DIR/bin/auth" ] || tar xzf "$HOME_DIR/auth.tgz" -C "$HOME_DIR/bin"
[ -x "$HOME_DIR/bin/mailpit" ] || tar xzf "$HOME_DIR/mailpit.tgz" -C "$HOME_DIR/bin" mailpit
# Puertos fijos: si otro entorno los ocupa, abortar (GoTrue admite SO_REUSEPORT y repartiría peticiones entre secretos distintos).
for port in $PGPORT $AUTH_PORT $SMTP_PORT $MAIL_UI; do ! (exec 3<>/dev/tcp/127.0.0.1/$port) 2>/dev/null || { echo "puerto $port ocupado: detén el entorno aislado anterior" >&2; exit 1; }; done
PG_BIN=${PG_BIN:-$(ls -d /usr/lib/postgresql/*/bin 2>/dev/null | sort -V | tail -1)}
[ -x "$PG_BIN/initdb" ] || { echo "Falta PostgreSQL (PG_BIN)" >&2; exit 1; }
PGDATA="$HOME_DIR/pgdata"
[ -d "$PGDATA" ] || "$PG_BIN/initdb" -D "$PGDATA" -U postgres --auth=trust >/dev/null
"$PG_BIN/pg_ctl" -D "$PGDATA" -o "-p $PGPORT -k $HOME_DIR -c listen_addresses=127.0.0.1" -l "$HOME_DIR/logs/pg.log" -w start >&2
psql -h 127.0.0.1 -p "$PGPORT" -U postgres -v ON_ERROR_STOP=0 -q >/dev/null 2>&1 <<SQL || true
create role supabase_auth_admin login password 'isolated-local-only' createrole;
create schema if not exists auth authorization supabase_auth_admin;
grant create on database postgres to supabase_auth_admin;
SQL
JWT=$(openssl rand -hex 32)
nohup "$HOME_DIR/bin/mailpit" --smtp "127.0.0.1:$SMTP_PORT" --listen "127.0.0.1:$MAIL_UI" > "$HOME_DIR/logs/mailpit.log" 2>&1 &
( export GOTRUE_DB_DRIVER=postgres DATABASE_URL="postgres://supabase_auth_admin:isolated-local-only@127.0.0.1:$PGPORT/postgres?search_path=auth&sslmode=disable" \
  GOTRUE_DB_MIGRATIONS_PATH="$HOME_DIR/bin/migrations" GOTRUE_API_HOST=127.0.0.1 PORT=$AUTH_PORT API_EXTERNAL_URL="http://127.0.0.1:$AUTH_PORT" \
  GOTRUE_SITE_URL=http://127.0.0.1:3100 GOTRUE_URI_ALLOW_LIST="http://127.0.0.1:3100/**,http://localhost:3100/**" GOTRUE_JWT_SECRET="$JWT" GOTRUE_JWT_EXP=3600 \
  GOTRUE_JWT_AUD=authenticated GOTRUE_JWT_ADMIN_ROLES=service_role GOTRUE_DISABLE_SIGNUP=false GOTRUE_EXTERNAL_EMAIL_ENABLED=true \
  GOTRUE_MAILER_AUTOCONFIRM=false GOTRUE_SMTP_HOST=127.0.0.1 GOTRUE_SMTP_PORT=$SMTP_PORT GOTRUE_SMTP_ADMIN_EMAIL=noreply@isolated.local \
  GOTRUE_SMTP_SENDER_NAME=AtomividIsolated GOTRUE_RATE_LIMIT_EMAIL_SENT=1000 GOTRUE_SECURITY_REFRESH_TOKEN_ROTATION_ENABLED=true
  nohup "$HOME_DIR/bin/auth" > "$HOME_DIR/logs/auth.log" 2>&1 & )
for i in $(seq 1 40); do curl -fsS "http://127.0.0.1:$AUTH_PORT/health" >/dev/null 2>&1 && curl -fsS "http://127.0.0.1:$MAIL_UI/api/v1/info" >/dev/null 2>&1 && break; sleep 0.5; done
curl -fsS "http://127.0.0.1:$AUTH_PORT/health" >&2
echo "export ISOLATED_AUTH_URL=http://127.0.0.1:$AUTH_PORT ISOLATED_MAILPIT_URL=http://127.0.0.1:$MAIL_UI ISOLATED_JWT_SECRET=$JWT"
