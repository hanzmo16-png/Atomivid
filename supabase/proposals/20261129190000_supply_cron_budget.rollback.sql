-- Reversión de 20261129190000_supply_cron_budget.sql (presupuesto del cron /api/cron/supply).
-- Antes: SUPPLY_CRON_ENABLED distinto de "true" (la ruta responde DISABLED y no escribe aquí).
-- Solo elimina los dos objetos NUEVOS de esa migración; no toca ledger, reservas, políticas ni snapshots.
-- Ensayada en PostgreSQL desechable: scripts/qa/sentinel-pending-migrations-db.sh.
drop function if exists public.pi_supply_cron_try_debit(text, timestamptz, text, integer, numeric, numeric);
drop table if exists public.pi_supply_cron_budget_events;
