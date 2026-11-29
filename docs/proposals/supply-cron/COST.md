# Costo del cron de observación de saldos (`/api/cron/supply`)

Precios tomados de la documentación pública de Vercel Functions (Pro, on-demand),
28 de noviembre de 2026 — la misma fuente que `docs/proposals/aql-cadence/COST.md`.

- Invocaciones: 0,60 USD / millón
- CPU: 0,128 USD/h (iad1) — 0,221 USD/h (gru1)
- Memoria: 0,0106 USD/GB-h (iad1) — 0,0183 USD/GB-h (gru1)

Frecuencia propuesta: `*/5 * * * *` → 12 invocaciones/hora × 24 × 31 = **8.928 / mes**.
`maxDuration` de la ruta: **15 s** (antes 120 s). El interruptor
`SUPPLY_CRON_ENABLED` queda en **false** por defecto: la ruta autentica, registra
`DISABLED` y vuelve sin llamar a proveedores ni al ledger.

**Este cron NO se registra en `vercel.json` en este PR.** El test
`src/lib/orchestrator/readiness.test.ts` (t992u) exige que `crons` contenga
únicamente el tick AQL (`/api/cron/aql`, `23,53 * * * *`). Añadir
`/api/cron/supply` rompe esa prueba (`crons may only hold the AQL tick`).
Hace falta autorización expresa de Hans para ampliar esa excepción y
entonces sí editar `vercel.json` y el test, de forma acotada.

`SUPPLY_RESUME_ENABLED` permanece en false. Este cron no reanuda la cola ni
dispara generaciones.

El cupo t992u (hasta 1 USD/mes de cron, «solo para esta función») cubrió el
cron AQL (`/api/cron/aql`, 48/día). Esta función es distinta. El caso esperado
con el interruptor apagado cabe holgadamente bajo 1 USD. El peor caso con el
interruptor **encendido** no cabe; habilitarlo requiere autorización expresa
(véase el texto exacto en `docs/proposals/resource-sentinel-cert/APPROVAL.md`).

## Interruptor apagado (despliegue inicial)

La invocación es un 401 o un 200 `DISABLED` de milisegundos. No hay llamadas a
ElevenLabs, HeyGen, fal.ai ni Supabase de observación.

| Escenario | Duración | Memoria | Región | Invocaciones | CPU | Memoria | Total / mes |
|---|---|---|---|---|---|---|---|
| Esperado | 0,3 s, ~20 ms CPU | 2 GB | iad1 | 8.928 | ≈ 0,01 USD | ≈ 0,016 USD | **≈ 0,03 USD** |
| Conservador (arranque en frío) | 1 s, 200 ms CPU | 2 GB | iad1 | 8.928 | ≈ 0,06 USD | ≈ 0,053 USD | **≈ 0,12 USD** |
| Peor caso de la ruta apagada | 2 s al 100 % CPU | 2 GB | gru1 | 8.928 | ≈ 1,10 USD | ≈ 0,18 USD | **≈ 1,28 USD** |

El peor caso de 2 s al 100 % CPU en gru1 supera 1 USD. Es un techo teórico
(la ruta apagada no hace I/O de proveedores). El esperado y el conservador
quedan bajo 0,12 USD/mes.

AQL esperado ≈ 0,013 USD/mes + este cron apagado ≈ 0,03 USD/mes → **≈ 0,04 USD/mes**
combinados en el caso esperado. No se habilita ningún otro cron en este cambio.

## Interruptor encendido (requiere autorización)

Cinco consultas de saldo (ElevenLabs, Runway, HeyGen, Recraft+FLUX vía fal.ai).
OpenAI y Anthropic no tienen API de saldo; este cron no las inventa.

| Escenario | Duración | Memoria | Región | CPU | Memoria | Invocaciones | Total / mes |
|---|---|---|---|---|---|---|---|
| Esperado (5 s pared, 400 ms CPU, 2 GB, iad1) | 5 s | 2 GB | iad1 | ≈ 0,13 USD | ≈ 0,26 USD | ≈ 0,005 USD | **≈ 0,40 USD** |
| Conservador (8 s, 1 s CPU, 2 GB, iad1) | 8 s | 2 GB | iad1 | ≈ 0,32 USD | ≈ 0,42 USD | ≈ 0,005 USD | **≈ 0,75 USD** |
| Peor caso (15 s al 100 % CPU, 4 GB, gru1) | 15 s | 4 GB | gru1 | ≈ 8,22 USD | ≈ 2,72 USD | ≈ 0,005 USD | **≈ 10,95 USD** |

El peor caso encendido **supera el cupo de 1 USD/mes**. No se enciende el
interruptor en este PR. El texto de autorización está en APPROVAL.md.

GitHub Actions `supply-observe.yml` conserva su `schedule:` mientras el
interruptor esté apagado (es el único observador vivo). Tras acreditar el
cadence de Vercel y encender el interruptor, un PR de seguimiento elimina ese
`schedule:` para no duplicar planificadores (misma secuencia que AQL #369 → #370).
