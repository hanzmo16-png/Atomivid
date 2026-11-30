# Matriz de certificación comercial — Atomivid (29-nov-2026)

**Dictamen: NO-GO comercial.** Quedan controles críticos sin acreditar.

**Qué significa cada estado:**
- **PASS** a secas: observado en producción por el ciclo autenticado de solo lectura.
- **PASS (aislado):** el flujo tiene escrituras y nunca se ejecuta en producción. Se acredita solo para el SHA desplegado, contra servicios locales reales: GoTrue, PostgreSQL, PostgREST y Mailpit.
- **Excepción declarada:** Stripe se sustituye por **stripe-mock**, el simulador del contrato oficial. Ese control acredita la integración con el contrato, **no un cobro real ni el modo test de Stripe**.
- Ningún PASS se infiere solo de fixtures.

**Fuentes verificables:**
- Ciclo manual `manual-46308442081` sobre producción `e3c74e7`: 61 PASS / 15 BLOCKED / 4 FAIL / 12 SKIP. Está en `automation/quality-loop-state` (`state.json`).
- Auditoría pública de solo lectura a 390 y 1440 px, sin envíos de formularios.
- Aceptación aislada (`Grok isolated acceptance`).

## 1. Cuenta, acceso y navegación (390/412 y 1440 px)

| Control | Estado | Evidencia |
|---|---|---|
| Portada, login, registro, recuperar contraseña, nueva contraseña, términos, privacidad, acceso anticipado, aviso | PASS | Auditoría pública: HTTP 200, un `h1` por página, 0 px de desbordamiento horizontal, todos los campos con etiqueta. Sin errores de consola propios (solo Sentry y la baliza de marketing, bloqueados por la auditoría). |
| Rutas protegidas sin sesión → `/login` | PASS | `/dashboard`, `/dashboard/videos` y 7 checks `anonymous-*` del ciclo. |
| Página 404 en español | PASS | `/ruta-inexistente-qa` → 404, «No encontramos esa página». |
| Inicio de sesión QA | PASS | `qa-auth` |
| Biblioteca e historial (412 y 1440 px) | PASS | `route-library-*`, `layout-library-*` |
| Registro → correo → confirmación | PASS (aislado) | `registration-confirmation` |
| Cierre de sesión local | PASS (aislado + producción) | `logout-action` |
| Recuperación de trabajos interrumpidos | PASS (aislado) | `job-recovery` |
| **Recuperación de contraseña: recorrido de la app** (acciones `/forgot-password` y `/reset-password`, ruta `/auth/callback`, cookies, cooldown) | **PASS (aislado)** en `733a5c8` (`cron-2026-11-30T12:30`) | Controles `auth-recovery-app` y `auth-recovery-app-fallback` (#383 + #385; isolated run 46420157112). La app Next **real** se ejecuta en Chromium contra GoTrue, Mailpit y PostgreSQL locales. Cubre: formulario y Server Actions; cooldown sin segunda petición al proveedor; callback PKCE; cookie de prueba HMAC `httpOnly`/`Lax`; prueba manipulada rechazada en la página **y en la acción**; confirmación obligatoria; cookies borradas; cierre global; contraseña anterior rechazada; refresh del otro dispositivo rechazado; enlace reutilizado denegado; aviso veraz si falla el cierre global. **Límites:** usa el servidor de desarrollo de Next, no el build de producción; no acredita cookies `Secure` bajo HTTPS ni entrega a buzones externos. |
| Primitivos de recuperación (GoTrue + `src/lib/auth/recovery.ts` reales) | Pendiente de integración | Control aislado `auth-recovery-primitives` (#379): enlace `recovery` de un solo uso, replay del código rechazado por el servidor (404 `flow_state_not_found`), prueba HMAC atada a la sesión, otras sesiones revocadas (400 `refresh_token_not_found`) y sin enumeración. La re-revisión independiente sigue pendiente. **No sustituye** al recorrido de la app. |
| Tamaño de enlaces sueltos («¿Olvidaste tu contraseña?», «Regístrate», términos y privacidad) | Observación menor | Miden 16–20 px de alto, por debajo de los 24 px de WCAG 2.5.8. No bloquea. |
| Progreso de trabajos en curso | SKIP | `progress-*`: el ciclo no genera trabajos (USD 0), así que no hay progreso que observar. |

## 2. Productos (412 y 1440 px) — producción `35ec18f`

**Fuente:** ciclo manual `manual-46313594457`: 73 PASS / 0 FAIL / 7 BLOCKED / 12 SKIP. El SHA servido coincidió con el del ejecutor y se mantuvo estable durante el recorrido. Los 4 ciclos programados posteriores (`cron-…21:30` a `cron-…23:00`) dan 73 PASS / 0 FAIL / 4 BLOCKED / 12 SKIP.

| Producto | Ruta, diseño y configuración | Reproductor visible | Lectura completa / reproducción / integridad | Proveedores |
|---|---|---|---|---|
| YouTube (Long Form) | PASS | PASS | **PASS**: 53 994 214 B, SHA-256 `30da802a…38600` [^h], 180 s | **BLOCKED** |
| Reels | PASS | PASS | **PASS**: 11 932 588 B, SHA-256 `b558a867…3f994b`, 31,9 s | **BLOCKED** |
| Audio Podcast | PASS | PASS | **PASS**: 4 496 877 B, SHA-256 `bde3a69d…17d7c0e`, 187,3 s | **BLOCKED** |
| Podcast audiovisual | PASS | PASS | **PASS**: 4 749 264 B, SHA-256 `8e2499e6…f379c`, 57,8 s | **BLOCKED** |

[^h]: Hashes completos en el informe privado de Codex (`ATOMIVID-FINAL-MULTIMEDIA-35ec__codex__ENTREGADO.md`, carpeta Entregas) y en el detalle del ciclo.

**Qué cubren las pruebas multimedia:**
- Son **archivos existentes** de la cuenta QA, **no generaciones nuevas**. USD 0.
- Se leen todos los bytes, con admisión de transferencia previa, el SHA-256 de cada archivo, la estructura MP4 y la decodificación completa de audio y vídeo con FFmpeg.
- La reproducción se comprueba en Chrome: el reproductor **avanza**. No se afirma que reprodujera toda la duración.

**Qué no cubren:**
- No hay un hash atestado del render original, así que no se afirma equivalencia bit a bit con el productor.
- No se certifican la narrativa, la calidad editorial ni la sincronización labial.
- La creación de piezas nuevas desde la app no se probó en esta ronda.

**Historial conservado:** el ciclo `manual-46308442081` (`e3c74e7`) dio 4 FAIL falsos porque `ffprobe` no era ejecutable en el worker. Lo corrigió #378.

**Proveedores (Resource Sentinel), motivos tal como aparecen en el ciclo:**
- **Los 4 productos:** `ADMISSION_UNVERIFIED_OR_REFUSED`, `BALANCE_STALE`, `CROSS_PRODUCT_LEDGER_UNVERIFIED` y `FREE_CAPACITY_UNKNOWN`.
- **Todos salvo Podcast audiovisual:** `BALANCE_ESTIMATED`.
- **Todos salvo Audio Podcast:** `OBSERVATION_MISSING`.
- No se hizo ninguna llamada a proveedores. Responsable: Codex/Grok (#381). Los saldos estimados siguen etiquetados como estimados.

**Cola de defectos:** las 4 incidencias `full-file-integrity` del fallo histórico siguen en estado DETECTED. Las cerrará el administrador por el flujo existente, sin forzar estados.

## 3. Comercial

| Control | Estado | Evidencia |
|---|---|---|
| Página de planes (412 y 1440 px) | PASS | `route-commercial-*`, `layout-commercial-*` |
| Sesión de Checkout en modo prueba, sin cargo | PASS (aislado, contra stripe-mock; aceptar esta excepción es **decisión del propietario**) | `checkout-test`. Contrato de la API de Stripe, sin cobro. **No** acredita Stripe real en modo test. |
| Alta, cancelación, baja, réplica tardía y reemplazo de suscripción | PASS (aislado) | `subscription-mutation`: webhooks firmados contra PostgreSQL y RLS locales reales. |

## 4. Command Center (administración)

| Control | Estado | Evidencia |
|---|---|---|
| Lectura de Resource Sentinel | PASS | `sentinel-read` |
| API de administración y panel a 390 y 1440 px | **PASS** (`manual-46353255432`, `d3ad870`). Combina la denegación en producción con la acreditación aislada del mismo SHA. | En producción la cuenta QA recibe la denegación propia de la app (HTTP 403 `Access denied`); **ese 403 por sí solo no prueba el funcionamiento administrativo**. El camino de administrador se acredita **en aislamiento** para el SHA desplegado (run 46329643851): el gate real con sesiones GoTrue reales, el panel real renderizado en el cliente con su propio fetch, CSS y utilidades generadas, y un control negativo. La configuración de administradores de producción no es observable por QA. Los permisos de QA no cambiaron. |

## Estado final en producción `d3ad870` (30-nov-2026)

**Ventana manual única:** `manual-46353255432`, run 46353255432, lanzada por Codex tras coordinarla en #320. Ciclo autenticado; el SHA servido coincide con el del ejecutor (`d3ad870`). Resultado: **77 PASS / 0 FAIL / 4 BLOCKED / 12 SKIP**, sin gasto en proveedores.
- **PASS** por primera vez: los 3 controles de administración y `auth-recovery-primitives`.
- **Únicos BLOCKED:** los 4 `provider-readiness`.
- **Multimedia** (lectura completa, reproducción e integridad): PASS, pero **sin lectura nueva**. En este ciclo se transfirieron 0 bytes: los recibos se revalidaron con ETag fuerte y tamaño exacto, y los SHA-256 coinciden. Las lecturas completas se hicieron en `manual-46313594457` sobre `35ec18f`.
- La actualización posterior de Sentinel (run 46353460310) no se atribuye a este ciclo.

**Historial de ciclos** (se conserva):
- `manual-46308442081`: 4 FAIL falsos por `ffprobe`.
- `manual-46313594457` (`35ec18f`): 7 BLOCKED.
- `deployment-8153991335-d3ad870`: 16 BLOCKED, de ellos 12 multimedia porque no era franja de transferencia.

## Actualización `733a5c8` (30-nov-2026, #383 y #385)

- `cron-2026-11-30T12:30` (`733a5c8`): **76 PASS / 0 FAIL / 4 BLOCKED / 12 SKIP**. Los 4 BLOCKED son `provider-readiness`. Pasan además `auth-recovery-app` y `auth-recovery-app-fallback` (aislados, SHA desplegado).
- **Transitorio registrado.** `deployment-8165983120` (evento de despliegue de `c965f89`) dio 1 FAIL en `deployment-sha-match`: el sitio ya servía `733a5c8`, desplegado 25 s después. El control detectó correctamente la discrepancia. En el mismo ciclo, `sentinel-read` dio HTTP 403 durante el cambio. El ciclo de `733a5c8` y el cron siguiente están limpios.
- Los controles de administración solo se evalúan en un ciclo manual. Su último PASS es `manual-46353255432` sobre `d3ad870`. El código del gate no cambió desde entonces.

## Controles críticos que impiden el GO

1. Disponibilidad de proveedores de los 4 productos (Resource Sentinel, #381). Es el único control que sigue BLOCKED en `manual-46353255432`.
Límite residual, no bloqueante en esta matriz: la recuperación de contraseña se acredita en aislamiento con el servidor de desarrollo de Next. Faltan el build de producción, las cookies `Secure` y la entrega real del correo.

USD 0. Sin cambios en ledger, proveedores, secretos, Premium, datos de producción, permisos reales ni el corrector (HOLD).
