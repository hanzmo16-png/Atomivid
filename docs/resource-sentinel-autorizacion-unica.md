# Resource Sentinel — solicitud única al propietario (2-dic-2026, revisión 22:20 UTC)

Esta lista recoge **todo** lo que todavía necesita a Hans: acceso a Supabase, a consolas de proveedores o a la
configuración del repositorio. Ningún agente lo ejecuta sin autorización expresa. Presupuesto adicional: USD 0.

**Autorizado por el propietario el 2-dic-2026:** A (registro de saldos, condicionada a respaldo verificado), C
(verificación de límites y consumo confirmado) y D (contrato financiero de Podcast 3.0). **B no autorizada.**

| Decisión | Estado técnico |
|---|---|
| A | #405: la migración está en `supabase/migrations/`, con reversión, ensayada 15/15. **No aplicada**: falta el respaldo (acción 1). |
| C | #407: verificación implementada y conectada al observador. Queda `UNVERIFIED` hasta que existan las claves y los topes (acción 2). |
| D | #406: corrige el doble cobro posible en Podcast 3.0 y enumera, con prueba, todos los caminos de pago de ElevenLabs y HeyGen. #402: evidencia de instalación en producción. |
| Observador | #401 integrado: cada ciclo AQL (despliegue, reloj nativo de #399) tiene su lectura de saldos de ≤ 5 min. |

## Acciones del propietario

| # | Enlace | Acción exacta | Motivo | Riesgo | Resultado esperado |
|---|---|---|---|---|---|
| 1 | [Supabase → Database → Backups](https://supabase.com/dashboard/project/_/database/backups/scheduled) | Anotar la copia más reciente (o PITR). *Restore to new project* en un proyecto **de prueba**, nunca sobre producción. Ejecutar allí las consultas de la sección «Verificación» y `select count(*) from public.pi_paid_operations;`, y comparar con producción. Pegar el resultado en el canal. | No hay respaldo restaurable acreditado (gate BLOQUEADO en `scripts/backup/README.md`). Sin él no se aplica la decisión A ni ningún SQL nuevo. | Ninguno sobre producción. Coste del proyecto de prueba según el plan de Supabase; borrarlo al terminar. | Respaldo acreditado. Después, el workflow [«Aplicar migración de Supabase»](https://github.com/hanzmo16-png/Atomivid/actions/workflows/apply-supabase-migration.yml) con `migration_file=20261130150000_pi_balance_registry.sql` y `respaldo_verificado=true`. |
| 2 | [OpenAI → Limits](https://platform.openai.com/settings/organization/limits) · [OpenAI → Admin keys](https://platform.openai.com/settings/organization/admin-keys) · [Anthropic → Limits](https://console.anthropic.com/settings/limits) · [Anthropic → Admin keys](https://console.anthropic.com/settings/admin-keys) · [Secretos y variables del repositorio](https://github.com/hanzmo16-png/Atomivid/settings/secrets/actions) | **C.** (a) Fijar un tope mensual en cada consola. (b) Crear una clave de administración **de solo lectura de costos** en cada una y guardarla como secreto `OPENAI_ADMIN_KEY` / `ANTHROPIC_ADMIN_KEY`. (c) Crear las variables `OPENAI_MONTHLY_LIMIT_USD` / `ANTHROPIC_MONTHLY_LIMIT_USD` con el mismo tope (número, p. ej. `50`). | Sin API de saldo, OpenAI y Anthropic dejan YouTube, Reels y Audio Podcast en `BALANCE_ESTIMATED` y, por derivación, en `FREE_CAPACITY_UNKNOWN` y `ADMISSION_UNVERIFIED_OR_REFUSED`. | Bajo. El tope de consola corta las llamadas al alcanzarlo (es la protección buscada). Las claves solo leen costos. | `SENTINEL_COST_VERIFICATION` pasa a `VERIFIED_HEADROOM`. Codex decide si su política de readiness acepta esa clase en lugar de `BALANCE_ESTIMATED`. |
| 3 | [ElevenLabs → Usage](https://elevenlabs.io/app/usage) · [HeyGen → Billing](https://app.heygen.com/settings?nav=Billing) | **E.** Decidir qué hacer con los cinco scripts manuales que pagan sin pasar por el ledger: `scripts/generate-music-library.ts`, `elevenlabs-ab-test.ts`, `voice-comparison.ts`, `audio-studio/ab-v4-turbo.ts` y `produce-long-form-video.ts` (modo real fuera de gobekli-tepe-001). Recomendado: no ejecutarlos con las claves de producción. | Son el único gasto de ElevenLabs que el ledger común no ve (lo prueba `paid-paths.test.ts`). Impiden pasar ElevenLabs a `covered`. | Ninguno si no se ejecutan. Su gasto aparece igualmente en el saldo REAL del proveedor. | Con la evidencia de #402 en producción y la decisión E, ElevenLabs y HeyGen pueden pasar a `covered`. |
| 4 | Panel / SQL de solo lectura en Supabase | Conciliar los cobros inciertos del estudio Podcast 3.0, si aparecen: comprobar en el uso del proveedor si la operación se cobró y, con autorización expresa, pasarla a `settled` (importe real) o `released` (0). | Una fila `uncertain` bloquea el reintento de esa operación del episodio. No existe todavía una herramienta de conciliación del estudio: hoy solo se puede hacer a mano. | Escritura en un registro financiero: solo con autorización expresa y respaldo. | Episodio desbloqueado sin doble cobro. |

### A y B (requieren el paso 1)

- **A. `supabase/migrations/20261130150000_pi_balance_registry.sql`** (solo diagnóstico, #405). Se aplica solo con el
  workflow «Aplicar migración de Supabase» (`migration_file`, `respaldo_verificado=true`) tras la acción 1.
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
