# Corrector 2.0: procedimiento de la primera reparación real

Ref.: t1142u. Requisito previo: **todos** los pasos A–F de [SOLICITUD-UNICA-PROPIETARIO.md](SOLICITUD-UNICA-PROPIETARIO.md),
más la autorización expresa de activación de Hans (paso G).

## 0. Qué cuenta como «defecto auténtico»
- Es una falla real en la rama por defecto, en una prueba de una categoría **GREEN** de `.github/corrector/policy.json`.
  Hoy la única es `onboarding-pure-regression`, que permite tocar solo `src/lib/onboarding/steps.ts`.
- **No se siembran bugs.** Hoy no existe ninguno: se corrieron 454 archivos de prueba y las fallas son ambientales.
  Los defectos de AQL vigentes son P1 y no son GREEN; la prueba `compatibilidad con el AQL nuevo…` demuestra que no se reparan.
- Origen del disparo:
  - La suite **Corrector GREEN suite** falla en un push a la rama por defecto → `workflow_run`.
  - Un build de Producción de Vercel falla → `deployment_status`.

## 1. Humo con identidades reales, USD 0 (antes del primer defecto)
1. Ve a https://github.com/hanzmo16-png/Atomivid/actions/workflows/corrector-v2.yml → *Run workflow*:
   - rama por defecto;
   - `source=ci`;
   - `source_run_id` = un run **exitoso** de «Corrector GREEN suite».
2. Qué se espera:
   - `gate` arma la ejecución.
   - `detect` usa la App **detector** y no encuentra jobs fallidos.
   - `claim` usa la App **corrector** y termina en `NO_SIGNAL`.
   - `model` **no se ejecuta** y **no pide aprobación**. USD 0.
3. Evidencia que hay que guardar: el id del run, el slug de cada App en el log de `assertAppToken` y que no hubo job «Modelo…».
   - El slug debe ser exactamente `atomivid-detector` y `atomivid-corrector`, y la instalación debe cubrir solo hanzmo16-png/Atomivid.
   - Si un slug o la instalación no coinciden, el job se detiene con `APP_TOKEN_*`. Corrige el paso A o el B y repite.

## 2. Reparación real (cuando aparezca el defecto)
1. Falla la GREEN suite en la rama por defecto y se dispara **Corrector 2.0** solo.
2. `detect` genera el expediente.
3. `claim` hace esto:
   - Clasifica el defecto. Si no es GREEN, se detiene con `BLOCKED` y no gasta nada.
   - Reclama el expediente por CAS en la rama `corrector/state`.
   - **Reserva el peor caso**, como máximo USD 0.341 con `gpt-6.2-sol`, contra los topes de 0.50 por reparación, 2 al día y 20 al mes.
4. El run **se detiene** en «Modelo (aprobación humana, solo clave del modelo)», en el environment `corrector-hold`.
   - Hans revisa el resumen de `claim` (expediente, archivos, reserva) y pulsa **Approve** antes de 60 min.
   - Si no lo quiere, pulsa **Reject**: la reserva se concilia en USD 0.
5. `model` corre en un job que solo tiene `CORRECTOR_MODEL_API_KEY`:
   - pre-chequeo del reclamo y de la reserva en la rama pública;
   - **una** llamada a OpenAI Responses;
   - `usage` guardado de inmediato;
   - parche limitado a la allowlist.
6. `verify` corre **sin secretos**: aplica el parche y ejecuta las pruebas de la política.
7. `review` usa la App **reviewer** y hace una revisión estática; no ejecuta código. Su veredicto queda atado por hash.
8. `publish` usa la App **corrector**:
   - **concilia el costo con el `usage` real**;
   - si todo aprobó, empuja `corrector/<expediente>` y abre un **PR en BORRADOR**.
9. `attest`: la App reviewer comenta en el PR con un **COMMENT, nunca APPROVE**.
10. **Hans decide** si lo fusiona. El corrector no fusiona ni despliega; RF1 lo impide.

## 3. Comprobaciones después del run
- El costo real está en `https://github.com/hanzmo16-png/Atomivid/blob/corrector/state/corrector/cost.json` (reserva `SETTLED` con `usage`) y en el cuerpo del PR.
- Si queda **`UNCERTAIN`**, el gasto se bloquea solo. Revisa el uso en el panel de OpenAI antes de reanudar.
- El estado del expediente está en `corrector/state.json` de la misma rama.

## 4. Paro
- Inmediato: pon `CORRECTOR_V2_ENABLED=false`. Lo revisan el gate, claim, el pre-chequeo, model y publish.
- Persistente: `ownerStop` en `corrector/state.json` (rama `corrector/state`). claim, el pre-chequeo y model lo respetan, y el corrector nunca lo borra.
- Gasto: la violación de cualquier tope apaga `spendEnabled` en el ledger y hace falta una revisión manual.
