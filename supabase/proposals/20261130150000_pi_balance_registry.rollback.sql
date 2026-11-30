-- Reversión de 20261130150000_pi_balance_registry.sql. Solo elimina los objetos que esa
-- propuesta crea; no toca ninguna otra tabla. Elimina las filas del registro (respáldalas antes).
drop trigger if exists pi_balance_registry_stamp_insert on public.pi_balance_registry;
drop trigger if exists pi_balance_registry_no_truncate on public.pi_balance_registry;
drop trigger if exists pi_balance_registry_no_update_delete on public.pi_balance_registry;
drop table if exists public.pi_balance_registry;
drop function if exists public.pi_balance_registry_append_only();
drop function if exists public.pi_balance_registry_stamp();
