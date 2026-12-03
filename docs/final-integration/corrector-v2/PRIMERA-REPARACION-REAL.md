# Corrector 2.0 — primera reparación real (controlada y reversible, máx. USD 0.50)

Refs.: t1142u, t1144u. Requisito: completar [SOLICITUD-UNICA-PROPIETARIO.md](SOLICITUD-UNICA-PROPIETARIO.md) y que Hans haya dado la frase de activación.

## Garantías
- **Tope:** USD 0.50 por reparación (peor caso reservado ≤ USD 0.341), USD 2 al día, USD 20 al mes. Un solo intento por expediente y una sola llamada al modelo (`gpt-6.2-sol`).
- **Controlada:** hay tres puntos donde tú decides: (1) el expediente debe ser GREEN, (2) tú apruebas el job «Modelo…», (3) tú decides si fusionas el PR.
- **Reversible:** el único cambio posible es un PR en BORRADOR en una rama `corrector/<expediente>`, sobre un único archivo permitido por la política. Nada llega a la rama por defecto sin que tú lo fusiones.
- **Qué es un defecto auténtico:** una falla real en la rama por defecto en una prueba GREEN de `.github/corrector/policy.json`.
  Hoy solo `onboarding-pure-regression` (permite únicamente `src/lib/onboarding/steps.ts`). **No se siembran bugs.**
  Hoy no existe ninguno (454 archivos de prueba corridos; las fallas son ambientales). Los defectos P1 del AQL no son GREEN y el corrector no los toca.

## Paso 0 — humo a USD 0 con las identidades reales (antes de cualquier defecto)
1. Lo lanza **Grok** (G3 de la solicitud, solo tras la frase): `gh workflow run corrector-v2.yml --ref claude/atomivid-mvp-setup-0079jv -f source=ci -f source_run_id=<run exitoso de «Corrector GREEN suite»>`.
   Equivale a https://github.com/hanzmo16-png/Atomivid/actions/workflows/corrector-v2.yml → *Run workflow*.
   Ensayo USD 0 del gate real (t1147u): sin `CORRECTOR_V2_ENABLED` → `armed=false`; con `true` y dispatch de la rama por defecto → armado; re-ejecución, otra rama, fork, PR o Preview de Vercel → bloqueado.
2. Esperado:
   - `gate` arma; `detect` (App detector) y `claim` (App corrector) corren y terminan en `NO_SIGNAL`.
   - **No** aparece el job «Modelo…» ni pide aprobación. Costo USD 0.
3. Si falla con `IDENTITY:APP_SLUG_MISMATCH` o `IDENTITY:INSTALLATION_NOT_SCOPED_TO_ATOMIVID`: revisa que el Client ID esté en su environment y que la App esté instalada solo en Atomivid. Corrige y repite.
4. Guarda el id del run como evidencia.

## Paso 1 — disparo real
Cuando una prueba GREEN falle en la rama por defecto, el workflow **Corrector 2.0** arranca solo
(`Corrector GREEN suite` en cada push, o un build de Producción fallido de Vercel).

## Paso 2 — qué pasa, en orden
1. `detect` (solo lectura) arma el expediente.
2. `claim`: clasifica; si no es GREEN termina en `BLOCKED` sin gasto. Si es GREEN, ensaya el Cost Guard **antes** de consumir el intento, reclama por CAS en la rama `corrector/state` y **reserva el peor caso**.
3. El run **se detiene** en «Modelo (aprobación humana, solo clave del modelo)» (environment `corrector-hold`). Revisa en el resumen de `claim` el expediente y la reserva y elige:
   - **Approve** (tienes 60 min; después el pre-chequeo se detiene antes de llamar y no se cobra), o
   - **Reject** → la reserva se concilia en USD 0.
4. `model`: pre-chequeo (reclamo, reserva, gasto habilitado, período, STOP) → **una** llamada a OpenAI → parche limitado a la allowlist.
5. `verify` (sin secretos): aplica el parche y corre cada prueba de la política en un contenedor sin red y en solo lectura.
6. `review` (App reviewer): revisión estática independiente.
7. `publish` (App corrector): concilia el costo con el `usage` real; si todo aprobó, abre el **PR en BORRADOR**. `attest`: el revisor comenta (COMMENT, nunca APPROVE).
8. **Tú** revisas el PR y decides. El corrector nunca fusiona.

**No uses «Re-run jobs»** en un run del corrector para repetir el modelo: `claim`, el pre-chequeo y `model` se niegan en el intento 2
(`RERUN_FORBIDDEN_SINGLE_ATTEMPT`) para que el modelo nunca se cobre dos veces. Si algo falló, el expediente queda
reclamado; el reintento es un run nuevo y solo tras revisar `corrector/cost.json`. Repetir solo `publish` sí está permitido
(concilia la reserva si quedó abierta).

## Paso 3 — verificar después
- Costo real: https://github.com/hanzmo16-png/Atomivid/blob/corrector/state/corrector/cost.json (la reserva en `SETTLED`, con `usage`) y en el cuerpo del PR. Debe ser ≤ USD 0.50.
- Si la reserva queda `UNCERTAIN`, el gasto se bloquea solo: revisa el consumo en el panel de OpenAI antes de reanudar.
- Estado del expediente: `corrector/state.json` en la rama `corrector/state`.

## Rollback (de menor a mayor)
1. **No quiero ese parche:** cierra el PR en borrador y borra la rama `corrector/<expediente>` (https://github.com/hanzmo16-png/Atomivid/branches). No toca nada más.
2. **Ya lo fusioné y no sirve:** revierte con el botón *Revert* del PR (otro PR que tú fusionas). El archivo afectado es solo `src/lib/onboarding/steps.ts`.
3. **Parar el corrector:** `CORRECTOR_V2_ENABLED` = `false` (o bórrala): https://github.com/hanzmo16-png/Atomivid/settings/variables/actions. Cualquier run en curso se detiene en el siguiente chequeo.
4. **Parada que el corrector no puede deshacer:** agrega `ownerStop` en `corrector/state.json` (ver el procedimiento único).
5. **Cortar el gasto:** revoca la clave `CORRECTOR_MODEL_API_KEY` en https://platform.openai.com/api-keys y borra el secreto de `corrector-hold`.
6. **Desinstalar identidades:** https://github.com/settings/installations → *Configure* → *Uninstall* en cada App.
7. **Desactivar protecciones:** pon RF1/RF2/RF3 en *Disabled* (https://github.com/hanzmo16-png/Atomivid/settings/rules). Es completamente reversible.
