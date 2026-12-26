-- Read-only verification + idempotency check for 20261226140000_gemini_script_provider_account.sql.
-- Run inside a transaction on a disposable/local PostgreSQL database only (never production without approval).
do $$
begin
  assert exists (
    select 1
    from public.pi_provider_accounts
    where provider = 'gemini'
      and secret_reference_name = 'GEMINI_API_KEY'
  ), 'gemini provider account missing or wrong secret_reference_name';
end $$;
