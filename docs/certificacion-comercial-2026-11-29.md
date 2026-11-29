# Matriz de certificación comercial — Atomivid (29-nov-2026)

**Dictamen: NO-GO comercial.** Quedan controles críticos sin acreditar. Ningún PASS de esta matriz se infiere de mocks, fixtures o simulaciones. Las pruebas aisladas solo acreditan flujos con escritura que nunca se ejecutan en producción, y únicamente para el SHA desplegado.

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
| **Recuperación de contraseña** (correo → enlace → cambio → revocar otras sesiones) | **PENDIENTE de integración** | Prueba aislada nueva `password-recovery`, en la rama `claude/aql-password-recovery`: 1/1 en local y acreditación PASS con evidencia real. Falta integrarla y desplegarla. |
| Tamaño de enlaces sueltos («¿Olvidaste tu contraseña?», «Regístrate», términos y privacidad) | Observación menor | Miden 16–20 px de alto, por debajo de los 24 px de WCAG 2.5.8. No bloquea. |
| Progreso de trabajos en curso | SKIP | `progress-*`: el ciclo no genera trabajos (USD 0), así que no hay progreso que observar. |

## 2. Productos (412 y 1440 px)

| Producto | Ruta, diseño y configuración | Reproductor visible | Descarga / reproducción / integridad completa | Proveedores |
|---|---|---|---|---|
| YouTube (Long Form) | PASS | PASS | **FAIL** (falso: ffprobe no ejecutable en el worker) | **BLOCKED** |
| Reels | PASS | PASS | **FAIL** (ídem) | **BLOCKED** |
| Audio Podcast | PASS | PASS | **FAIL** (ídem) | **BLOCKED** |
| Podcast audiovisual | PASS | PASS | **FAIL** (ídem) | **BLOCKED** |

- **Integridad completa:** el código es `MEDIA_COMPLETE_DECODE_OR_PRODUCT_FAILED`. Codex lo diagnosticó como un fallo de la herramienta, no del archivo: `@ffprobe-installer` instalado con `--ignore-scripts` queda con modo 0644. Codex tiene la corrección reservada.
- **Proveedores (Resource Sentinel, Grok):** `ADMISSION_UNVERIFIED_OR_REFUSED`, `BALANCE_ESTIMATED`, `BALANCE_STALE` y `CROSS_PRODUCT`.

## 3. Comercial

| Control | Estado | Evidencia |
|---|---|---|
| Página de planes (412 y 1440 px) | PASS | `route-commercial-*`, `layout-commercial-*` |
| Sesión de Checkout en modo prueba, sin cargo | PASS (aislado) | `checkout-test` (stripe-mock) |
| Alta, cancelación, baja, réplica tardía y reemplazo de suscripción | PASS (aislado) | `subscription-mutation` |

## 4. Command Center (administración)

| Control | Estado | Evidencia |
|---|---|---|
| Lectura de Resource Sentinel | PASS | `sentinel-read` |
| API de administración y panel a 390 y 1440 px | **BLOCKED → resuelto en #376** (pendiente de integración) | En producción la cuenta QA recibe HTTP 403. El camino de administrador se acredita en aislamiento para el SHA desplegado: gate real, GoTrue y panel real en Chromium. Los permisos de QA no cambian. |

## Controles críticos que impiden el GO

1. Integridad y reproducción completas de los 4 productos (Codex: ffprobe ejecutable y revalidación real).
2. Disponibilidad de proveedores de los 4 productos (Grok: Resource Sentinel).
3. Administración: integrar #376 y revalidar en un ciclo manual.
4. Recuperación de contraseña: integrar `password-recovery` y revalidar.

USD 0. Sin cambios en ledger, proveedores, secretos, Premium, datos de producción, permisos reales ni el corrector (HOLD).
