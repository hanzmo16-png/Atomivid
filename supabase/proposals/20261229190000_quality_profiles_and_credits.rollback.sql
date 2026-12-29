-- Rollback para supabase/migrations/20261229190000_quality_profiles_and_credits.sql
-- Solo revierte los objetos nuevos; no toca datos históricos ni precios de Stripe.

drop function if exists public.settle_production_credits(text, text, text, numeric);
drop function if exists public.reserve_production_credits(text, text, uuid, text, integer, numeric, integer, numeric, numeric);
drop function if exists public.release_wallet_credits(uuid, text, text, text, integer);
drop function if exists public.consume_wallet_credits(uuid, text, text, text, integer);
drop function if exists public.reserve_wallet_credits(uuid, text, text, text, integer);
drop function if exists public.grant_wallet_credits(uuid, integer, text, text, text);

drop table if exists public.production_credit_reservations;
drop table if exists public.credit_ledger_entries;
drop table if exists public.customer_credit_wallets;

drop trigger if exists trg_quote_snapshots_immutable on public.production_quote_snapshots;
drop function if exists public.block_quote_snapshot_mutation();
drop table if exists public.production_quote_snapshots;

alter table public.video_requests
  drop column if exists settlement_status,
  drop column if exists settled_actual_cost_usd,
  drop column if exists quoted_safe_cost_usd,
  drop column if exists quoted_credits,
  drop column if exists production_quality_profile;

do $$
begin
  if exists (select 1 from information_schema.tables where table_schema = 'public' and table_name = 'long_form_jobs') then
    alter table public.long_form_jobs
      drop column if exists settled_actual_cost_usd,
      drop column if exists quoted_safe_cost_usd,
      drop column if exists quoted_credits,
      drop column if exists production_quality_profile;
  end if;
  if exists (select 1 from information_schema.tables where table_schema = 'public' and table_name = 'podcast_episodes') then
    alter table public.podcast_episodes
      drop column if exists quoted_safe_cost_usd,
      drop column if exists quoted_credits,
      drop column if exists presenter_minutes,
      drop column if exists production_quality_profile;
  end if;
end $$;
