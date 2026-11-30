# Resource Sentinel — estado verificado al 30-nov-2026

**Veredicto: NO OPERATIVO para autorizar producción.** El monitoreo, la clasificación de saldos y el panel funcionan.
Las cuatro líneas de producto siguen **BLOCKED** por evidencia de recursos. Parte de las causas son
defectos técnicos y parte son restricciones reales: falta de evidencia o contratos sin aplicar. Ninguna se resolvió
debilitando un control.

Evidencia de producción (fuente externa al repositorio: rama `automation/quality-loop-state`, `state.json`):
ciclo `cron-2026-11-30T16:30:00.000Z` del bucle de calidad sobre `b204a89`, **anterior** al registro de saldos, con
76 PASS / 0 FAIL / 4 BLOCKED / 12 SKIP y USD 0. Los 4 BLOCKED son `provider-readiness`. Con el registro desplegado y su
tabla aún sin aplicar, los productos bloqueados mostrarán además `REGISTRY_UNAVAILABLE`.

| Producto | Proveedores exigidos (quality-loop/policy) | Motivos en producción |
|---|---|---|
| Reels | openai, pexels, elevenlabs, recraft, flux | ADMISSION_UNVERIFIED_OR_REFUSED, BALANCE_ESTIMATED, BALANCE_STALE, CROSS_PRODUCT_LEDGER_UNVERIFIED, FREE_CAPACITY_UNKNOWN, OBSERVATION_MISSING |
| YouTube Long Form | openai, pexels, elevenlabs, recraft, flux (+ veo o runway si se activan los clips IA premium) | los mismos que Reels |
| Audio Podcast | elevenlabs, openai | ADMISSION_UNVERIFIED_OR_REFUSED, BALANCE_ESTIMATED, BALANCE_STALE, CROSS_PRODUCT_LEDGER_UNVERIFIED, FREE_CAPACITY_UNKNOWN |
| Podcast audiovisual | elevenlabs, heygen, runpod | ADMISSION_UNVERIFIED_OR_REFUSED, BALANCE_STALE, CROSS_PRODUCT_LEDGER_UNVERIFIED, FREE_CAPACITY_UNKNOWN, OBSERVATION_MISSING |

### Después de desplegar #388 (`e79527a`, 30-nov 18:28 UTC)

- `/api/build-info` sirve `e79527a44ab0bd782551d498ca8bf6bbb13e17e3`. «Grok isolated acceptance» (push) terminó en success.
- Ciclo `deployment-8174660057-e79527a…`: Sentinel `READ`, 64 PASS / 0 FAIL / 16 BLOCKED / 12 SKIP, USD 0.
  - 4 BLOCKED son `provider-readiness` con los mismos motivos de arriba.
  - 12 BLOCKED son lecturas de medios fuera de una ventana de medios.
  - Es decir, el registro no cambió `ready` ni rompió la lectura del Sentinel.
- **Transitorio registrado.** El ciclo `deployment-8174647465-054ac632…` evaluó la aplicación ya servida en `e79527a` (#382 y #388 se fusionaron con minutos de diferencia). Dio 1 FAIL en `deployment-sha-match` y `sentinel-read` HTTP 403. Es el mismo patrón ya documentado para dos fusiones seguidas.
- Los motivos `REGISTRY_*` no aparecen en el detalle del ciclo AQL porque el runner los filtra con una lista cerrada (`scripts/mystery-shopper/quality-loop/browser.ts:334`, archivo de Codex). La decisión no cambia. El panel del Command Center sí los muestra. Ver la coordinación en el punto 3.

## Causa de cada motivo

| Motivo | Causa verificada | Tipo | Quién lo resuelve |
|---|---|---|---|
| `BALANCE_STALE` | El observador de saldos (`.github/workflows/supply-observe.yml`) está programado `*/5 * * * *`, pero GitHub lo ejecuta cada 4–9 h. Últimas ejecuciones programadas según la API de GitHub Actions (`actions/workflows/supply-observe.yml/runs`): 30-nov 07:53, 30-nov 00:02 y 29-nov 18:06 UTC. El Sentinel solo acepta como REAL una lectura de la API de ≤ 5 min, así que la lectura siempre llega vencida. | **Defecto técnico de cadencia** | Dueño: autorizar el cron de 5 min en Vercel (texto A de `docs/proposals/resource-sentinel-cert/APPROVAL.md`; ≈ USD 0,12/mes esperado según `docs/proposals/supply-cron/COST.md`, choca con «USD 0»), **o** Codex: ejecutar el observador justo antes de `provider-readiness` en el ciclo AQL (es su workflow, no lo toco). |
| `BALANCE_ESTIMATED` | OpenAI no tiene API pública de saldo; su lectura es `derived_from_ledger`, es decir, estimada. | **Restricción real** del proveedor | Nadie puede volverla REAL sin una API de saldo. El registro de #388 la etiqueta como estimada y nunca la promueve. |
| `OBSERVATION_MISSING` | `PRODUCT_PROVIDER_IMPACT` exige `pexels` (Reels y YouTube) y `runpod` (Podcast audiovisual). No existe política de suministro para ninguno de los dos. Pexels es una API gratuita sin billetera, y RunPod no aparece en ningún flujo de producción del código. | **Defecto de definición** en `src/lib/mystery-shopper/quality-loop/policy.ts` (AQL) | **Codex**, coordinado: tratar a Pexels como recurso sin billetera y retirar o justificar RunPod. No se modifica desde aquí. |
| `CROSS_PRODUCT_LEDGER_UNVERIFIED` | `src/lib/supply/ledger-coverage.ts` marca los seis proveedores con billetera como `gap`: Audio y Podcast reservan fuera de `pi_paid_operations`. Por diseño, el registro solo cambia a `covered` con el contrato aplicado en producción. | **Restricción real** (conciliación incompleta) | Dueño: aplicar el contrato de reserva de Audio (texto B de APPROVAL.md) con respaldo restaurable verificado; después, prueba de cobertura. |
| `FREE_CAPACITY_UNKNOWN` | Es consecuencia de los dos anteriores: sin saldo REAL vigente y sin ledger cubierto, el saldo libre no se certifica. | Derivado | Se levanta solo al resolver STALE y la cobertura. |
| `ADMISSION_UNVERIFIED_OR_REFUSED` | El nivel operativo exige GREEN del motor y de la guarda `pi_supply_state`. El motor da GREEN solo con saldo REAL, ledger cubierto y una autonomía calculable (pronóstico HIGH: ≥ 3 cobros en ≥ 3 días y ≥ 7 días de historial en los últimos 14). Un proveedor sin consumo reciente queda en GRAY aunque su saldo sea real. | Derivado + **restricción de evidencia** | Se levanta con lo anterior y con historial de consumo real. Cambiar la regla de pronóstico es una decisión financiera del dueño y de Codex, no un arreglo técnico. |
| `AUDIO_WHOLE_JOB_SUPPLY_UNAVAILABLE` (error en tiempo de ejecución de `src/lib/audio-studio/paid-supply-port.ts`, no un motivo de readiness) | `pi_reserve_job_supply` solo reserva filas de `video_requests`. El contrato de Audio (`supabase/migrations/20261127050646_audio_supply_authorization_contract.sql`) está preparado, pero no autorizado en producción. | **Restricción real** (contrato sin aplicar) | Dueño: texto B de APPROVAL.md, con respaldo verificado. |

## Lo que sí queda resuelto en código

- **Clasificación transparente de saldos.** Ver #388 y el panel. Los saldos se distinguen como REAL (API ≤ 5 min), ESTIMATED (manual o derivado), STALE (API vencida) y UNKNOWN. El registro con origen distingue `manual_observation`, `estimated`, `api_confirmed`, vencido y suscripción sin confirmar. Ninguno de estos estados se convierte en saldo confirmado. El registro nunca crea saldo REAL; solo el observador con credenciales puede hacerlo.
- **Panel de administración.** Por proveedor muestra estado, saldo confirmado o estimado, fecha de última lectura, saldo libre, consumo, alertas, la **acción recomendada** y el origen del registro. Por producto muestra «Recursos verificados» o «Bloqueado», con cada motivo explicado, su acción y **quién debe actuar**. Es la misma evaluación que usa el bucle de calidad.
- **Sin cambios en controles.** No se tocó la vigencia de 5 min, el ledger, las reservas, la regla de pronóstico ni las guardas de admisión.

## Acciones exactas pendientes

1. **Dueño (A, costo):** autorizar el cron de 5 min con el texto A de APPROVAL.md. Es lo único que elimina `BALANCE_STALE` de forma continua, y cuesta ≈ USD 0,12/mes (peor caso ≈ 0,73).
2. **Dueño (B, contrato):** aplicar `20261127050646_audio_supply_authorization_contract.sql` y la propuesta `supabase/proposals/20261130150000_pi_balance_registry.sql`, ambas con respaldo restaurable verificado antes. Las reversiones están en el repositorio. La del registro se validó en PostgreSQL 16 desechable durante esta sesión (detalle en #388).
3. **Codex (coordinación, sin tocar su rama):**
   - corregir `PRODUCT_PROVIDER_IMPACT`, porque Pexels no tiene billetera y RunPod no se usa;
   - si prefiere no cambiar el workflow AQL, encadenar el observador de saldos antes de `provider-readiness`;
   - añadir los códigos `REGISTRY_*` a la lista cerrada de `browser.ts:334`, para que el detalle del ciclo los muestre.
4. **Dueño (dato):** confirmar en las consolas de OpenAI y Anthropic los saldos que observó y comunicó el 30-nov (USD 16.38 y USD 28.23). Quedan como `manual_observation` y no desbloquean nada.

Hasta que existan esas evidencias, **ninguna línea de producto puede certificarse como disponible en recursos**, y este
documento no declara Resource Sentinel como «OPERATIONAL — VERIFIED».
