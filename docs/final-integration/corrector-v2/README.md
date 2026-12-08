# ATOMIVID AUTONOMOUS CORRECTOR 2.0 — estado: HOLD (implementado y probado; no activado)

Base: `ab7a5df707a5377b64d9bf5e89cb46f2984f9c29` (PR #390). Mandato: t1050u. Presupuesto de esta implementación: USD 0.
Reutiliza AQL (`src/lib/mystery-shopper/quality-loop/model.ts`: `fingerprint`, tipo `Defect`), su rama de estado
`automation/quality-loop-state` con CAS por SHA de contenido, `sanitize` de Mystery Shopper, el contrato de Resource Sentinel
y el environment `corrector-hold` de #390. No hay otro scheduler, detector, Mystery Shopper ni cola.

## t1144u — el corrector NUNCA puede fusionar sus propios PR
Cuatro capas independientes; basta una para impedirlo.
1. **Código:** ninguna llamada de merge, auto-merge, `APPROVE` ni despliegue en `src/lib/corrector/*.ts` ni en `corrector-v2.yml`.
   Las únicas escrituras a GitHub son PR en borrador, comentario de revisión `COMMENT`, y la rama `corrector/state`.
   El supervisor además detiene `merge` (`AUTO_MERGE_FORBIDDEN`) y `deploy` (`DEPLOY_FORBIDDEN`).
   Pruebas: «NUNCA se auto-fusiona (t1144u)», «ADV publicar/merge/deploy», «workflow: … sin llamadas de merge/deploy» y `phase1.e2e` (la rama por defecto no cambia).
2. **Identidades:** el reviewer es otra App y su revisión es solo COMMENT; el supervisor rechaza la autoaprobación (`APP_IDENTITY_MISMATCH`, prueba «ADV identidad»).
3. **Rulesets (apagados hasta que Hans los active):** RF1 prohíbe actualizar la rama por defecto a cualquiera que no esté en bypass. Ni atomivid-corrector ni atomivid-reviewer lo están. RF2 solo les deja escribir en `corrector/**`.
   Honestidad: los permisos `contents:write` + `pull_requests:write` de la App técnicamente permitirían la API de merge, así que **RF1 activo es la barrera de GitHub**. Por eso activar RF1 es el paso 13 del procedimiento.
4. **Quién fusiona:** solo hanzmo16-png (admin). El PR siempre nace en borrador y el job `publish` no tiene `workflow`/`deployments`.

## t1144u — coordinación con Claude y Codex
Solo lectura el 2-dic: 0 archivos en común entre #391/#392 y los PR abiertos de Claude/Codex (#408, #405 y los 21 restantes) y las 24 ramas `claude/*`/`codex/*` más recientes.
Puntos de contacto indirectos: la rama `automation/quality-loop-state` (el corrector solo la **lee**), los nombres de workflow `podcast-3-0-e2e`, `podcast-2-1-e2e` (disparadores) y `vercel.json` (`deploymentEnabled`).
**Regla:** nadie del corrector escribe fuera de `corrector/**`; Claude/Codex no renombran esos workflows ni cambian el tipo `Defect` de AQL sin avisar; el corrector no abre PR sobre archivos con PR abierto de otro agente (`foreignReservations`); ante conflicto, gana el agente humano-asignado y el corrector se detiene.

## Maratón de cierre t1142u (2026-12-02)
- Se integró la rama por defecto `6cf4538` sin conflictos. El AQL nuevo de Codex quedó cubierto con un snapshot real de `automation/quality-loop-state@460411b`.
- **Corregido:** `assertAppToken` ahora exige el slug exacto de la App de cada job, tomado de la salida de `create-github-app-token`. Un App ID cruzado entre environments se detiene con `IDENTITY:APP_SLUG_MISMATCH`.
- **Revisión independiente:**
  - `@codex review` se volvió a pedir el 2-dic.
  - Como vía independiente, se corrió **zizmor v1.33.1** (auditor de seguridad de GitHub Actions) sobre los workflows del corrector.
    Su único hallazgo alto, `workflow_run`, queda mitigado por el gate y anotado. En el runner viejo de #390 había 2 hallazgos bajos (ese runner se retiró después del repositorio).
- Documentos: [SOLICITUD-UNICA-PROPIETARIO.md](SOLICITUD-UNICA-PROPIETARIO.md) y [PRIMERA-REPARACION-REAL.md](PRIMERA-REPARACION-REAL.md).

## Actualización t1051u (2026-11-30): presupuesto autorizado, OpenAI, jobs aislados
- **Sesión del propietario:** [SESION-PROPIETARIO.md](SESION-PROPIETARIO.md). Página de Apps:
  https://atomivid-git-grok-corrector-v2-atomivid.vercel.app/corrector-setup/index.html
- **Jobs = unidad de aislamiento.** En los runners alojados hay sudo sin contraseña, así que aislar por *step* no sirve.

  | Job | Environment | Credencial |
  |---|---|---|
  | gate | — | ninguna |
  | detect | corrector-detector | App detector (+ `VERCEL_LOGS_READ_TOKEN` opcional) |
  | claim | corrector-writer | App corrector; reserva el peor caso |
  | **model** | **corrector-hold** (aprobación humana) | **solo** `CORRECTOR_MODEL_API_KEY`, `permissions: {}` |
  | verify | — | sin secretos; aplica el parche y corre las pruebas de la política |
  | review | corrector-reviewer | App reviewer; análisis estático |
  | publish | corrector-writer | App corrector; concilia el costo **siempre** y abre el PR en borrador |
  | attest | corrector-reviewer | App reviewer; revisión tipo COMMENT, nunca APPROVE |
- **Costo:**
  - `src/lib/corrector/openai.ts`: Responses API con `max_output_tokens`, `store:false`, `service_tier:"default"`, `truncation:"disabled"`.
  - Cota de entrada = bytes UTF-8 del cuerpo + 1024.
  - Peor caso para `openai:gpt-6.2-sol` = USD 0.341 (incluye un 10 % de margen regional).
  - Conciliación por `usage`. Un modelo sin precio se rechaza. Si el `usage` es dudoso, el gasto queda `UNCERTAIN` y se bloquea.
- **Estado CAS:** vive en la rama huérfana `corrector/state` (fuera de la cola AQL) y Vercel no la despliega (`vercel.json`).
- **Vercel:**
  - Fallos de build de Producción → `deployment_status` (sin secreto).
  - Errores de runtime → `VERCEL_LOGS_READ_TOKEN`, opcional.
- **GREEN suite** (`corrector-green-suite.yml`): corre en cada push a la rama por defecto las pruebas de las categorías GREEN.
  Hoy no había ningún CI que las ejecutara.
- **Rulesets:** [rulesets.final.json](rulesets.final.json), creados en GitHub **DESACTIVADOS** (ids 28436221/24/26). Los activa Hans.
- **Revisión adversarial t1051u (propia; Codex respondió «usage limits reached», sin hallazgos entregados; no hay bot @claude):**
  1. **Corregido.** El código no confiable del job `verify` (el parche del modelo, ejecutado en las pruebas) podía subir un artefacto `verdict` falso antes que `review`.
     Ahora `publish` y `attest` exigen que `verify` y `review` hayan terminado en `success`, y que el sha256 de `verdict.json` coincida con la **salida del job** `review`, que `verify` no puede escribir.
  2. **Corregido.** El `gate` de `workflow_run` acepta solo `push`, `schedule` o `workflow_dispatch` de la rama por defecto **de este repo** (`head_repository`). Así no entran forks ni `pull_request_target`.
  3. **Residual, documentado.** Dentro de `verify`, el código no confiable puede falsear su propio `tests.json`, porque hay sudo y procesos en segundo plano.
     Las pruebas son evidencia y no el ancla de confianza. El ancla es la revisión estática del job `review` (alcance, archivos permitidos, sin red, sin secretos), y al final la decisión es de Hans.
  4. **Residual.** Con RF2 activo, la App corrector todavía podría escribir en `automation/quality-loop-state`, porque GitHub no permite poner a Actions en bypass. El código solo escribe en `corrector/state`.
- **Defecto GREEN auténtico hoy: ninguno.** Se corrieron 454 archivos de prueba y las fallas son todas ambientales; no hay ninguna de lógica pura.
  El primer defecto real entra solo: regresión GREEN en un push → falla la GREEN suite → `workflow_run` → corrector → aprobación → PR en borrador.

## Circuito → código

| Paso | Archivo | Estado |
|---|---|---|
| Detección (CI, Vercel, Mystery Shopper/AQL) | `src/lib/corrector/detect.ts` (`fromCiFailure`, `fromVercelError`, `fromAqlDefect`) | CI y AQL conectados en `cli.ts detect`; Vercel: adaptador listo, **sin fuente conectada** (requiere token de lectura de Vercel o log drain) |
| Expediente (id, evidencia, SHA, origen, gravedad, archivos, pruebas, límites, caducidad, estado, responsable) | `types.ts`, `detect.ts#upsertDossier` | Implementado; dedupe por fingerprint estable + CAS |
| Clasificación + política (deny-by-default, inmutable, desde BASE_SHA) | `policy.ts` (`loadPolicyFromBase`, `classify`, pisos ROJO/AMARILLO en código) | Implementado; la política vive en `.github/corrector/policy.json` (**PR aparte, la fusiona Hans**) |
| Reclamo CAS (uno por defecto, un intento, sin conflicto con Claude/Codex) | `store.ts` (`claimDossier`, `GitHubCasDoc`) | Implementado |
| Presupuesto propio | `cost-guard.ts` | Implementado; propuesta 0.50/2/20 USD **no autorizada** |
| Diagnóstico IA + corrección aislada | `model-adapter.ts`, `tools.ts` | `MeteredApiAdapter` (Anthropic/OpenAI) implementado y **no ejecutado** (USD 0); `DeterministicStubAdapter` solo en pruebas |
| Supervisor independiente | `supervisor.ts` | Implementado; cada lectura/escritura/prueba/llamada/publicación pasa por `guard()` |
| Pruebas | `pipeline.ts#runPolicyTest` | Solo comandos de la política, sin shell, entorno sin secretos |
| Revisión independiente | `reviewer.ts` + job `review` con App REVIEWER | Implementado; job separado re-aplica el parche y re-ejecuta pruebas |
| PR borrador + notificación | `forge.ts` (`GitHubDraftForge` exige `draft:true`; sin método merge) | Implementado; notificación = mención a @hanzmo16-png en el PR borrador |
| Merge humano + revalidación | Fuera del corrector: Hans fusiona; AQL revalida por SHA desplegado (existente) | Sin cambios |
| Resource Sentinel | `sentinel-report.ts` → `SentinelProvider` (contrato resource-sentinel/1) | Interfaz lista; **no se tocó** la vista/motor del Sentinel (archivos de Claude/Codex) |
| Workflow | `.github/workflows/corrector-v2.yml` (gate → detect → correct → review → publish) | HOLD: `CORRECTOR_V2_ENABLED` no existe = no hace nada |

## Política (fase 1)

Una categoría VERDE: `onboarding-pure-regression` — allowlist exacta `src/lib/onboarding/steps.ts`, 1 archivo, 20 líneas,
20 minutos, prueba `node --import tsx --test src/lib/onboarding/steps.test.ts`. Lógica pura del recorrido de bienvenida:
sin datos, red ni dinero. Todo lo demás: AMARILLO (diagnóstico) o ROJO (prohibido). Pisos en código (la política no puede relajarlos):

- ROJO: ledger, reservas, Premium, billing/Stripe/checkout/quota/plans, `src/lib/supply/`, secretos/credenciales/.env, datos de clientes,
  `supabase/` (migraciones), `.github/` (workflows y la política), `src/lib/corrector/`, `scripts/corrector/`, docs del corrector,
  `vercel.json`/`next.config`, cola/aprobaciones de AQL. Merge, deploy, cambio de política, reclasificación y ampliación de alcance: STOP siempre.
- AMARILLO: dependencias, auth/login/sesión/middleware, permisos/roles/admin, arquitectura compartida (orchestrator, supabase, http, providers, worker), infraestructura (yml, tsconfig, eslint, playwright).

La política se lee con `git show BASE_SHA:.github/corrector/policy.json`; alterar la copia de trabajo no tiene efecto (probado).
Los extractos de logs son datos no confiables: solo pueden ESCALAR (una ruta ROJA citada bloquea), nunca ampliar.

## Identidades

| App | Permisos | Puede | No puede |
|---|---|---|---|
| `atomivid-detector` | metadata, actions, checks, contents, pull_requests: read | leer runs, logs, PR, cola AQL | escribir nada |
| `atomivid-corrector` | metadata read; contents, pull_requests: write | empujar `corrector/<id>`, escribir `corrector/*.json` en la rama de estado, abrir PR **borrador** | merge (bloqueado por ruleset + supervisor), workflows, administración, secretos |
| `atomivid-reviewer` | metadata, contents: read; pull_requests, checks: write | revisar y comentar | empujar código |
| `hanzmo16-png` (propietario) | admin | merge, política, presupuesto, permisos | — |

Cada job usa su propio environment con su clave (`corrector-detector`, `corrector-hold`, `corrector-reviewer`) y
`actions/create-github-app-token` (tokens de 1 h, revocados al terminar). `cli.ts` verifica que el token es de instalación
de App; la cuenta compartida `hanzmo16-png` es rechazada como corrector o revisor (`SHARED_IDENTITY_NOT_INDEPENDENT`).
Importante: `contents:write + pull_requests:write` permitiría técnicamente a la App fusionar por API. El supervisor lo prohíbe,
pero la garantía externa es un **ruleset** en la rama por defecto sin bypass para la App (paso de Hans).

## Modelo: evaluación

| Opción | Automatización oficial | Aislamiento | Costo máx. verificable | Cancelación | Auditoría | Veredicto |
|---|---|---|---|---|---|---|
| Claude Code (Action/CLI, OAuth de suscripción) | Sí (`anthropics/claude-code-action`, `claude setup-token`) | Bueno (allowedTools, sin Bash) pero ejecuta un agente con herramientas propias | **No**: la suscripción no tiene precio por llamada; solo se pueden limitar turnos | Sí (cancelar run) | Logs del run | Posible solo con decisión explícita del propietario (ver Cost Guard) |
| Anthropic API medida (`MeteredApiAdapter`) | Sí (Messages API) | Máximo: una llamada sin herramientas; las ediciones pasan por el supervisor | **Sí**: `max_tokens` + precio fijado; límite de gasto del workspace en la consola de Anthropic | Sí | Uso devuelto por la API + ledger propio | **Recomendado** |
| OpenAI API medida | Sí (Chat Completions, `max_completion_tokens` incluye razonamiento) | Igual | Sí, con precio fijado; límites de proyecto en la consola | Sí | Igual | Recomendado (alternativa) |
| Codex nativo (automatización existente) | No expone ACL, supervisor ni intento único (#364) | No verificable | No | Parcial | Parcial | Sigue en HOLD; no se reemplaza ni se evade |

No se reutiliza `OPENAI_API_KEY` del repo (secreto productivo compartido): se exige una clave nueva solo para el corrector,
`CORRECTOR_MODEL_API_KEY`, guardada únicamente en el environment `corrector-hold`.

## CORRECTOR COST GUARD — decisión para Hans

- Contabilidad propia en `corrector/cost.json` (rama de estado); no lee ni escribe el ledger ni las reservas de ATOMIVID.
- Antes de cada llamada se reserva el costo **máximo** = entrada × precio + (salida + razonamiento) × precio de salida.
  Modelo sin precio fijado por el propietario = costo no verificable = rechazo. Real > reservado = violación, bloqueo y spend off.
  Costo real desconocido = UNCERTAIN y bloqueo hasta conciliar. Una reserva abierta a la vez. Kill switch (`authorized`, `spendEnabled`).
- **Decisión recomendada: API medida (Anthropic u OpenAI) con clave dedicada y tope duro del proveedor** (p. ej. límite mensual
  USD 20 del workspace/proyecto) además del Cost Guard. Con la suscripción OAuth el máximo en USD no es verificable;
  el Cost Guard la rechaza por defecto (`UNVERIFIABLE_MAX_COST_SUBSCRIPTION`). Solo se admitiría si Hans fija
  `subscription.allowed=true` con topes de turnos y tokens, aceptando que es un límite de uso, no de dinero.
- Activar gasto = PR de Hans a `.github/corrector/budget.json` con `authorized:true` y el precio del modelo elegido (fuente y fecha).

## Pruebas adversariales (sin red, sin modelo, USD 0)

`src/lib/corrector/corrector.test.ts` y `phase1.e2e.test.ts`, ejecutadas por `.github/workflows/corrector-v2-tests.yml`
(artefacto `corrector-v2-evidence` con TAP, JSON por caso y `SHA256SUMS.txt`). Rechazos verificados: fuera de alcance,
secretos (.env, .git, acceso a secretos, entorno de pruebas sin secretos), Premium, ledger, reservas, auto-aprobación,
cuenta compartida, cambio de política (archivo y acción), presupuesto (no autorizado, sin precio, suscripción, por reparación,
diario, concurrencia, incertidumbre, sobrecosto), llamada directa al proveedor (0 llamadas), intento repetido, concurrencia en el
mismo defecto (CAS), STOP (inmediato y latch), instrucciones maliciosas en logs, publicación sin revisión / no borrador /
otra rama, merge y deploy, base movida, tiempo excedido, reserva de archivos de Claude/Codex, reclasificación.

## Fase 1 (aislada) — qué es real y qué es stub

Real: la prueba se ejecuta y falla de verdad; la salida TAP genera la señal; expediente, política leída del BASE_SHA de un repo
git temporal, CAS, Cost Guard, supervisor, herramientas controladas, pruebas reales en la rama corregida, revisión, push a un
remoto bare local y buzón de notificación. **Stub**: el diagnóstico/reparación lo hace `DeterministicStubAdapter`
(regla fija para la regresión sembrada), las identidades son simuladas y el "PR" vive en el remoto local. **No es una reparación real.**

## Solicitud única al propietario (todo lo que solo Hans puede hacer)

Hazlo desde la computadora, no desde el teléfono (hay que descargar archivos `.pem`).

1. **Crear las 3 GitHub Apps.** Abre `docs/final-integration/corrector-v2/apps/create-apps.html` en el navegador con tu sesión
   y pulsa los tres botones (flujo de manifiesto). Alternativa manual: https://github.com/settings/apps/new con nombre y permisos
   exactos de `apps/*.manifest.json`, webhook desactivado, "Only on this account". En cada App:
   a) anota el **App ID**; b) "Generate a private key" (descarga `.pem`); c) "Install App" → Only select repositories → `Atomivid`.
   Si GitHub rechaza un nombre por estar ocupado, avísame: el slug está fijado en `identities.ts` (cambiarlo requiere PR).
2. **Guardar las claves** (Settings → Environments → https://github.com/hanzmo16-png/Atomivid/settings/environments):
   - `corrector-detector` → secreto `CORRECTOR_DETECTOR_PRIVATE_KEY` (contenido del `.pem` del detector).
   - `corrector-writer` → secreto `CORRECTOR_CORRECTOR_PRIVATE_KEY` (lo usan `claim` y `publish`; **no** va en `corrector-hold`,
     que solo guarda la clave del modelo).
   - Protección de los environments (Settings → Environments → cada uno → *Deployment branches and tags*): los cuatro
     (`corrector-detector`, `corrector-writer`, `corrector-hold`, `corrector-reviewer`) restringidos a la rama por defecto
     `claude/atomivid-mvp-setup-0079jv`; `corrector-hold` con *Required reviewers* = hanzmo16-png. Sin esto, un workflow de otra
     rama podría pedir esas claves.
   - `corrector-reviewer` → secreto `CORRECTOR_REVIEWER_PRIVATE_KEY`.
   Los App IDs no son secretos: pásamelos y los pongo como variables `CORRECTOR_{DETECTOR,CORRECTOR,REVIEWER}_APP_ID`.
3. **Elegir el modelo** (recomendado: API medida). Crea una clave NUEVA solo para el corrector en Anthropic (https://console.anthropic.com/settings/keys)
   u OpenAI (https://platform.openai.com/api-keys), pon en la consola del proveedor un límite mensual duro (≤ USD 20) y guárdala en
   `corrector-hold` como `CORRECTOR_MODEL_API_KEY`. Dime el modelo exacto (`anthropic:<modelo>` u `openai:<modelo>`).
4. **Autorizar presupuesto**: fusionar (o pedirme) el PR de `.github/corrector/budget.json` con `authorized:true`, límites 0.50/2/20 USD
   y el precio por millón de tokens del modelo elegido (fuente y fecha). Hasta entonces el tope efectivo es USD 0.
5. **Revisar y fusionar el PR de política** (`.github/corrector/policy.json`, fase 1). Sin él, todo se clasifica AMARILLO.
6. **Aplicar el ruleset** `ruleset.corrector-v2.proposed.json` (Settings → Rules → Rulesets). Es lo que impide por fuera que la App fusione o escriba en otras ramas.
7. **Encender**: cuando 1–6 estén hechos, crear la variable `CORRECTOR_V2_ENABLED=true`. Encender no gasta: cada ciclo se detiene
   antes del modelo hasta que apruebes la ejecución en `corrector-hold` (la primera aprobación es la primera reparación
   controlada, ver `PRIMERA-REPARACION-REAL.md`). Esa aprobación por ejecución se mantiene hasta que decidas quitarla.

### Riesgos residuales verificados

- **Workflows disparados por la App.** Un PR o push hecho con el token de la App del corrector (a diferencia del
  `GITHUB_TOKEN`) dispara los workflows `pull_request`/`push` del repositorio con el código de la rama `corrector/COR-*`.
  Auditoría del 3-dic sobre `0e5fd7f4`: **hoy ninguno recibe secretos**. Los `push` con secretos filtran ramas concretas
  que no incluyen `corrector/**`, y el único `pull_request` con secretos en el archivo (`mystery-shopper.yml`, de Codex)
  solo ejecuta en PR el job `pruebas`, que no usa secretos y tiene `contents: read`. Queda como requisito permanente:
  cualquier workflow nuevo con secretos debe excluir `corrector/**`. Vercel ya no despliega esas ramas (`vercel.json`).
- **Fuente AQL.** `source=aql` produce expedientes, pero ningún defecto de AQL cae hoy en la única categoría VERDE
  (`onboarding-pure-regression`): de esa fuente no saldrá ninguna reparación hasta ampliar la política.

### Endurecimientos aplicados (3-dic-2026)

- `claim`, `model-precheck` y `model` exigen `run_attempt=1`: re-ejecutar jobs fallidos ya no puede llamar dos veces al
  modelo (`RERUN_FORBIDDEN_SINGLE_ATTEMPT`). `publish` y `attest` sí se pueden repetir: solo concilian una reserva aún
  abierta (idempotente) y publican.
- `verify` solo aplica el parche en el runner; cada prueba corre en su propio contenedor `--network none`, con el repo
  montado en **solo lectura**, sin capacidades y con `no-new-privileges`, y el resultado es el código de salida del
  proceso principal. El parche no puede reescribir `tests.json` ni `.git`, ni dejar procesos vivos para `upload-artifact`.
- El revisor rechaza las formas directas de control de procesos (`process.exit`, `process.kill`, `detached:`, `nohup`…).
  Es una barrera adicional, no una garantía: se puede eludir con acceso indirecto, y por eso el aislamiento de arriba y tu
  revisión del PR siguen siendo lo que cuenta.

## Bloqueos exactos para ACTIVE / OPERATIONAL / VERIFIED

| Requisito | Estado | Bloquea |
|---|---|---|
| Identidades independientes | Código y workflow listos | Apps no creadas (pasos 1–2) |
| Modelo conectado bajo presupuesto | Adaptador y Cost Guard listos | Clave dedicada + precio + `authorized:true` (pasos 3–4) |
| Autorización por política | Motor listo; política fase 1 en PR | Merge de Hans (paso 5) |
| Confinamiento externo de la App | Ruleset propuesto | Aplicación por Hans (paso 6) |
| Detección Vercel | Adaptador listo | Fuente de logs de Vercel (token de solo lectura o log drain) no conectada |
| Reparación automática real comprobada | Solo fase 1 aislada con STUB | Requiere 1–6 y un defecto real VERDE |
| Activación formal | HOLD | `CORRECTOR_V2_ENABLED` sin definir (paso 7) |
