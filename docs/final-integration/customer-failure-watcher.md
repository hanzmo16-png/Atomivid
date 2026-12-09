# Vigilante de fallas de clientes

**Qué hace:** cada ~10 minutos revisa si a algún cliente le falló un trabajo (guion de documental, video, narración,
podcast, Podcast Studio, avatar o voz clonada). Si hay una falla nueva, abre un issue con la etiqueta `falla-cliente`
asignado a `@hanzmo16-png`. GitHub te avisa por correo y en la app. Si la falla es técnica en el guion de documental y
está permitido, la manda **una vez** al Corrector 2.0 para que la diagnostique.

## Piezas

| Pieza | Archivo |
|---|---|
| Función de solo lectura en Supabase | `supabase/migrations/20261209042448_customer_failure_watcher.sql` (`public.watcher_customer_failures`) |
| Workflow cada 10 min | `.github/workflows/customer-failure-watcher.yml` |
| Lógica (validación, deduplicación, texto del aviso) | `src/lib/customer-watcher/watch.ts` |
| CLI `scan` / `alert` | `src/lib/customer-watcher/cli.ts` |
| Pruebas | `src/lib/customer-watcher/watch.test.ts` (corren en `corrector-v2-tests`) |
| Entrada al corrector | `corrector-v2.yml` (`source=customer-job`), `detect.ts` (`fromCustomerJob`), categoría `documentary-script-failure` en `.github/corrector/policy.json` |

## Qué datos salen de la base

Solo metadatos técnicos: tabla, id, etapa (texto del sistema), tipo de falla, código de error (o una firma md5 del
mensaje en tablas sin código), intento y horas. **Nunca** tema, guion, entradas, mensajes al cliente, `user_id` ni correo.
El repositorio es **público**: el issue muestra solo los primeros 8 caracteres del id y una clave hasheada.

La función es `SECURITY DEFINER`, `STABLE`, `search_path` vacío, y solo la puede ejecutar `service_role`
(revocada para `anon`, `authenticated` y `public`).

## Aislamiento

- `scan`: tiene la llave de Supabase y **ningún** permiso de GitHub. Solo llama a `/rest/v1/rpc/watcher_customer_failures`
  en `https://<ref>.supabase.co`. Si la llamada falla, solo registra el código HTTP, nunca el cuerpo.
- `alert`: tiene el `GITHUB_TOKEN` (`issues: write`, `actions: write`) y **ninguna** llave de Supabase.
- Si no puede leer los avisos anteriores, no abre nada, para no avisarte dos veces.

## Deduplicación

Clave = tabla + id + intento + código. La misma falla avisa **una vez**. Si pulsas «Reanudar» y vuelve a fallar, cambian
el intento o el código, y llega un aviso nuevo. Hay un máximo de 10 issues por revisión; el resto se agrupa en un solo
issue de resumen. La ventana es de 72 horas (`CUSTOMER_WATCHER_WINDOW_HOURS`).

## Corrector

- Solo pasa al corrector `documentary_script_jobs` con `failure_kind=technical` y con código. Lo editorial o
  interrumpido solo avisa.
- Máximo 1 envío por revisión. Además, el corrector deduplica por tabla + etapa + tipo: la misma falla repetida no
  gasta otro intento.
- La categoría `documentary-script-failure` permite tocar **un** archivo (`narrative-fragments.ts`) y hasta 20 líneas, con
  la prueba `documentary-script.test.ts`. `script-durability.test.ts` quedó fuera porque, con el arreglo de #424, la petición pasaría el tope de 30,000 tokens de entrada (lo comprueba una prueba). El resultado siempre es un **PR borrador**.
- Siguen los mismos topes de gasto (USD 0.50 por reparación, 2 al día, 20 al mes; `budget.json`). La llamada al modelo
  espera tu aprobación en `corrector-hold`. Nada se une ni se despliega solo.
- `documentary-script.ts` (≈44 KB) **no** está en la lista permitida: no cabe en el tope de 30,000 tokens de entrada por
  llamada. Las fallas que nacen ahí llegan como aviso y expediente, pero el arreglo lo hace una persona.

## Encendido (lado de Hans)

1. Los secretos `SUPABASE_URL` y `SUPABASE_SERVICE_ROLE_KEY` **ya existen** en el repo. No hace falta crear otros.
2. Variable `CUSTOMER_WATCHER_ENABLED=true` → enciende los avisos.
3. Variable opcional `CUSTOMER_WATCHER_CORRECTOR=true` → además envía fallas elegibles al corrector. Requiere también
   `CORRECTOR_V2_ENABLED=true`.
4. Variable opcional `CUSTOMER_WATCHER_WINDOW_HOURS` (por omisión 72).
5. Para recibir correo: en GitHub → Settings → Notifications, deja activado «Email» en *Participating, @mentions and
   custom*. El issue te menciona y te asigna.

Para apagarlo, pon `CUSTOMER_WATCHER_ENABLED=false` o borra la variable.

## Límites

- GitHub puede retrasar los workflows programados entre 5 y 15 minutos, o más en horas pico. Además, si el repo pasa 60
  días sin actividad, GitHub pausa el horario.
- No detecta trabajos «atorados» que nunca llegan a `failed`. Solo detecta fallas registradas.
- Usa la llave `service_role`, que existe hoy. El código solo llama a la función de lectura y el job no tiene permisos
  de GitHub, pero la llave es poderosa. Una mejora futura sería una llave dedicada con un rol propio.


## WhatsApp (canal principal, apagado por defecto)

Ver [docs/watcher-whatsapp.md](../watcher-whatsapp.md). Con `WHATSAPP_ALERTS_ENABLED` sin definir el vigilante funciona exactamente como se describe arriba.
