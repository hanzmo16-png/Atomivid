# Corrector 2.0: lo que solo tú puedes hacer, Hans (una sola sesión, ~40 min)

Ref.: t1142u. Todo sigue en **HOLD**. Hasta el paso 10 no se gasta nada.
Abre todo con tu sesión de GitHub **hanzmo16-png** y la de Vercel (equipo atomivid).

## A. GitHub Apps (3)
1. Abre la página: https://atomivid-git-grok-corrector-v2-atomivid.vercel.app/corrector-setup/index.html
2. Crea **atomivid-detector**:
   - Pulsa el botón 1 → **Create GitHub App**.
   - Se descarga el `.pem` y ves el Client ID. Anótalo.
3. Instálala solo en Atomivid: https://github.com/apps/atomivid-detector/installations/new → **Only select repositories → Atomivid**.
4. Repite con **atomivid-corrector**. Instálala en https://github.com/apps/atomivid-corrector/installations/new
5. Repite con **atomivid-reviewer**. Instálala en https://github.com/apps/atomivid-reviewer/installations/new

> Si la página falla: ve a https://github.com/settings/apps → la App → *Generate a private key*.

## B. Secretos y variables (los pones tú; yo no toco secretos)
6. Ve a **corrector-detector**: https://github.com/hanzmo16-png/Atomivid/settings/environments/29083281722/edit
   - Variable `CORRECTOR_DETECTOR_CLIENT_ID`
   - Secreto `CORRECTOR_DETECTOR_PRIVATE_KEY` (pega todo el .pem)
7. Ve a **corrector-writer**: https://github.com/hanzmo16-png/Atomivid/settings/environments/29088100455/edit
   - Variable `CORRECTOR_CORRECTOR_CLIENT_ID`
   - Secreto `CORRECTOR_CORRECTOR_PRIVATE_KEY`
8. Ve a **corrector-reviewer**: https://github.com/hanzmo16-png/Atomivid/settings/environments/29083283437/edit
   - Variable `CORRECTOR_REVIEWER_CLIENT_ID`
   - Secreto `CORRECTOR_REVIEWER_PRIVATE_KEY`
9. Borra los 3 `.pem` de Descargas.

## C. OpenAI (clave exclusiva)
10. Crea el proyecto **atomivid-corrector**: https://platform.openai.com/settings/organization/projects
    - Pon un presupuesto de USD 20 al mes.
    - Ojo: **el presupuesto de OpenAI es solo una alerta, no un tope**.
11. Si quieres un tope duro, usa saldo prepagado y apaga la recarga automática: https://platform.openai.com/settings/organization/billing/overview
12. Crea la clave: https://platform.openai.com/api-keys
    - Elige el proyecto atomivid-corrector.
    - Tipo **Restricted**, con solo *Model capabilities = Write*.
13. Ve a **corrector-hold**: https://github.com/hanzmo16-png/Atomivid/settings/environments/29066332485/edit
    - Agrega el secreto `CORRECTOR_MODEL_API_KEY`.
    - No reutilices el `OPENAI_API_KEY` del repo.
14. Crea la variable de repo `CORRECTOR_MODEL` = `openai:gpt-6.2-sol`: https://github.com/hanzmo16-png/Atomivid/settings/variables/actions/new

## D. (Opcional) Logs de runtime de Vercel
15. Crea el token `corrector-logs-read` (alcance atomivid, caducidad 30 días): https://vercel.com/account/settings/tokens
16. Guárdalo como secreto `VERCEL_LOGS_READ_TOKEN` en **corrector-detector** (enlace del paso 6).

## E. Revisar y fusionar (tú fusionas)
17. Fusiona **#391**: https://github.com/hanzmo16-png/Atomivid/pull/391
18. Fusiona **#392**: https://github.com/hanzmo16-png/Atomivid/pull/392 (presupuesto authorized:true, ref t1051u)

## F. Protecciones (ya creadas, apagadas)
19. Pon **Active** cada una:
    - RF1: https://github.com/hanzmo16-png/Atomivid/settings/rules/28436221
    - RF2: https://github.com/hanzmo16-png/Atomivid/settings/rules/28436224
    - RF3: https://github.com/hanzmo16-png/Atomivid/settings/rules/28436226
20. (Recomendado) Pon el corrector viejo de #390 en `false` para que no haya dos correctores: `CORRECTOR_RUNNER_ENABLED` en https://github.com/hanzmo16-png/Atomivid/settings/variables/actions
    - Hoy está en `true`, pero ese runner solo arranca a mano.

## G. Autorización de activación (yo no activo nada sin esto)
21. Respóndeme: **«Autorizo activar el Corrector 2.0»**.
22. Crea la variable de repo `CORRECTOR_V2_ENABLED` = `true`: https://github.com/hanzmo16-png/Atomivid/settings/variables/actions/new
23. En el primer run, aprueba el job **«Modelo…»** en *Review deployments*: https://github.com/hanzmo16-png/Atomivid/actions/workflows/corrector-v2.yml
    - Si no lo quieres, pulsa **Reject** (se libera en USD 0).

**Apagado de emergencia:** pon `CORRECTOR_V2_ENABLED` en `false` o bórrala.
Si quieres un STOP persistente que el corrector no puede borrar, en https://github.com/hanzmo16-png/Atomivid/edit/corrector/state/corrector/state.json agrega
`"ownerStop": {"at": "<fecha>", "by": "hanzmo16-png", "reason": "<motivo>"}`.
