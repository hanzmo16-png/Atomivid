-- Configure bounded supply policy & authorized Fase 5 script sub-cap for independent «gemini» provider.
-- Strictly additive & idempotent; touches NO other provider (anthropic, elevenlabs, runway, recraft, podcast, reels intact).
-- Explicitly documents that available=2.00 USD is an authorized sub-cap inside Hans's USD 15.00 Fase 5 budget
-- (NOT an external Google Cloud prepaid balance reading).
-- Rollback:
--   delete from public.pi_capacity_snapshots where provider = 'gemini' and not exists (select 1 from public.pi_paid_operations where provider = 'gemini');
--   delete from public.pi_supply_policies where provider = 'gemini' and not exists (select 1 from public.pi_paid_operations where provider = 'gemini');

insert into public.pi_supply_policies(
  provider, enabled, unit, baseline, unit_cost_usd, daily_forecast,
  daily_cap_usd, monthly_cap_usd, max_concurrent, max_daily_calls, evidence
)
values (
  'gemini', true, 'usd', 2.00, 0.0025, 0.25,
  2.00, 10.00, 1, 30,
  'Authorized Fase 5 script sub-cap (<= USD 2.00/day within owner USD 15.00 cap, 2026-12-26). Rates verified at aistudio.google.com/docs/pricing (gemini-3.5-flash-lite $0.30/$2.50 per 1M). Not a Google prepaid balance.'
)
on conflict (provider) do nothing;

insert into public.pi_capacity_snapshots(provider, unit, available, health, reliability, status, checked_at)
select 'gemini', 'usd', 2.00, 'OK', 'manual_entry', 'GREEN', clock_timestamp()
where not exists (
  select 1 from public.pi_capacity_snapshots where provider = 'gemini' and unit = 'usd'
);
