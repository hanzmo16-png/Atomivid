-- 20261213200200_supply_fuse_values.sql — ACTIVA los fusibles diarios de anomalía (DECISIÓN DE HANS: los números son propuestos, no definitivos).
-- Requiere 20261213200000. Mientras fuse_* sea NULL rige el tope diario heredado. Deshacer: 20261213200200_supply_fuse_values.rollback.sql (vuelve a NULL).
-- No cambia daily_cap_usd, max_daily_calls, max_concurrent ni monthly_cap_usd (los topes MENSUALES siguen siendo los de hoy).
-- Referencia (gasto real 2026-12-13, ~1 episodio): global USD 20.08; heygen 10.17, elevenlabs 4.90, recraft 4.17; llamadas: elevenlabs 104,
-- recraft 119, heygen 23. Propuesta ≈ 3–5× un día de 2 episodios.
begin;
update public.pi_supply_policies set fuse_daily_usd = 150, fuse_daily_calls = null where provider = '__global__';
update public.pi_supply_policies set fuse_daily_usd = 100, fuse_daily_calls = 400  where provider = 'heygen';
update public.pi_supply_policies set fuse_daily_usd = 60,  fuse_daily_calls = 3000 where provider = 'elevenlabs';
update public.pi_supply_policies set fuse_daily_usd = 40,  fuse_daily_calls = 2000 where provider = 'recraft';
update public.pi_supply_policies set fuse_daily_usd = 40,  fuse_daily_calls = 400  where provider = 'anthropic';
update public.pi_supply_policies set fuse_daily_usd = 40,  fuse_daily_calls = 800  where provider = 'openai';
update public.pi_supply_policies set fuse_daily_usd = 40,  fuse_daily_calls = 100  where provider = 'runway';
commit;
