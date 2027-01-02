-- 20261213200200_supply_fuse_values.rollback.sql — vuelve a los topes diarios heredados (fuse_* = NULL). No toca ninguna otra columna.
begin;
update public.pi_supply_policies set fuse_daily_usd = null, fuse_daily_calls = null
 where provider in ('__global__','heygen','elevenlabs','recraft','anthropic','openai','runway');
commit;
