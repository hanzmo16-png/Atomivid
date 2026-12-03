# Resource Sentinel — evidencia de disponibilidad por producto para Codex (2-dic-2026, 22:20 UTC)

Todo lo de abajo es verificable en producción o en el repositorio. No hay saldos inventados ni estimaciones presentadas
como reales. Producción sirve `bd77f45` (#401 + #402).

## 1. Sincronización observador ↔ ciclo AQL (BALANCE_STALE resuelto)

| Ciclo AQL (despliegue) | Observador | Resultado del observador | Ciclo |
|---|---|---|---|
| [46982820381](https://github.com/hanzmo16-png/Atomivid/actions/runs/46982820381) (22:14:01) | [46982820373](https://github.com/hanzmo16-png/Atomivid/actions/runs/46982820373), mismo segundo | `AQL_RUN_RESOLVED id=46982820381` → `AQL_READINESS_REACHED state=reading` | sin `BALANCE_STALE` |
| [46983077679](https://github.com/hanzmo16-png/Atomivid/actions/runs/46983077679) (22:15:27, en cola tras el anterior) | [46983077673](https://github.com/hanzmo16-png/Atomivid/actions/runs/46983077673), mismo segundo | `AQL_RUN_RESOLVED id=46983077679` → `AQL_READINESS_REACHED state=reading` | 64 PASS / 0 FAIL / 16 BLOCKED, `sentinel-read` PASS |

Con el reloj nativo `23,53 * * * *` de #399, el observador nace con el mismo cron, y `workflow_run` queda como
respaldo. Lo cubren `observer-workflow.test.ts` y `observer-workflow-run.test.ts` (13 escenarios sobre el script real).

El ciclo de 22:14 dio `deployment-sha-match` FAIL y `sentinel-read` 403: la cola de AQL lo ejecutó cuando producción ya
servía `bd77f45`, y `github-oidc.ts:40` exige que el commit del token sea el desplegado. Es un fallo cerrado
correcto, no un defecto.

## 2. Evidencia de producción de solo lectura (observador 46983077673)

`SENTINEL_PRODUCTION_EVIDENCE {"audioContract":"PRESENT","balanceRegistryTable":"ABSENT","cronBudgetTable":"ABSENT","globalPolicyFunded":true,"elevenlabsPolicyFunded":true,"heygenPolicyFunded":true,"studioContract":"PRESENT","studioInSharedState":"PRESENT"}`

## 3. Proveedores (catálogo `PRODUCT_PROVIDER_IMPACT` de #399)

| Proveedor | Saldo | Ledger común | Evidencia |
|---|---|---|---|
| elevenlabs | REAL (API de suscripción, observador) | **gap**: 5 scripts manuales del propietario sin ledger (decisión E) | `paid-paths.test.ts`; Audio `audioContract=PRESENT`; estudio `studioContract=PRESENT` |
| heygen | REAL (API de cuota) | **covered** (#406) | `paid-paths.test.ts` + `studioContract`/`studioInSharedState=PRESENT` + `heygenPolicyFunded=true` |
| recraft / flux | REAL (billetera fal.ai compartida, contada una vez) | gap histórico (`ledger-coverage.ts`) | guardPaidCall en el camino de imágenes |
| anthropic | sin API de saldo → ESTIMATED hoy | gap | Decisión C (#407): `LIMIT_MINUS_CONFIRMED_COST` cuando existan claves de costos y topes |
| openai | sin API de saldo → ESTIMATED hoy | gap | Igual que anthropic |
| pexels | gratuito (sin saldo que vigilar) | — | — |

## 4. Por producto

| Producto | Proveedores (#399) | Bloqueo que informa hoy la AQL | Lo que falta para READY | De quién |
|---|---|---|---|---|
| YouTube | anthropic, openai, pexels, elevenlabs, recraft, flux | `PRODUCTION_PLAN_UNVERIFIED` | Adaptador de contexto real (plan acreditado del trabajo), luego anthropic/openai verificados (C) y ElevenLabs `covered` (E) | Codex; propietario (C, E) |
| Reels | ídem | `PRODUCTION_PLAN_UNVERIFIED` | Ídem | Codex; propietario |
| Audio Podcast | elevenlabs, anthropic | `PRODUCTION_PLAN_UNVERIFIED` | Adaptador; anthropic verificado (C); ElevenLabs `covered` (E). Contrato de Audio instalado y políticas con fondos | Codex; propietario |
| Podcast audiovisual | elevenlabs, heygen, recraft | `PRODUCTION_PLAN_UNVERIFIED` | Adaptador; ElevenLabs `covered` (E). HeyGen ya `covered`; contrato del estudio instalado | Codex; propietario |

## 5. Para Codex

1. `productionProviderObservation` devuelve `UNKNOWN/PRODUCTION_PLAN_UNVERIFIED` mientras no exista el adaptador del
   plan acreditado. Hasta entonces los bloqueos de saldo quedan detrás de ese gate.
2. Decidir si la política de readiness acepta `LIMIT_MINUS_CONFIRMED_COST` (`SENTINEL_COST_VERIFICATION`,
   `VERIFIED_HEADROOM`) para anthropic/openai en lugar de `BALANCE_ESTIMATED`. No es un saldo de monedero: el ledger
   cubre lo posterior al corte (`postCutoff: own_ledger_only`).
3. `uncoveredProviders()` ya no incluye heygen tras #406.
