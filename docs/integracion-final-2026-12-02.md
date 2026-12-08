# Integración final — Claude (2-dic-2026)

SHA inicial de producción: `7bca51d78f81b967174e7d57f70ec956776d5b5d` (`/api/build-info`).
Ciclos AQL sobre ese SHA (`state.json`, rama `automation/quality-loop-state`): despliegue 64 PASS / 0 FAIL / 16 BLOCKED / 12 SKIP;
cron 00:30, 01:00 y 01:30 UTC: 76 PASS / 0 FAIL / 4 BLOCKED / 12 SKIP, gasto USD 0. Los 12 BLOCKED adicionales del ciclo de despliegue son
lecturas de medios fuera de su ventana (comportamiento previsto).

## Misión 1 — Los cuatro bloqueos de proveedores

### Motivos actuales en producción (ciclo cron 01:30 UTC)
| Producto | Motivos |
|---|---|
| YouTube Long Form | ADMISSION_UNVERIFIED_OR_REFUSED, BALANCE_ESTIMATED, BALANCE_STALE, CROSS_PRODUCT_LEDGER_UNVERIFIED, FREE_CAPACITY_UNKNOWN, OBSERVATION_MISSING |
| Reels | los mismos |
| Audio Podcast | ADMISSION_UNVERIFIED_OR_REFUSED, BALANCE_ESTIMATED, BALANCE_STALE, CROSS_PRODUCT_LEDGER_UNVERIFIED, FREE_CAPACITY_UNKNOWN |
| Podcast audiovisual | ADMISSION_UNVERIFIED_OR_REFUSED, BALANCE_STALE, CROSS_PRODUCT_LEDGER_UNVERIFIED, FREE_CAPACITY_UNKNOWN, OBSERVATION_MISSING |

### Hallazgo nuevo: la lista de proveedores por producto no coincide con el código que produce
`PRODUCT_PROVIDER_IMPACT` (`src/lib/mystery-shopper/quality-loop/policy.ts:44-49`, archivo de Codex) frente a las llamadas reales:

| Producto | Lista actual | Proveedores que el código llama de verdad | Defecto |
|---|---|---|---|
| Reels | openai, pexels, elevenlabs, recraft, flux | **anthropic** (guion, `src/lib/ai/script.ts`), elevenlabs, pexels (`src/lib/ai/footage.ts`), recraft/flux (imágenes, según bandera); openai solo si `IMAGE_PROVIDER=openai` (por defecto `fixture`, `src/lib/video/feature-flags.ts:43`) | Falta **anthropic**; openai se exige aunque no se use por defecto |
| YouTube Long Form | igual que Reels | **anthropic** (`long-form/documentary-script.ts`, `research.ts`), elevenlabs, pexels, recraft/flux, openai en recreaciones (`production-ai-recreation.ts`) | Falta **anthropic** |
| Audio Podcast | elevenlabs, openai | **anthropic** (`src/lib/audio-studio/script-llm.ts`), elevenlabs. Ningún archivo de `audio-studio/` ni `podcast/` llama a OpenAI | Falta **anthropic**; sobra **openai** |
| Podcast audiovisual | elevenlabs, heygen, runpod | **anthropic** (`src/lib/podcast/v3/adapters.ts`), elevenlabs, heygen. **RunPod no aparece en ningún flujo** (solo en `policy.ts` y en la lista de nombres de `sentinel.ts:25`) | Falta **anthropic**; **runpod** provoca `OBSERVATION_MISSING` permanente |

Consecuencias:
1. **Control más débil de lo que parece**: ningún producto comprueba Anthropic, que es el proveedor del guion en los cuatro. Si Anthropic se quedara sin crédito, el Sentinel no lo detectaría antes de producir.
2. **Bloqueos falsos**: `runpod` (nunca usado) y `pexels` (API gratuita, sin billetera ni política de suministro) generan `OBSERVATION_MISSING` que ningún saldo puede resolver.

### Bloqueo estructural (no técnico ni financiero): proveedores sin API de saldo
El predicado de readiness exige, por proveedor, una cuenta `GREEN` con saldo `REAL` (`policy.ts:61-…`, reproducido en `quality-readiness.ts:28`).
**OpenAI y Anthropic no ofrecen API pública de saldo**: su saldo solo puede ser `ESTIMATED` (`derived_from_ledger` o manual). Por tanto, con la regla vigente,
**ningún producto que dependa de OpenAI o Anthropic puede quedar READY nunca, por mucho dinero que se recargue**. Con la lista corregida, eso son los cuatro productos.

Opciones (decisión del dueño y Codex; no la toma este documento):
- a) Saldo derivado con tope confirmado: fijar en la consola un límite de gasto mensual (OpenAI «usage limits», Anthropic «spend limits»), y obtener el gasto del mes desde las APIs de administración de costes (OpenAI Costs API y Anthropic Admin API «cost report»; requieren claves de administración). Saldo libre = límite − gasto confirmado − reservado. Requiere claves nuevas (solo lectura de costes) y cambio de regla.
- b) Mantener la regla: los cuatro productos quedan BLOCKED de forma permanente para la certificación de recursos.

### Clasificación de cada motivo
| Motivo | Tipo | Resolución |
|---|---|---|
| `OBSERVATION_MISSING` | **Técnico (definición)** | Corregir `PRODUCT_PROVIDER_IMPACT`: quitar `runpod`, tratar `pexels` como recurso sin billetera, añadir `anthropic`, quitar `openai` de Audio Podcast. Archivo de Codex: propuesta exacta en `docs/proposals/product-provider-impact.patch` (compila; 10 pruebas de `quality-loop/*.test.ts` fijan la lista antigua y Codex debe actualizarlas junto con el cambio, por eso no se aplica desde aquí). |
| `BALANCE_STALE` | **Técnico (cadencia) que requiere autorización** | El cron `/api/cron/supply` (*/5) ya está registrado en `vercel.json`, pero apagado: solo actúa con `SUPPLY_CRON_ENABLED=true` (`src/lib/supply/supply-cron.ts:20`) y con su guarda presupuestaria de USD 1/mes. Activarlo es cambiar una variable de Vercel (texto A de APPROVAL.md). Coste esperado ≈ USD 0,12/mes. |
| `BALANCE_ESTIMATED` | **Estructural** (OpenAI/Anthropic sin API de saldo) | Ver opciones a/b. |
| `CROSS_PRODUCT_LEDGER_UNVERIFIED` | **Requiere autorización** (migración) | Aplicar `20261127050646_audio_supply_authorization_contract.sql` con respaldo restaurable verificado (texto B). |
| `FREE_CAPACITY_UNKNOWN`, `ADMISSION_UNVERIFIED_OR_REFUSED` | Derivados | Se levantan con los anteriores y con historial de consumo (pronóstico HIGH: ≥3 cobros en ≥3 días, ≥7 días de historial). |
| Saldos | **Financiero** | Hasta ahora ningún motivo es «saldo agotado» (`FREE_CAPACITY_NOT_POSITIVE` no aparece). No hay evidencia de que falte dinero. |

### Importe mínimo para certificar
- **Dinero de proveedores: USD 0 adicionales demostrables hoy.** Ningún motivo es falta de saldo.
- **Coste operativo**: activar el cron de observación ≈ USD 0,12/mes (tope USD 1/mes por su guarda).
- **No basta con dinero**: sin la decisión a) para OpenAI/Anthropic, la certificación de recursos de los cuatro productos es imposible con la regla actual.

### Protecciones conservadas
No se modificó ningún umbral, la vigencia de 5 min, el ledger, las reservas ni las guardas de admisión. Nada de lo anterior convierte un estimado en saldo real.

## Misión 2 — Corrector autónomo 2.0 (auditoría de solo lectura)

| Pieza | Estado real |
|---|---|
| En `main` | Solo el runner aislado (`corrector-isolated-runner.yml`, `workflow_dispatch`, aprobación JSON por defecto, edita únicamente `quality-loop/policy.ts`, publica PR borrador) y `scripts/corrector/scope-check*`. Sin detector, supervisor, revisor ni Cost Guard. |
| #391 `grok/corrector-v2` (borrador) | Detector (`detect.ts`, huella estable + CAS), corrector (OpenAI Responses → PR **borrador** obligatorio, `PR_NOT_DRAFT`), supervisor (`merge` → `AUTO_MERGE_FORBIDDEN`), revisor determinista (solo `COMMENT`, nunca `APPROVE`), Cost Guard (tope USD 0 sin presupuesto autorizado). `permissions: {}` y un token de GitHub App por identidad. CI verde y `mergeable=clean`; la cadena real nunca pasó del «Gate HOLD». |
| #392 `grok/corrector-v2-policy` (borrador) | `policy.json` y `budget.json` (USD 0,50/reparación, 2/día, 20/mes; precio del modelo sin verificar). Requiere aprobación de Hans. |
| #364 | Sustituido por #382; puede cerrarse. |

**HOLD: se mantiene.** No se acreditan los requisitos:
1. #391 y #392 sin fusionar (decisión de Hans).
2. No hay evidencia de las tres GitHub Apps (`atomivid-detector`, `atomivid-corrector`, `atomivid-reviewer`) ni de sus secretos `CORRECTOR_{DETECTOR,CORRECTOR,REVIEWER}_CLIENT_ID` / `_PRIVATE_KEY`, ni de `CORRECTOR_MODEL_API_KEY` (proyecto OpenAI dedicado, prepago, sin recarga automática), ni del entorno `corrector-hold` con revisor obligatorio. La API devolvió 403 al listar secretos y entornos desde aquí.
3. Variables `CORRECTOR_MODEL` y `CORRECTOR_V2_ENABLED` sin fijar; rama de estado `corrector/state` inexistente; rulesets RF1-RF3 creados deshabilitados.
4. Todas las pruebas usan un modelo simulado: nunca hubo una ejecución real.

Camino mínimo y seguro: Hans revisa y fusiona #392 y después #391 → crea las Apps, entornos y secretos → activa los rulesets → una ejecución manual con aprobación en `corrector-hold` → solo entonces `CORRECTOR_V2_ENABLED=true`.

## Misión 3 — Cadena de automatización (evidencia de Actions y `state.json`, 48 h)

- **Ticks de Vercel Cron → AQL**: 93 ejecuciones `aql-tick` en 48 h (46 en 24 h), siempre a :23/:53; 96 ciclos con identificador único, **sin duplicados**; 9 despliegues de producción → 9 ciclos de despliegue (1:1).
- **Huecos**: seis de 60 min en 48 h. Causas: cupo diario de 48 igual al número de franjas (**D1**), ejecuciones `deployment_status` de Preview que bloquean un tick (**D2**), un ciclo de despliegue en curso (previsto) y uno sin causa visible sin los logs de Vercel.
- **Resource Sentinel**: `supply-observe.yml` (*/5) se ejecutó 4 veces en 48 h; el cron de Vercel responde `DISABLED` → `BALANCE_STALE` en todos los ciclos (**D6**).
- **Recuperación**: lease de 20 min frente a un timeout de 15; un lease vencido se puede reclamar. Un ciclo interrumpido no deja registro; la alerta `if: failure()` probablemente no salta por timeout o cancelación (**D5**). Las alertas de #320 cambian en cada despliegue (16-17 BLOCKED frente a 4).
- **Trazabilidad**: cada ciclo guarda sha, runnerSha, URL de la ejecución, gasto y Sentinel. El gasto se comprueba como 0, no se mide. El historial guarda unas 48 h.
- **Defectos para Codex** (archivos suyos: `quality-loop/**`, `mystery-shopper.yml`): D1 `cron-dispatch.ts:35` (cupo 48 = franjas), D2 `cron-dispatch.ts:26,76` (Preview cuenta como ejecución activa), D3 `:61,:76` (deduplicación amplia), D4 `browser.ts:85` (dos despliegues en menos de 30 s → falso FAIL `deployment-sha-match`), D5 `run.ts:42` y `mystery-shopper.yml:227` (saltos silenciosos y alertas). No se modifican desde aquí.

## Misión 4 — Infraestructura

**Corregido en este PR**
- `apply-supabase-migration.yml` aplicaba **todas** las migraciones pendientes con un solo `workflow_dispatch`, sin aprobación, incluida `20261129190000_supply_cron_budget.sql`, cuyo encabezado dice «no aplicar hasta verificar un respaldo restaurable». Además interpolaba `inputs.migration_file` directamente en el `run:`. Ahora:
  - exige **un** archivo concreto (nombre validado y existente);
  - exige la casilla `respaldo_verificado=true`;
  - pasa el nombre por variable de entorno.

  No cambia nada de lo ya aplicado. Se evaluó añadir `drop constraint` al filtro de SQL destructivo, pero se descartó: 14 migraciones legítimas lo usan para reemplazar restricciones `check`.

**Defectos confirmados que requieren decisión**
1. **Sin respaldo restaurable evidenciado de producción.**
   - No existe ningún workflow de `pg_dump`.
   - `scripts/backup/` solo prueba sobre una base sintética, y su README declara bloqueado el respaldo real.
   - Hans debe confirmar PITR o los respaldos diarios en Supabase, aportar una URL de base de datos de solo lectura y hacer un simulacro de restauración.

   Es requisito previo de cualquier migración.
2. **El cron de saldos no funcionaría al activarlo**: `maxDuration = 1` s (`src/app/api/cron/supply/route.ts:6`). En ese segundo tiene que hacer tres cosas:
   - debitar el presupuesto;
   - leer varios proveedores;
   - reanudar la cola.

   Lo probable es que cada tick termine en `ERROR` después de debitar. Hay que subirlo a unos 10 s y recalcular COST.md antes de autorizar la opción A. Es una decisión de coste, así que no se cambia sin autorización.
3. **Renders en espera de capacidad sin caducidad**: `render-guard.ts:99` nunca los marca obsoletos mientras exista `supply_wait_started_at`. Con el cron apagado, solo salen con «Reanudar». Se propone una edad máxima de espera que los marque fallidos y libere la reserva.
4. **Paridad de configuración Vercel ↔ worker**: `render.yml` no pasa estas variables de dimensionamiento:
   - `MAX_VISUAL_COST_USD`
   - `MAX_PREMIUM_VIDEO_COST_USD`
   - `MAX_MUSIC_COST_USD`
   - `SUPPLY_STORYBOARD_RESERVATION_USD`
   - `VISUAL_DIRECTOR_ENABLED`
   - `OPENAI_IMAGE_GENERATION_ENABLED`

   Si alguna se fija en Vercel, el worker calcula otra envoltura (como el fallo «job envelope changed» de 6dad04ec). Además, el precio de ElevenLabs está duplicado: un literal `0.2` en `render.yml:122` y `vars.PRICING_ELEVENLABS_USD_PER_1K_CHARS` en el worker de audio.
5. Migraciones: `20261113150000_flux_image_source` no consta como aplicada por el aplicador (su última ejecución es del 31-oct). `_migrations_applied` debe conciliarse: 18 nombres faltan según `docs/CIERRE_INTEGRACION.md`.

**Sano**
- El render nunca corre dentro de Vercel.
- Hay un solo worker por trabajo, con detección de trabajos obsoletos (15/25/10 min) y un máximo de 3 intentos.
- Los buckets `videos` y `avatar-uploads` son privados.
- La guarda de suministro está activa en producción.

## Dictamen de infraestructura: **NO-GO**
Motivos verificables:
- No hay respaldo restaurable evidenciado.
- Los saldos están siempre vencidos (cron apagado y, además, con un `maxDuration` que no le permitiría funcionar).
- La lista de proveedores por producto omite Anthropic.
- La regla de saldo REAL es imposible de cumplir para OpenAI y Anthropic.
- El corrector sigue en HOLD sin credenciales.

La cadena AQL funciona: un ciclo por franja, sin duplicados, gasto USD 0, 0 FAIL. Gasto de esta sesión: **USD 0**.

> **Nota (8-dic-2026):** el runner aislado de #390 (`.github/workflows/corrector-isolated-runner.yml` y `docs/final-integration/corrector-isolated-runner.md`) se retiró del repositorio porque lo reemplaza el Corrector 2.0. `scripts/corrector/scope-check*` se conserva: viene de #382 y lo sigue corriendo `e2e-fixture-evidence.yml`. El environment `corrector-hold` también se conserva porque lo usa el Corrector 2.0.
