#!/usr/bin/env bash
# Executable integration test for supabase/migrations/20261224050000_vision_review_budget.sql
# Runs ONLY against an explicit disposable local PostgreSQL instance (TEST_DATABASE_URL).
# Refuses to run against remote/production hosts unless ALLOW_DISPOSABLE_HOST=1.
set -euo pipefail

DB_URL="${TEST_DATABASE_URL:-}"
if [[ -z "$DB_URL" ]]; then
  echo "ERROR: Set TEST_DATABASE_URL to a disposable local PostgreSQL database." >&2
  exit 2
fi
if [[ "${ALLOW_DISPOSABLE_HOST:-0}" != "1" ]] && ! [[ "$DB_URL" =~ (localhost|127\.0\.0\.1) ]]; then
  echo "ERROR: Refusing to run against non-local host without ALLOW_DISPOSABLE_HOST=1." >&2
  exit 2
fi
command -v psql >/dev/null || { echo "ERROR: psql is required." >&2; exit 2; }

MIGRATION="supabase/migrations/20261224050000_vision_review_budget.sql"
ROLLBACK="supabase/proposals/20261224050000_vision_review_budget.rollback.sql"
REQ_ID="2039d475-ab8a-496d-9d4d-51d48f1dc044"

echo "=== 1. Ensure service_role / anon / authenticated roles exist (disposable DB only) ==="
psql "$DB_URL" -v ON_ERROR_STOP=1 <<'SQL'
do $$
begin
  if not exists (select 1 from pg_roles where rolname = 'anon') then create role anon nologin; end if;
  if not exists (select 1 from pg_roles where rolname = 'authenticated') then create role authenticated nologin; end if;
  if not exists (select 1 from pg_roles where rolname = 'service_role') then create role service_role nologin bypassrls; end if;
end $$;
SQL

echo "=== 2. Apply migration ==="
psql "$DB_URL" -v ON_ERROR_STOP=1 -f "$MIGRATION"

echo "=== 3. Verify RLS & role isolation (anon/authenticated denied) ==="
psql "$DB_URL" -v ON_ERROR_STOP=1 <<SQL
do \$\$
begin
  if exists (
    select 1 from pg_tables
     where schemaname = 'public'
       and tablename in ('pi_vision_review_reservations', 'pi_vision_review_cache')
       and rowsecurity = false
  ) then
    raise exception 'RLS must be enabled on both vision tables';
  end if;
  if has_table_privilege('anon', 'public.pi_vision_review_reservations', 'SELECT')
     or has_table_privilege('authenticated', 'public.pi_vision_review_reservations', 'SELECT')
     or has_table_privilege('anon', 'public.pi_vision_review_cache', 'SELECT')
     or has_table_privilege('authenticated', 'public.pi_vision_review_cache', 'SELECT') then
    raise exception 'anon/authenticated must NOT have direct table privileges';
  end if;
end \$\$;
SQL

echo "=== 4. Test real cross-process concurrency (6 parallel psql workers vs cap of 2) ==="
TMP_DIR="$(mktemp -d)"
trap 'rm -rf "$TMP_DIR"' EXIT
for i in 1 2 3 4 5 6; do
  KEY="$(printf '%064d' "$i")"
  (
    psql "$DB_URL" -Atq -v ON_ERROR_STOP=1 -c \
      "select public.pi_vision_budget_try_reserve('$REQ_ID'::uuid, '$KEY', 'anthropic', 'claude-sonnet-5', 0.02, 2, 0.02, 0.45, 60)->>'admit';" \
      > "$TMP_DIR/r$i.txt"
  ) &
done
wait
ADMITTED="$(grep -h '^true$' "$TMP_DIR"/r*.txt | wc -l | tr -d ' ')"
echo "ADMITTED=$ADMITTED (expected 2)"
test "$ADMITTED" -eq 2

echo "=== 5. Test idempotency, settle_and_cache atomicity, invalid input rollback, lease expiry & mark_uncertain ==="
psql "$DB_URL" -v ON_ERROR_STOP=1 <<SQL
do \$\$
declare
  v_k1 text := lpad('1', 64, '0');
  v_k7 text := lpad('7', 64, '0');
  v_k8 text := lpad('8', 64, '0');
  v_res jsonb;
  v_req2 uuid := '11111111-1111-4111-8111-111111111111';
begin
  -- Invalid settle_and_cache must fail cleanly without committing reservation.
  v_res := public.pi_vision_budget_settle_and_cache('$REQ_ID'::uuid, v_k1, 0.003, 'BAD_OUTCOME', '{}'::jsonb);
  if (v_res->>'ok')::boolean then raise exception 'Expected invalid outcome rejection'; end if;

  -- Re-reserve same key on new request -> commit atomically -> re-reserve denied (ALREADY_COMMITTED).
  v_res := public.pi_vision_budget_try_reserve(v_req2, v_k7, 'anthropic', 'claude-sonnet-5', 0.02, 5, 0.02, 0.45, 60);
  if not (v_res->>'admit')::boolean then raise exception 'Expected admit true for k7'; end if;
  v_res := public.pi_vision_budget_settle_and_cache(
    v_req2, v_k7, 0.0031, 'RECOMMEND_APPROVE_HUMAN_REQUIRED',
    jsonb_build_object('cacheKey', v_k7, 'outcome', 'RECOMMEND_APPROVE_HUMAN_REQUIRED', 'autoApproved', false)
  );
  if not (v_res->>'ok')::boolean then raise exception 'Expected settle_and_cache ok'; end if;
  v_res := public.pi_vision_budget_try_reserve(v_req2, v_k7, 'anthropic', 'claude-sonnet-5', 0.02, 5, 0.02, 0.45, 60);
  if v_res->>'reason' <> 'ALREADY_COMMITTED' then raise exception 'Expected ALREADY_COMMITTED, got %', v_res; end if;

  -- Verify lease expiry reclamation keeps exposure in cap and blocks double spend.
  v_res := public.pi_vision_budget_try_reserve(v_req2, v_k8, 'anthropic', 'claude-sonnet-5', 0.02, 5, 0.02, 0.45, 30);
  update public.pi_vision_review_reservations set lease_expires_at = now() - interval '5 minutes'
   where request_id = v_req2 and cache_key = v_k8;
  v_res := public.pi_vision_budget_reclaim_abandoned(v_req2);
  if (v_res->>'reclaimed')::int <> 1 then raise exception 'Expected 1 reclaimed lease'; end if;
  v_res := public.pi_vision_budget_try_reserve(v_req2, v_k8, 'anthropic', 'claude-sonnet-5', 0.02, 5, 0.02, 0.45, 30);
  if v_res->>'reason' <> 'BILLING_UNCERTAIN' then raise exception 'Expected BILLING_UNCERTAIN after expiry'; end if;

  -- Verify cache read-back.
  v_res := public.pi_vision_cache_get_all(v_req2);
  if not (v_res ? v_k7) then raise exception 'Expected k7 in pi_vision_cache_get_all'; end if;
end \$\$;
SQL

echo "=== 6. Test rollback and clean reapply ==="
psql "$DB_URL" -v ON_ERROR_STOP=1 -f "$ROLLBACK"
psql "$DB_URL" -v ON_ERROR_STOP=1 -f "$MIGRATION"
psql "$DB_URL" -v ON_ERROR_STOP=1 -f "$ROLLBACK"
echo "POSTGRES_INTEGRATION_PASS"
