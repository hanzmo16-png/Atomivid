-- Registro de saldos por proveedor con ORIGEN explícito. Decisión A, aprobada por el propietario el 2-dic-2026,
-- CONDICIONADA a un respaldo restaurable de producción verificado. Estar en supabase/migrations/ NO la aplica: solo
-- el workflow manual «Aplicar migración de Supabase» con migration_file=este archivo y respaldo_verificado=true.
-- Solo CREATE sobre objetos NUEVOS: no altera, borra ni actualiza tablas existentes
-- (el único ALTER habilita RLS en la tabla nueva). No inserta filas: la tabla nace vacía.
-- No aplicar sin respaldo restaurable verificado (scripts/backup/README.md: gate de producción). Reversión:
-- supabase/proposals/20261130150000_pi_balance_registry.rollback.sql
--
-- Semántica (src/lib/supply/balance-registry.ts):
--   manual_observation / estimated: nunca son saldo confirmado; el Sentinel las ve como ESTIMATED y solo
--     para proveedores sin ninguna lectura en pi_capacity_snapshots.
--   api_confirmed: exige evidence_ref; en el registro es DIAGNÓSTICO (motivo CONFIRMED). Esta tabla admite
--     escritura humana, así que nunca crea saldo REAL: el saldo que autoriza gasto sigue siendo la lectura
--     del observador con credenciales en pi_capacity_snapshots.
--   credit_kind = 'subscription' no cuenta mientras no sea api_confirmed.

create table if not exists public.pi_balance_registry (
  id bigint generated always as identity primary key,
  provider text not null check (provider in ('openai', 'anthropic', 'elevenlabs', 'heygen')),
  amount numeric(14, 4) not null check (amount >= 0 and amount <= 1000000000),
  currency text not null check (currency in ('USD', 'CREDITS', 'CHARACTERS')),
  origin text not null check (origin in ('manual_observation', 'api_confirmed', 'estimated')),
  credit_kind text not null default 'prepaid' check (credit_kind in ('prepaid', 'subscription')),
  observed_at timestamptz not null,
  recorded_by text not null check (char_length(btrim(recorded_by)) between 1 and 120),
  expires_at timestamptz not null,
  provider_health text check (provider_health in ('OK', 'DEGRADED', 'DOWN')),
  evidence_ref text check (evidence_ref is null or char_length(evidence_ref) <= 300),
  created_at timestamptz not null default now(),
  constraint pi_balance_registry_expiry_after_observation check (expires_at > observed_at),
  constraint pi_balance_registry_not_future check (observed_at <= created_at + interval '5 minutes'),
  constraint pi_balance_registry_usd_only_for_no_api check (provider not in ('openai', 'anthropic') or currency = 'USD'),
  constraint pi_balance_registry_health_only_api check (origin = 'api_confirmed' or provider_health is null),
  constraint pi_balance_registry_api_needs_evidence check (origin <> 'api_confirmed' or char_length(btrim(coalesce(evidence_ref, ''))) > 0)
);

create index if not exists pi_balance_registry_provider_observed_idx
  on public.pi_balance_registry (provider, observed_at desc);

alter table public.pi_balance_registry enable row level security;
revoke all on public.pi_balance_registry from anon, authenticated, service_role;
grant select, insert on public.pi_balance_registry to service_role;

comment on table public.pi_balance_registry is
  'Saldos por proveedor con origen. manual_observation/estimated NUNCA son saldo confirmado. Solo api_confirmed vigente cuenta. Append-only.';

-- Append-only: el historial no se corrige; una corrección es una fila nueva.
create or replace function public.pi_balance_registry_append_only()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  raise exception 'pi_balance_registry is append-only';
end;
$$;

create or replace trigger pi_balance_registry_no_update_delete
  before update or delete on public.pi_balance_registry
  for each row execute function public.pi_balance_registry_append_only();

-- created_at lo fija el servidor (no el escritor), y con él se rechaza una observación futura: el CHECK
-- not_future solo es fiable si created_at no se puede falsear.
create or replace function public.pi_balance_registry_stamp()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.created_at := now();
  if new.observed_at > new.created_at + interval '5 minutes' then
    raise exception 'pi_balance_registry: observed_at is in the future';
  end if;
  return new;
end;
$$;

create or replace trigger pi_balance_registry_stamp_insert
  before insert on public.pi_balance_registry
  for each row execute function public.pi_balance_registry_stamp();

-- TRUNCATE: lo impide el «revoke all» de arriba (service_role solo recupera select e insert; anon y authenticated nada).
-- No se crea un disparador de sentencia: el escáner de apply-supabase-migration.ts rechaza cualquier línea con la
-- palabra «truncate» y el archivo no podría aplicarse (revisión independiente de #405).
-- Las dos funciones son de disparador (no se pueden llamar como RPC); aun así se retira EXECUTE de los roles de la API.
revoke all on function public.pi_balance_registry_append_only() from public, anon, authenticated;
revoke all on function public.pi_balance_registry_stamp() from public, anon, authenticated;
