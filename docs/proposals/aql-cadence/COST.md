# Costo acreditado del cron AQL (#320 B, tope de Hans: USD 1/mes solo para esta función, t992u)

Fuente de precios: https://vercel.com/docs/functions/usage-and-pricing (consultada el 28-nov-2026). En Pro, las invocaciones,
la CPU activa y la memoria aprovisionada se facturan on-demand:
- Invocaciones: USD 0.60 por millón.
- CPU activa: USD 0.128/h (iad1) a USD 0.221/h (gru1, la región más cara).
- Memoria: USD 0.0106 a 0.0183 por GB-h.
El equipo ya factura uso on-demand (FOCUS 2026-11-26: USD 11.76/día), así que el crédito Pro no absorbe este costo; se calcula como costo marginal real.

Volumen: la expresión `23,53 * * * *` da 48 invocaciones/día, como máximo 1,488 en un mes de 31 días. Vercel solo invoca según la expresión.

Medido el 28-nov en el box:
- Lógica del tick (sin red): 0.024 ms de CPU por ejecución, promedio de 1,000 ejecuciones con 100 runs simulados.
- Latencia de `GET .../runs` a api.github.com: 0.24 a 0.29 s en 5 muestras. El POST /dispatches es similar.
- Duración esperada: ~0.6 s más un posible arranque en frío (~0.5 s), es decir, ~1.1 s.

| Escenario | Invocaciones | CPU activa | Memoria | Total/mes |
|---|---|---|---|---|
| Esperado (iad1, 2 GB, 1.1 s, 50 ms CPU) | 0.0009 | 0.0026 | 0.0093 | **≈ USD 0.013** |
| Peor caso absoluto (gru1, 4 GB máx. Pro, 8 s de `maxDuration` al 100% CPU, 1,488 llamadas) | 0.0009 | 0.731 | 0.242 | **≈ USD 0.97** |

El peor caso queda por debajo de USD 1 porque está acotado por:
- `maxDuration = 8` y un timeout de 2.5 s por llamada a GitHub;
- un máximo de 4 llamadas de red por tick (lista 24 h, en cola, en curso, despacho);
- la frecuencia fija del cron.

Controles:
- Interruptor `AQL_CRON_ENABLED`, apagado por defecto. Si no vale exactamente `"true"`, la ruta responde DISABLED sin llamadas de red.
- Auth `CRON_SECRET`, comparada en tiempo constante.
- Deduplicación por franja de 30 min: cualquier `repository_dispatch` creado en la franja hace que se omita el tick.
- No despacha si hay una ejecución en cola o en curso.
- Tope duro diario de 48 despachos en 24 h. `AQL_CRON_MAX_PER_DAY` solo puede bajarlo, nunca subirlo.
- El token (`AQL_DISPATCH_TOKEN`) nunca se registra ni se devuelve, y hay una prueba que lo verifica.

Verificación tras el despliegue: leer la duración real en los runtime logs de `/api/cron/aql` y documentarla aquí antes de poner `AQL_CRON_ENABLED=true`.
Reversión: `AQL_CRON_ENABLED=false`, que surte efecto sin desplegar, o revertir el PR.
