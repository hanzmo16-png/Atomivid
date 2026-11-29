# Costo del cron de observación de saldos (`/api/cron/supply`)

Variante acotada: **peor caso ≤ USD 1/mes**. No se registra en `vercel.json`
en este cambio (la invariante t992u / `readiness.test.ts` sigue exigiendo
solo el tick AQL). Este documento es la base de una autorización posterior.

Fuente de precios: https://vercel.com/docs/functions/usage-and-pricing
(consultada el 29-nov-2026; mismas tarifas que `docs/proposals/aql-cadence/COST.md`,
28-nov-2026). Fluid compute, Pro, on-demand (el crédito Pro del equipo no
absorbe este costo; se calcula como costo marginal, FOCUS 2026-11-26):

- Invocaciones: USD 0.60 / millón
- CPU activa: USD 0.128/h (iad1, cle1, pdx1) — USD 0.221/h (gru1, la más cara)
- Memoria aprovisionada: USD 0.0106/GB-h (iad1) — USD 0.0183/GB-h (gru1)

La CPU se factura solo mientras el código corre, no durante I/O. La memoria
se factura por el tiempo de vida de la instancia, incluido el I/O, hasta que
termina la última petición. El peor caso (mismo criterio que AQL) asume
región gru1, 4 GB (máximo Fluid Pro: 2 GB por defecto o 4 GB «Performance»),
y el 100 % de `maxDuration` en CPU y en pared.

Frecuencia propuesta: `*/5 * * * *` → 12 invocaciones/hora × 24 × 31 =
**8.928 / mes**. `maxDuration` de la ruta: **1 s** (literal de segmento Next).
No se puede bajar la memoria por debajo de 2 GB en Fluid Pro
(https://vercel.com/docs/functions/configuring-functions/memory, 29-nov-2026).
No se añade `functions` a `vercel.json` (esa clave la rechaza
`vercelConfigProblems`).

El interruptor `SUPPLY_CRON_ENABLED` queda en false por defecto.
`SUPPLY_RESUME_ENABLED` permanece en false.

Parada presupuestaria (t1023u), verificada en pruebas aisladas antes de
encender el interruptor: cada invocación se estima de forma conservadora
(gru1, 4 GB, segundos con techo de `maxDuration`) y se suma en el mes UTC.
Si el siguiente peor caso no cabe en USD 1 (o en un tope menor vía
`SUPPLY_CRON_MONTHLY_BUDGET_USD`, que solo puede bajarlo), la ruta
responde `BUDGET_STOPPED` y no llama a proveedores. Si el registro no es
legible, responde `BUDGET_UNVERIFIED` y tampoco observa. No hay reintentos
automáticos del monitor. La tabla `pi_supply_cron_budget_events` es nueva y
vacía; no toca el ledger PI. No se aplica ni se enciende el interruptor
hasta que esa tabla exista en producción y las pruebas del guarda estén
verdes. El `schedule:` de GitHub se mantiene hasta acreditar el cadence.


Tope de 1 s a 8.928 invocaciones:

| Escenario (gru1, 4 GB, 100 % CPU, 1 s) | Invocaciones | CPU | Memoria | Total / mes |
|---|---|---|---|---|
| Peor caso absoluto | ≈ 0.005 | ≈ 0.548 | ≈ 0.181 | **≈ USD 0.73** |
| Igual a 2 GB (default Fluid) | ≈ 0.005 | ≈ 0.548 | ≈ 0.091 | **≈ USD 0.64** |

Cálculo del peor caso a 4 GB: `8928 × (1/3600) × 0.221 + 8928 × (1/3600) × 4 × 0.0183 + 8928 × 0.60 / 1e6`.

Con `maxDuration = 2` el mismo peor caso gru1/4 GB sería ≈ USD 1.47 (> 1).
Con 15 s era ≈ USD 10.95. Por eso esta variante usa **1 s**, no un anclaje
de región: `preferredRegion = "iad1"` dejaría 2 s bajo 1 USD en iad1
(≈ 0.85 a 4 GB), pero si Vercel no honra el ancla y corre en gru1 se
superaría el tope. No se depende de esa ancla.

## Interruptor apagado (si se llegara a registrar el cron sin encenderlo)

La ruta autentica, registra `DISABLED` y vuelve sin llamar a proveedores.

| Escenario | Duración | Memoria | Región | Total / mes |
|---|---|---|---|---|
| Esperado | 0,3 s pared, ~20 ms CPU, 2 GB, iad1 | 2 GB | iad1 | **≈ USD 0.03** |
| Conservador (arranque en frío acotado a 1 s) | 1 s, 200 ms CPU, 2 GB, iad1 | 2 GB | iad1 | **≈ USD 0.08** |
| Peor caso (1 s al 100 % CPU, 4 GB, gru1) | 1 s | 4 GB | gru1 | **≈ USD 0.73** |

## Interruptor encendido

Cinco lecturas de saldo en serie (ElevenLabs, Runway, HeyGen, Recraft+FLUX
vía fal.ai; `monitorSupply` no las paraleliza). OpenAI y Anthropic no tienen
API simple de saldo; este cron no las inventa. Con un tope de 1 s, un
arranque en frío o una API lenta puede cortar el tick (HTTP 504 / `ERROR`);
el siguiente ciclo a los 5 minutos reintenta. Eso puede dejar un saldo
temporalmente viejo; no se alarga `maxDuration` por encima de 1 s sin una
nueva autorización, porque el peor caso dejaría de caber en USD 1/mes.

| Escenario | Duración | CPU activa | Memoria | Región | Total / mes |
|---|---|---|---|---|---|
| Esperado (1 s pared, 200 ms CPU, 2 GB, iad1) | 1 s | 200 ms | 2 GB | iad1 | **≈ USD 0.12** |
| Conservador (1 s, 400 ms CPU, 2 GB, iad1) | 1 s | 400 ms | 2 GB | iad1 | **≈ USD 0.16** |
| Peor caso (1 s al 100 % CPU, 4 GB, gru1) | 1 s | 1 s | 4 GB | gru1 | **≈ USD 0.73** |

AQL esperado ≈ 0.013 USD/mes + este cron en el peor caso ≈ 0.73 → combinados
siguen en presupuestos distintos (t992u cubrió solo AQL). Esta función es
otra; su propio tope propuesto es USD 1/mes, y el peor caso (0.73) cabe.

GitHub Actions `supply-observe.yml` conserva su `schedule:` mientras el
interruptor esté apagado o el cron de Vercel no esté registrado (único
observador vivo). Tras acreditar el cadence de Vercel y encender el
interruptor, un PR de seguimiento elimina ese `schedule:` (secuencia AQL
#369 → #370).
