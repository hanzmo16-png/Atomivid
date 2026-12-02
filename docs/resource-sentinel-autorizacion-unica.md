# Resource Sentinel — solicitud única al propietario (2-dic-2026, revisión 18:40 UTC)

Esta lista recoge **todo** lo que necesita a Hans: acceso a Supabase o a consolas de proveedores, o una decisión
financiera. Ningún agente lo ejecuta sin autorización expresa. Presupuesto adicional: USD 0.

## Acciones del propietario

| # | Enlace | Acción exacta | Motivo | Riesgo | Resultado esperado |
|---|---|---|---|---|---|
| 1 | [Supabase → Database → Backups](https://supabase.com/dashboard/project/_/database/backups/scheduled) | Anotar la copia más reciente (o PITR). *Restore to new project* en un proyecto **de prueba**, nunca sobre producción. Ejecutar allí las consultas de la sección «Verificación» y `select count(*) from public.pi_paid_operations;`, y comparar con producción. | No hay ningún respaldo restaurable acreditado. Es requisito de cualquier SQL nuevo (A, B). | Ninguno sobre producción. Coste del proyecto de prueba según el plan de Supabase; borrarlo al terminar. | Respaldo restaurable acreditado: id/hora de la copia y comparación idéntica. |
| 2 | [OpenAI → Limits](https://platform.openai.com/settings/organization/limits) · [Anthropic → Limits](https://console.anthropic.com/settings/limits) | **C.** Fijar un tope mensual en ambas consolas. Crear claves de administración **de solo lectura de costos** y guardarlas como secretos (`OPENAI_ADMIN_KEY`, `ANTHROPIC_ADMIN_KEY`) en el repositorio. Decidir si «tope confirmado − gasto confirmado por la API de costos» cuenta como saldo verificable. | Ninguno de los dos tiene API de saldo, así que YouTube, Reels y Audio Podcast quedan en `BALANCE_ESTIMATED` para siempre y, por derivación, en `FREE_CAPACITY_UNKNOWN` y `ADMISSION_UNVERIFIED_OR_REFUSED`. | Bajo. Un tope de consola corta las llamadas al alcanzarse (es la protección buscada). Las claves solo leen costos. | Base para pasar OpenAI/Anthropic de ESTIMATED a un saldo derivado verificable (cambio de regla y código posterior, con revisión). |
| 3 | [PR #401](https://github.com/hanzmo16-png/Atomivid/pull/401) | Si su CI de GitHub no termina, fusionarlo tú o autorizarme a fusionarlo con la validación local documentada en la PR. | `BALANCE_STALE` volvió en producción el 2-dic: GitHub entrega `workflow_run` con 4-26 min de retraso. | Bajo. Solo cambia el workflow del observador (lecturas de saldo, USD 0). Se revierte con un `revert`. | Cada ciclo AQL (tick, despliegue o reloj nativo de #399) lee un saldo de ≤ 5 min. |
| 4 | [ElevenLabs → Usage](https://elevenlabs.io/app/usage) · [HeyGen → Billing](https://app.heygen.com/settings?nav=Billing) | **E.** Decidir el estado de los scripts manuales del propietario que pagan sin pasar por el ledger: `scripts/generate-music-library.ts`, `elevenlabs-ab-test.ts`, `voice-comparison.ts`, `audio-studio/ab-v4-turbo.ts`, `heygen-owner-trial.ts`. Opción recomendada: no ejecutarlos en producción, o hacerlo solo con un tope declarado en la política del proveedor. | Son el único gasto de ElevenLabs/HeyGen que el ledger común no ve. Impiden marcar esos proveedores como `covered`. | Ninguno si no se ejecutan. Su gasto sí aparece en el saldo REAL del proveedor. | Con la evidencia de #402 en producción, ElevenLabs y HeyGen pueden pasar a `covered` con una prueba que enumere sus caminos de pago. |
| 5 | (opcional) [PR #399](https://github.com/hanzmo16-png/Atomivid/pull/399) | Nada si Codex lo integra. #401 ya es compatible con su reloj nativo `23,53 * * * *` (lo comprueba la prueba). | Evitar dos relojes de AQL. | — | Un solo reloj de AQL y el observador lo acompaña. |
| 6 | — | **A** (opcional) y **B** (no recomendada), ver abajo. | Registro de saldos y cron de saldos de Vercel. | A: ninguno, es diagnóstico. B: el peor caso supera el tope aprobado de USD 1/mes. | A: quita `REGISTRY_UNAVAILABLE`. B: innecesario con #401. |

### A y B (requieren el paso 1)

- **A. `20261130150000_pi_balance_registry.sql`** (solo diagnóstico). Se aplica copiándolo a `supabase/migrations/`
  mediante PR y después con el workflow «Aplicar migración de Supabase» (`migration_file`, `respaldo_verificado=true`).
  Reversión: `supabase/proposals/20261130150000_pi_balance_registry.rollback.sql`.
- **B. `20261129190000_supply_cron_budget.sql`** y activar `SUPPLY_CRON_ENABLED`. Con #401 ya no es necesario.
  Recomendación: no autorizarlo. Reversión: `supabase/proposals/20261129190000_supply_cron_budget.rollback.sql`.

Ensayo en PostgreSQL 16.15 desechable (2-dic, 18:35 UTC, sin producción, USD 0):
`sentinel-pending-migrations-db.sh` **15/15 PASS** (aplica y revierte A, B y el contrato de Audio; ledger intacto);
`audio-supply-db.sh` **18/18 PASS**.

## Corrección: Podcast 3.0 ya tiene contrato de reserva (sustituye a la antigua decisión D)

El estudio Podcast 3.0 **no paga fuera de los topes**:
- Reserva en `podcast_studio_operations` antes de cada llamada.
- El disparador `podcast_studio_operations_cap` bloquea las políticas `__global__` y del proveedor. Rechaza la
  reserva si, sumada a todo el gasto de todos los productos (`pi_supply_spend`), supera los topes diarios o mensuales.
- `pi_supply_state` suma sus llamadas para la concurrencia y la cuota diaria compartidas.
- Los registros históricos no se tocan. Las filas inciertas (`uncertain`) y las reservadas cuentan siempre como
  gastadas hasta conciliarse.

Probado en PostgreSQL 16 desechable con `scripts/qa/cross-module-economics.sh`: **35 PASS / 0 FAIL**:
- techo global compartido en ambos sentidos;
- concurrencia cruzada;
- carrera real entre transacciones;
- idempotencia por clave (una repetición no reserva dos veces);
- cuota diaria compartida;
- reembolsos no conciliados.

Falta comprobar que ese contrato está instalado en producción. El PR #402 añade la prueba de solo lectura
(`studioContract`, `studioInSharedState`, `heygenPolicyFunded`) a la línea `SENTINEL_PRODUCTION_EVIDENCE` del
observador. No hace falta ningún contrato SQL nuevo.

## Verificación de solo lectura (para el paso 1, en el proyecto restaurado y en producción)

```sql
select version, name from supabase_migrations.schema_migrations
 where name ilike '%audio_supply%' or name ilike '%podcast_v3%' or name ilike '%supply_cron_budget%' or name ilike '%balance_registry%';
select n.nspname, p.proname from pg_proc p join pg_namespace n on n.oid = p.pronamespace
 where p.proname in ('pi_reserve_audio_supply','pi_audio_supply_usage','pi_studio_call_counts','podcast_studio_operations_cap','pi_supply_cron_try_debit');
select to_regclass('public.podcast_studio_operations') as studio_ledger,
       to_regclass('public.pi_supply_cron_budget_events') as cron_budget,
       to_regclass('public.pi_balance_registry') as balance_registry;
select provider, enabled, daily_cap_usd > 0 as daily_cap, monthly_cap_usd > 0 as monthly_cap, length(trim(evidence)) > 0 as evidence
  from public.pi_supply_policies order by provider;
```

Ninguna consulta modifica datos ni devuelve importes, claves o datos de clientes.

## Evidencia automática de producción

Desde `b516d18`, cada observación imprime `SENTINEL_PRODUCTION_EVIDENCE`. Última lectura conocida (2-dic):
`{"audioContract":"PRESENT","balanceRegistryTable":"ABSENT","cronBudgetTable":"ABSENT","globalPolicyFunded":true,"elevenlabsPolicyFunded":true}`.

- El contrato de Audio está instalado y las políticas `__global__` y `elevenlabs` tienen fondos y evidencia:
  `AUDIO_WHOLE_JOB_SUPPLY_UNAVAILABLE` queda resuelto en infraestructura.
- El registro de saldos y el presupuesto del cron no están aplicados (A/B).
