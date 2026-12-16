# Rediseño comercial ATOMIVID — categorías sobre dos motores

Rama `claude/commercial-redesign-20261216`, basada en la rama por defecto `claude/atomivid-mvp-setup-0079jv` @ `a1c928915416a77180855d7692a90fef8a1f55eb`. Este cambio es solo de interfaz, navegación y experiencia. No incluye migraciones, secretos, proveedores de pago, cambios de datos, fusión ni despliegue; la integración y la liberación son de Codex.

## Qué cambia para el cliente

1. **Portada (`/dashboard`)**: el bloque «¿Qué quieres crear hoy?» (Reel / Podcast / YouTube) se sustituye por **«¿Qué clase de video quieres producir?»** con cuatro categorías:

   | Categoría | Motor existente | Formato | Duración |
   |---|---|---|---|
   | YouTube Long Form | Long Form | 16:9 | 3–30 min |
   | Reels, TikTok y Shorts | Reel | 9:16, 1080×1920 | 15 / 30 / 60 / 90 s |
   | Documentales y educación | Long Form | 16:9 | 3–30 min |
   | Publicidad y promoción | Reel (vertical) o Long Form (horizontal) | 9:16 o 16:9 | 15–90 s o 3/5 min |

   No hay motores nuevos: las categorías se reparten entre los dos motores que ya existen.
2. **`/dashboard/crear`** (paso 1): selector de categorías. Lo abren «Nuevo video» en la cabecera y el botón central del dock móvil.
3. **`/dashboard/crear/<categoría>`** (paso 2): formulario propio de la categoría, con su resumen, el texto exacto que recibirá el guionista (con contador frente al límite del motor), el costo y la validación. Si la cuenta no tiene acceso a la categoría, la página responde 404. **Nada se crea ni se cobra aquí.**
4. **«Continuar: revisar y crear»** abre el **formulario real del motor**, con todo precargado:
   - Long Form: `/dashboard/long-form/new?topic=…&language=…&duration_minutes=…`. Esa página ya admitía estos parámetros.
   - Reel: `/dashboard/new?formato=reel&idea=…&estilo=…&duracion=…&idioma=…&categoria=…`. Los parámetros nuevos son `estilo`, `duracion`, `idioma` y `categoria`. Solo se aceptan valores que el formulario ofrece (`parseReelPrefill`).

   La solicitud, la clave de idempotencia, la cuota, el techo de gasto y la autorización siguen en esos formularios, sin cambios.
5. **El seguimiento y la descarga** no cambian: se hacen en «Mis proyectos», `ResultView` y las páginas de cada trabajo.

### Perfiles y opciones (todas tienen efecto real)

- **YouTube Long Form**: Documental cinematográfico, Historia y misterio, Ciencia y tecnología, Narración de historias, Divulgación y entretenimiento, Educativo y explicativo. El perfil entra en el tema entre paréntesis: `Göbekli Tepe (historia y misterio)`.
- **Reels**: Contenido narrado, Historia corta, Educación rápida, Entretenimiento, Misterio y terror, Motivación y Actualidad. Cada tipo se traduce a uno de los **siete estilos reales** del Reel (`REEL_PURPOSES[].style`).
- **Documentales**: Audiencia, Profundidad, Tono, Estructura y Estilo visual. Las opciones neutras no añaden texto. El estilo visual es una dirección para el guionista, y el plan visual se revisa antes de confirmar; así se le dice al cliente.
- **Publicidad**: Empresa*, Eslogan, Producto o servicio*, Descripción, Público, Beneficios, Oferta, Llamada a la acción* (los campos con * son obligatorios), Estilo audiovisual (cuatro tonos, cada uno con su estilo real de Reel), Formato vertical u horizontal, Duración e Idioma. Todo se compone en el brief del guion.
- **Voz**: Reel usa `ReelVoicePicker` en el paso siguiente si la cuenta tiene selección de voz; Long Form la elige al configurar la producción, después de revisar el guion. Se le dice tal cual al cliente.

### Costos (solo datos verificables)

- **Long Form**: techo del guion para los minutos elegidos, de `configuredScriptCostCeilings()`. Es la misma cifra que `ScriptCostNote`. La producción audiovisual se presupuesta aparte y se confirma después de revisar el guion.
- **Reel**: cuota del plan de `normalQuotaPreview` (`PlanQuotaNote`). El techo estimado de la producción lo calcula y lo muestra el formulario del Reel (`useProductionCheck`) antes de crear la solicitud.
- No se muestra ninguna cifra inventada. Si falta el dato, se dice que aparecerá en el paso siguiente.

### Lo que NO se ofrece porque no existe

- **Logotipo sobre el video** y **colores de marca aplicados a la imagen**: ningún motor los soporta. El formulario de Publicidad los declara «No disponible todavía», sin campos falsos, y el resumen lo repite.
- **Anuncio horizontal de menos de 3 minutos**: el motor Long Form tiene un mínimo real de 3 minutos. Para anuncios cortos se usa el formato vertical.

## Podcast privado

- Podcast audiovisual y Audio Podcast **salen de la oferta pública**: ya no aparecen en la cabecera, en la fila de estudios ni en las tarjetas de clientes, administradores ni cuentas QA.
- El dueño los sigue viendo, marcados «Solo dueño». Para decidirlo se usa `isPlatformOwner` (`src/lib/commercial/owner.ts`), el gate de un único dueño que ya existía (`canPrepareAvatar`: `AVATAR_PREPARATION_OWNER_EMAIL` o `INTERNAL_PRODUCTION_OWNER_USER_ID`, con correo confirmado).
- **El código, las rutas, las APIs, los proyectos, el historial y la infraestructura se conservan íntegros.** No se borró ni se movió nada.
- **Ocultar no es seguridad.** Las páginas `/dashboard/podcast` y `/dashboard/audio-studio` y sus APIs mantienen hoy su gate anterior (`canAccessLongFormBeta` con el interruptor del estudio, y `canAccessAudioStudio`). El cierre en servidor queda para Codex (contrato C-3), porque esas APIs están en PR abiertos (#442) y además afectan a cuentas QA y arneses.

## Contrato de integración con Codex (`commercial-categories/v1`)

Fuente única: `src/lib/commercial/categories.ts` (puro, probado en `categories.test.ts`).

| Id | Contrato | Estado |
|---|---|---|
| C-1 | `CategoryId = youtube \| reels \| documental \| publicidad`; `EngineId = long_form \| reel`. Sin tercer motor. | Implementado |
| C-2 | Límites duplicados del servidor: Long Form tema 3–200 y 3–30 min (`actions.ts` de Codex); Reel tema ≤ 500 y duraciones `ALLOWED_DURATIONS`. **La prueba falla si Codex cambia esos límites**, para que se actualicen juntos. | Implementado y vigilado por test |
| C-3 | **Cierre en servidor de Podcast y Audio Podcast** para el dueño: en `/dashboard/podcast/**`, `/dashboard/audio-studio/**`, `/api/podcast/**` y `/api/audio-studio/**`, `isPlatformOwner(user)` debe sumarse a su gate actual (devolver 404/403). Antes hay que decidir el destino de las cuentas QA (`BETA_QA_USER_IDS`) y del arnés `podcast-e2e.cjs`, que usa al dueño fixture. | **Pendiente: Codex** |
| C-4 | Brief estructurado (opcional, v2): hoy la dirección viaja dentro de `topic`, visible y editable. Si Codex añade un campo `brief` (perfil, audiencia, tono…) a `enqueueScriptJob` y al Reel, `composeBrief` ya produce cada valor por separado en `summary`. | Propuesta |
| C-5 | Registrar la categoría de origen (`categoria`) en la solicitud para analítica. Hoy solo llega como parámetro de URL y no se guarda. | Propuesta: requiere migración, autorización de Hans |
| C-6 | Logotipo y colores de marca: almacenamiento (bucket existente), composición en Remotion y QA visual antes de ofrecerlos. | Pendiente: capacidad nueva |

**Archivos reservados que no se tocaron** (PR abiertos #435, #422, #421, #417, #414 de Codex y #442): `src/app/dashboard/long-form/new/actions.ts`, `src/app/dashboard/billing/page.tsx`, `vercel.json`, `src/lib/supply/**`, `src/lib/podcast/v3/**`, `src/app/api/podcast/**`, `scripts/supply/monitor.ts` y los demás de esos PR. Solo se **importan** `script-cost-config.ts` (#435) y `actions.ts`, y únicamente para leerlos.

**Archivo compartido**: `package.json` (#442, borrador de Grok) cambia en una sola línea: se añade `src/lib/commercial/categories.test.ts` a `test:unit`.

## Matriz de funcionalidades

| Funcionalidad | Estado | Evidencia |
|---|---|---|
| 4 categorías en portada y en `/dashboard/crear` | ✅ | E2E «4 categorías», capturas `*-portada`, `*-categorias` |
| Permisos: sin Long Form, YouTube y Documentales muestran «Disponible pronto», sin enlace; la URL directa da 404 | ✅ | E2E cliente |
| Formulario específico por categoría | ✅ | Capturas `duenio-*-{youtube,reels,documental,publicidad}` |
| Duración, idioma, voz y estilo | ✅ (la voz se elige en el paso del motor) | `categories.test.ts` |
| Resumen y brief exacto con contador | ✅ | E2E «brief contiene…» |
| Costo verificable | ✅ Long Form: techo del guion; Reel: cuota y techo en el paso siguiente | E2E «costo máximo del guion… 12 min» |
| Precarga del motor correcto | ✅ Reel y Long Form | E2E «Long Form precargado», «Reel precargado» |
| Validación accesible (role=alert, foco, nada navega) | ✅ | E2E «Publicidad vacía: 3 errores… con el foco» |
| Seguimiento y descarga | ✅ Sin cambios (historial y ResultView existentes) | — |
| Podcast y Audio Podcast privados en la interfaz | ✅ | E2E cliente y dueño, `categories.test.ts` |
| Podcast privado en servidor | ⏳ Codex (C-3) | — |
| Logotipo y colores de marca | ❌ No existe; se declara | E2E «capacidades pendientes» |
| Móvil, tableta y escritorio (320, 390, 768 y 1440) sin desborde | ✅ | E2E «sin desborde» × 4 viewports |
| Accesibilidad: axe WCAG 2.1 A/AA en los contenedores del rediseño | ✅ 0 violaciones (6 pantallas) | `evidencia/axe-*.json` |
| Teclado: radios nativos con flechas | ✅ | E2E «radios navegables con teclado» |
| Movimiento reducido (`motion-reduce`) en transiciones nuevas | ✅ | Código |
| Preparado para iOS/Android: mobile-first, objetivos táctiles ≥ 44 px y dock con zona segura existente; sin binarios ni infraestructura duplicada | ✅ | Capturas de teléfono |

## Pruebas ejecutadas (USD 0)

| Prueba | Resultado |
|---|---|
| `npm run test:unit` (incluye `categories.test.ts`, 15 casos) | **2951/2951** |
| `npm run test:podcast3` y `npm run test:saas` | Ver el cuerpo del PR |
| `npx tsc --noEmit` (después de `next typegen`) | Sin errores |
| `npx eslint` | Ver el cuerpo del PR |
| E2E `scripts/harness/e2e/commercial/commercial-e2e.cjs` contra el arnés local | **64/64**, `evidencia/e2e-results.json` |

**Los resultados E2E son fixtures locales, no producción**: PostgreSQL desechable, PostgREST, mocks y cuentas `pilot-owner@local.test` (dueño) e `intruso@local.test` (cliente sin Long Form). Ningún formulario de motor se envió: no se creó ninguna solicitud ni se llamó a ningún proveedor.

Para reproducirlo en el entorno de esta entrega hubo que adaptar el arnés: PostgreSQL 16 con `initdb`/`pg_ctl` ejecutados como usuario `postgres`, y Chromium preinstalado porque `remotion.media` está bloqueado por la red. Lo segundo solo afecta a la reproducción de MP4, que esta prueba no evalúa.

```sh
scripts/harness/e2e/infra/setup.sh && scripts/harness/e2e/infra/start.sh
npm install --prefix /tmp/axe axe-core@4.10.2
E2E_BASE=http://127.0.0.1:3100 E2E_OUT=/tmp/commercial-out AXE_DIR=/tmp/axe node scripts/harness/e2e/commercial/commercial-e2e.cjs
```

## Limitaciones verificadas

- La dirección creativa (perfil, audiencia, tono…) viaja como texto dentro del tema. Es real y visible, pero el modelo la interpreta y no es un parámetro estructurado (ver C-4). En Long Form ocupa parte del límite de 200 caracteres; el formulario lo cuenta y bloquea si se supera.
- Si el servidor del Reel rechaza la solicitud, su redirección de error existente (`/dashboard/new?error=`) no conserva la precarga de la categoría. Es comportamiento anterior y vive en `actions.ts` del Reel; no se cambió.
- El arnés `scripts/harness/e2e/simple-ux/home.cjs` comprueba la portada anterior (`crear-reel`, `crear-continuar`). Queda obsoleto para la portada nueva y debe retirarse o actualizarse. Se conserva `data-testid="crear-inicio"` para `audio-studio-e2e.cjs`.
- `CreateHome` y `simple-create/home.ts` se conservan (sus pruebas siguen pasando) aunque la portada ya no monte `CreateHome`, para poder volver atrás sin coste.
- CI remoto: ver el cuerpo del PR. No se activó ningún workflow nuevo.

## Restauración

Revertir el merge de esta rama. No hay migraciones, datos ni secretos que deshacer, y los archivos anteriores (`CreateHome`, rutas de Podcast) siguen en el árbol.
