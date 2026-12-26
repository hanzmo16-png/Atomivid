-- Fix unit_cost_usd for gemini USD-denominated supply policy (1 unit = USD 1.00, matching all other 'usd' providers).
-- Previously 0.0025 caused pi_submit_with_supply to divide reserved_usd (0.013) / 0.0025 = 5.20 units > 2.00 USD free.
-- Rollback: update public.pi_supply_policies set unit_cost_usd = 0.0025 where provider = 'gemini';
update public.pi_supply_policies
set unit_cost_usd = 1,
    updated_at = clock_timestamp()
where provider = 'gemini'
  and unit = 'usd'
  and unit_cost_usd <> 1;
