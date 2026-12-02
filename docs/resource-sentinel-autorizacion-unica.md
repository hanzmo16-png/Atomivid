# Resource Sentinel — solicitud única al propietario (2-dic-2026)

Todo lo que sigue requiere a Hans: acceso a Supabase, a las consolas de proveedores o una decisión financiera.
Nada de esto lo ejecuta un agente sin la autorización expresa de abajo. Presupuesto adicional: USD 0.

## Corrección importante sobre el contrato de Audio

`scripts/backup/README.md` (Codex, commit `326a1ade`, 29-nov) registra una inspección de solo lectura de producción:
**la migración del contrato de Audio ya figura aplicada** (versión `20261127135449`, nombre
`audio_supply_authorization_contract_20261127050646`) y sus tres funciones existen, con `search_path` explícito y
EXECUTE solo para `postgres`/`service_role`. En los informes anteriores la consideré «no aplicada». No hay ningún
registro en `apply-supabase-migration.yml` (su última ejecución es del 31-oct): se aplicó por otra vía el 27-nov.
`src/lib/audio-studio/paid-supply-port.ts:54` ya llama a `pi_reserve_audio_supply`.
Consecuencia: **no hay que aplicarla. Hay que verificarla** (paso 1). `ledger-coverage.ts` sigue marcando
`elevenlabs` como `gap`, y no lo cambio hasta tener esa verificación de primera mano.

## Evidencia automática de producción (2-dic-2026, PR #398)

Desde `b516d18`, cada observación de saldos imprime en su log una línea de solo lectura. La primera lectura dio:
`SENTINEL_PRODUCTION_EVIDENCE {"audioContract":"PRESENT","balanceRegistryTable":"ABSENT","cronBudgetTable":"ABSENT","globalPolicyFunded":true,"elevenlabsPolicyFunded":true}`

- **Contrato de Audio: instalado.** No hay que aplicarlo. `AUDIO_WHOLE_JOB_SUPPLY_UNAVAILABLE` queda resuelto en infraestructura: el contrato existe y las políticas `__global__` y `elevenlabs` tienen topes y evidencia.
- **Registro de saldos y presupuesto del cron: no aplicados.** Coincide con la decisión pendiente A/B.
- **Cobertura del ledger:**
  - ElevenLabs y HeyGen siguen en `gap` por una causa distinta a la anterior: el **Podcast 3.0** (`podcast/v3/adapters.ts`) paga a ambos a través de `podcast_studio_operations`, fuera de `pi_paid_operations`/`pi_supply_job_reservations`.
  - Integrarlo exige un contrato SQL nuevo, equivalente al de Audio. Es la decisión D.

## Paso 1 — Verificación de solo lectura (opcional ahora: la evidencia automática ya cubre el contrato y las políticas)

Supabase → proyecto de producción → *SQL Editor*. Ejecutar y pegar el resultado en el canal:

```sql
select version, name from supabase_migrations.schema_migrations
 where name ilike '%audio_supply%' or name ilike '%supply_cron_budget%' or name ilike '%balance_registry%';
select n.nspname, p.proname from pg_proc p join pg_namespace n on n.oid = p.pronamespace
 where p.proname in ('pi_reserve_audio_supply','pi_audio_supply_usage','reserve_supply_envelope','submit_before_audio','pi_supply_cron_try_debit');
select to_regclass('public.pi_audio_supply_authorizations') as audio_auth,
       to_regclass('public.pi_supply_cron_budget_events') as cron_budget,
       to_regclass('public.pi_balance_registry') as balance_registry;
select provider, enabled, daily_cap_usd > 0 as daily_cap, monthly_cap_usd > 0 as monthly_cap, length(trim(evidence)) > 0 as evidence
  from public.pi_supply_policies order by provider;
```

Ninguna consulta modifica datos ni devuelve importes, claves o datos de clientes.

## Paso 2 — Respaldo restaurable (requisito de cualquier SQL nuevo)

Supabase → producción → *Database → Backups* ([supabase.com/dashboard](https://supabase.com/dashboard)):
1. Confirmar que existen copias diarias o PITR y anotar la fecha y hora de la más reciente.
2. *Restore to new project* (o PITR a un proyecto nuevo) en un proyecto **de prueba**. Nunca sobre producción.
3. En el proyecto restaurado, ejecutar las consultas del paso 1 y `select count(*) from public.pi_paid_operations;`.
   Deben coincidir con producción en ese instante.
4. Anotar en el canal: id o hora de la copia, proyecto de prueba y resultado de la comparación.

Con eso queda acreditado un respaldo restaurable. Ningún agente puede hacerlo sin acceso a la cuenta de Supabase:
en este repositorio no hay credencial de lectura de base de datos y el README de respaldo lo declara bloqueado.

## Paso 3 — Autorizaciones (marcar las que se aprueban)

- [ ] **A. Aplicar `20261130150000_pi_balance_registry.sql`** (registro de saldos, solo diagnóstico).
  - Requisito: pasos 1 y 2.
  - Cómo: copiar el archivo de `supabase/proposals/` a `supabase/migrations/` mediante PR, y después el workflow
    «Aplicar migración de Supabase» con ese archivo y `respaldo_verificado=true`.
  - Reversión: `supabase/proposals/20261130150000_pi_balance_registry.rollback.sql`.
  - Efecto: quita `REGISTRY_UNAVAILABLE`. No crea saldo REAL.
- [ ] **B. Aplicar `20261129190000_supply_cron_budget.sql` y activar el cron de saldos de Vercel.**
  - Reversión: `supabase/proposals/20261129190000_supply_cron_budget.rollback.sql`.
  - Atención: con `maxDuration = 1 s` el tick probablemente no termina. Para que funcione hay que subirlo, y su peor
    caso supera el tope aprobado de USD 1/mes. Con el observador disparado por cada ciclo AQL (PR #396) **ya no es
    imprescindible**. Recomendación: no autorizarlo por ahora.
- [ ] **C. OpenAI y Anthropic (sin API de saldo).** Fijar un tope mensual en
  [OpenAI → Limits](https://platform.openai.com/settings/organization/limits) y
  [Anthropic → Limits](https://console.anthropic.com/settings/limits), y decidir si
  «tope confirmado − gasto confirmado por la API de costos» cuenta como saldo verificable.
  - Requiere claves de administración de solo lectura de costos y un cambio de regla. Sin esto, todo producto que use
    estos proveedores queda en `BALANCE_ESTIMATED` de forma permanente.

- [ ] **D. Integrar el Podcast 3.0 en el ledger común.**
  - Qué es: diseñar y aplicar, con respaldo, un contrato de reserva para episodios del estudio, como el de Audio. Así sus llamadas a ElevenLabs y HeyGen pasan por `pi_*`.
  - Es requisito para pasar esos proveedores a `covered` y quitar `CROSS_PRODUCT_LEDGER_UNVERIFIED` del Podcast audiovisual.
  - Sin esta decisión no se toca: es una ruta de cobro en producción.

## Ensayo ya hecho (USD 0, sin producción)

`scripts/qa/sentinel-pending-migrations-db.sh` sobre PostgreSQL 16 desechable aplica y revierte las tres
migraciones: **15/15 PASS**, ledger intacto y esquema previo restaurado. `scripts/qa/audio-supply-db.sh`: **18/18 PASS**.
