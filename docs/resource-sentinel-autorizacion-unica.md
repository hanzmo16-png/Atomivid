# Resource Sentinel — solicitud única al propietario (3-dic-2026, revisión 04:50 UTC)

Esta lista recoge **todo** lo que todavía necesita a Hans. Ningún agente lo ejecuta sin autorización expresa.
Presupuesto adicional: USD 0. **B sigue sin autorizar.**

| Decisión | Estado |
|---|---|
| A | **Aplicada en producción** el 3-dic a las 04:38 UTC ([run 47036681962](https://github.com/hanzmo16-png/Atomivid/actions/runs/47036681962)): `balanceRegistryTable=PRESENT`. Antes: respaldo restaurable verificado (`db-backups/production/20261203T040301Z`, [#409](https://github.com/hanzmo16-png/Atomivid/pull/409), `docs/respaldo-base-de-datos.md`), revisión independiente (un bloqueo corregido), CI 26/26 y reversión documentada en [#405](https://github.com/hanzmo16-png/Atomivid/pull/405#issuecomment-7367229379). |
| C | Integrada (#407). `UNVERIFIED / LIMIT_NOT_DECLARED` hasta la acción 1. |
| D | Integrada (#406, #402). Contrato del estudio en producción. HeyGen está `covered`; ElevenLabs espera la acción 2. |
| Respaldo | Mecanismo en `main` (`db-backup-verify`, ejecución manual). Volcado lógico cifrado en un bucket privado de Storage, restauración aislada y equivalencia verificadas. |

## Acciones del propietario

| # | Enlace | Acción exacta | Motivo | Riesgo | Resultado esperado |
|---|---|---|---|---|---|
| 1 | [OpenAI → Limits](https://platform.openai.com/settings/organization/limits) · [OpenAI → Admin keys](https://platform.openai.com/settings/organization/admin-keys) · [Anthropic → Limits](https://console.anthropic.com/settings/limits) · [Anthropic → Admin keys](https://console.anthropic.com/settings/admin-keys) · [Secretos y variables](https://github.com/hanzmo16-png/Atomivid/settings/secrets/actions) | **C.** Fijar el tope mensual en cada consola. Crear una clave de administración **de solo lectura de costos** y guardarla como secreto `OPENAI_ADMIN_KEY` / `ANTHROPIC_ADMIN_KEY`. Crear las variables `OPENAI_MONTHLY_LIMIT_USD` / `ANTHROPIC_MONTHLY_LIMIT_USD` con ese mismo tope. | Sin API de saldo, YouTube, Reels y Audio Podcast quedan en `BALANCE_ESTIMATED`. | Bajo: el tope corta al alcanzarse y las claves solo leen costos. | `SENTINEL_COST_VERIFICATION` → `VERIFIED_HEADROOM`. |
| 2 | [ElevenLabs → Usage](https://elevenlabs.io/app/usage) | **E.** Decidir qué hacer con los 5 scripts manuales que pagan sin ledger: `generate-music-library`, `elevenlabs-ab-test`, `voice-comparison`, `audio-studio/ab-v4-turbo` y `produce-long-form-video` en modo real. Recomendado: no ejecutarlos con las claves de producción. | Es lo único que impide pasar ElevenLabs a `covered` (`paid-paths.test.ts`). | Ninguno si no se ejecutan. | ElevenLabs `covered`. |
| 3 | Gestor de contraseñas del propietario | Si alguna vez se **rota la contraseña de la base**, guardar la anterior: los respaldos cifrados existentes solo se descifran con ella. Opcional: descargar periódicamente un respaldo de `db-backups` a un lugar fuera de Supabase. | El respaldo vive en el mismo proyecto: sirve para revertir migraciones o errores de datos, no ante la pérdida del proyecto. | Ninguno. | Respaldo utilizable también tras rotar la contraseña o perder el proyecto. |
| 4 | Panel / SQL de solo lectura en Supabase | Solo si aparecen cobros inciertos del estudio Podcast 3.0: comprobar en el uso del proveedor si se cobró y, con autorización expresa, pasar la fila a `settled` (importe real) o `released` (0). | No existe todavía una herramienta de conciliación del estudio. | Escritura financiera: solo con autorización y respaldo previo (`db-backup-verify`). | Episodio desbloqueado sin doble cobro. |

## Para Codex (no del propietario)

- **El reloj nativo de AQL no dispara.** Desde que #399 retiró el tick de Vercel no hay ningún ciclo `schedule`
  (tampoco los crons del observador): GitHub no entrega los eventos programados del repositorio. AQL solo corre con
  despliegues.
- **El veredicto de `layout-video-podcast-1440` cambió sin que cambiara la medida.** Con `targets<44=20` pasó en una
  docena de ciclos y falló en el de `9c5761c6`, cuyo diff no toca la interfaz.

### A y B

- **A. `supabase/migrations/20261130150000_pi_balance_registry.sql`: APLICADA** el 3-dic a las 04:38 UTC con el workflow
  «Aplicar migración de Supabase» (`respaldo_verificado=true`), tras el respaldo verificado.
  Reversión: `supabase/proposals/20261130150000_pi_balance_registry.rollback.sql`.
- **B. NO AUTORIZADA** (`20261129190000_supply_cron_budget.sql` y `SUPPLY_CRON_ENABLED`). No se activa ningún cron
  adicional de Vercel. Reversión: `supabase/proposals/20261129190000_supply_cron_budget.rollback.sql`.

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
