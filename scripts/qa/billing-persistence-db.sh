#!/usr/bin/env bash
# Disposable local PostgreSQL 16 verification for Atomivid billing persistence.
# Never reads project .env or connects to any remote database. External cost: USD 0.
set -euo pipefail

R=$(git -C "$(dirname "$0")" rev-parse --show-toplevel)
if [[ -n "${1:-}" ]]; then
  W="$1"
  CLEAN_W=0
else
  W=$(mktemp -d /tmp/atomivid-billing-pg.XXXXXX)
  CLEAN_W=1
fi
P=${2:-55644}

if [[ -n "${PG_BIN:-}" ]]; then
  PB="$PG_BIN"
elif [[ -x /usr/lib/postgresql/16/bin/initdb ]]; then
  PB=/usr/lib/postgresql/16/bin
elif command -v pg_config >/dev/null 2>&1; then
  PB=$(pg_config --bindir)
else
  echo "ERROR: PostgreSQL binaries not found. Set PG_BIN." >&2
  exit 1
fi

mkdir -p "$W/run" "$W/logs"
"$PB/initdb" -D "$W/pg" -U postgres --auth=trust --encoding=UTF8 --locale=C.UTF-8 >/dev/null
"$PB/pg_ctl" -D "$W/pg" -o "-p $P -k $W/run -c listen_addresses=''" -l "$W/logs/pg.log" -w start >/dev/null

cleanup() {
  "$PB/pg_ctl" -D "$W/pg" -m fast stop >/dev/null 2>&1 || true
  if [[ "$CLEAN_W" == "1" ]]; then
    rm -rf "$W"
  fi
}
trap cleanup EXIT

PS=("$PB/psql" -h "$W/run" -p "$P" -U postgres -d postgres -v ON_ERROR_STOP=1 -q)

# 1. Apply Supabase local role/auth stubs + existing 0003_billing.sql + new local persistence migration.
"${PS[@]}" -f "$R/scripts/harness/e2e/infra/stubs.sql" >/dev/null
"${PS[@]}" -f "$R/supabase/migrations/0003_billing.sql" >/dev/null
"${PS[@]}" -f "$R/supabase/migrations/20261222230000_billing_financial_persistence.sql" >/dev/null

# 2. Run multi-connection Node/pg adversarial & concurrency verification against real PostgreSQL 16.
PGHOST="$W/run" PGPORT="$P" PGUSER=postgres PGDATABASE=postgres \
  node --import tsx "$R/scripts/qa/billing-persistence-postgres.ts"

# 3. Verify exact reversible rollback preserves public.subscriptions and drops all 7 RPCs + 2 tables.
SUB_COUNT_BEFORE=$("${PS[@]}" -tA -c "select count(*) from public.subscriptions;")
"${PS[@]}" -f "$R/supabase/proposals/20261222230000_billing_financial_persistence.rollback.sql" >/dev/null

REMAINING_OBJS=$("${PS[@]}" -tA -c "
  select (
    (select count(*) from information_schema.tables
      where table_schema = 'public'
        and table_name in ('billing_checkout_attempts', 'stripe_webhook_events'))
    +
    (select count(*) from pg_proc p
      join pg_namespace n on n.oid = p.pronamespace
     where n.nspname = 'public'
       and p.proname like 'billing_%')
  );
")
SUB_COUNT_AFTER=$("${PS[@]}" -tA -c "select count(*) from public.subscriptions;")

if [[ "$REMAINING_OBJS" != "0" ]]; then
  echo "FAIL: rollback left $REMAINING_OBJS billing persistence objects behind" >&2
  exit 1
fi
if [[ "$SUB_COUNT_BEFORE" != "$SUB_COUNT_AFTER" ]]; then
  echo "FAIL: rollback altered public.subscriptions count ($SUB_COUNT_BEFORE -> $SUB_COUNT_AFTER)" >&2
  exit 1
fi

# 4. Verify clean re-application of the migration after rollback.
"${PS[@]}" -f "$R/supabase/migrations/20261222230000_billing_financial_persistence.sql" >/dev/null
REAPPLIED_OBJS=$("${PS[@]}" -tA -c "
  select (
    (select count(*) from information_schema.tables
      where table_schema = 'public'
        and table_name in ('billing_checkout_attempts', 'stripe_webhook_events'))
    +
    (select count(*) from pg_proc p
      join pg_namespace n on n.oid = p.pronamespace
     where n.nspname = 'public'
       and p.proname like 'billing_%')
  );
")
if [[ "$REAPPLIED_OBJS" != "9" ]]; then
  echo "FAIL: expected 9 billing persistence objects (2 tables + 7 RPCs) after re-apply, got $REAPPLIED_OBJS" >&2
  exit 1
fi

echo "PASS: rollback preserved public.subscriptions ($SUB_COUNT_AFTER rows), dropped all 9 objects, and re-applied cleanly (9 objects)."
