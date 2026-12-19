# ULTRA QUALITY RELEASE — contrato de integración, 16-dic-2026

Base de trabajo `a1c928915416a77180855d7692a90fef8a1f55eb`; rama `codex/ultra-quality-release`. Coordinación existente: issue #320, comentarios 7774687618 y 7775230624. **Entrega real de Claude recibida: PR #445, head `6bb99f1e17a86deec8355662f9cc4feb95f6e3f0`. Se integra su snapshot sin escribir en su rama. La revisión independiente del backend de Codex continúa pendiente; recibir código no equivale a aprobarlo.**

Codex reserva contratos, autorización y motores; Claude conserva formularios, navegación y marca. Reserva y recepción documentadas en PR445, comentario 7776408316. No modificar PR442, WhatsApp ni corrector HOLD.

- Formularios existentes: campo opcional `production_profile` (JSON); preflight existente `/api/production-check`: `productionProfile` (objeto).
- Categorías: `youtube` (long_form), `shorts` (short), `documentary_education` (cualquiera; focus documental `documentary` o didáctico `education`), `advertising` (cualquiera). `audience` y `level` opcionales. Contrato exacto: `src/lib/video/brand.ts`.
- Publicidad requiere `brand`: name, description, facts[{claim,evidence}], callToAction; slogan y colors opcionales. La evidencia aportada se atribuye al cliente y no se presenta como verificación independiente.
- Logo opcional: {path:`<ownerUUID>/brand/<archivo>`,sha256,mime}. Solo PNG/JPEG/WebP, hasta 2MiB y 4096px por lado. Los motores componen los bytes originales verificados; no se envían rutas/hash a la IA. La interfaz integra carga autenticada de originales, dirección, colores y respaldo de afirmaciones. Carga con nombre por contenido, sin upsert; ante resultado incierto se concilia leyendo tamaño/bytes/hash. Se valida decodificación completa antes de guardar y antes de pagar. Pruebas locales con imágenes sintéticas no certifican una producción real del cliente.
- Persistencia: JSON existente `audiovisual_direction.productionProfile` para corto; `documentary_script_jobs.input.fields.productionProfile` y script terminado para largo. No requiere nueva tabla, cola ni ledger. Cambiar perfil cambia la identidad; ausencia conserva huellas previas.
- Podcasts: propietario canónico con correo confirmado; pertenencia QA/admin y habilitación global no conceden acceso. APIs, páginas, editor y workers tienen guardas. No cambiar roles ni crear usuarios QA.

**Liberación BLOCKED:** SELECT directo de las tablas podcast conserva RLS `user_id = auth.uid()` en producción; la exclusividad total del historial requiere autorización específica sobre políticas, prohibida en esta misión. Storage videos/podcast-editor es privado; no se atribuye acceso público a esos buckets. URLs firmadas previamente emitidas mantienen su vigencia hasta caducar. Ninguna política ni dato productivo se ha cambiado.

Las verificaciones de navegador/render con fixtures son aisladas y no certifican calidad de producciones nuevas ni acceso autenticado productivo. No usar presupuestos previos. No fusionar sin revisión independiente, CI exacta, Vercel verde, respaldo restaurado y cierre de los impedimentos críticos.

---


## Transporte privado de borradores integrado

La interfaz de Claude conserva diseño y navegación; adapta `composeBrief(input,true)` a perfiles estructurados. El tema dispone de sus 200 caracteres completos en Long Form. Dirección y datos de marca viajan en cuerpo POST, no en querystring. `sessionStorage` conserva un borrador separado por cuenta y UUID; la URL contiene únicamente referencia opaca. Si se pierde el borrador, el formulario bloquea el envío y ofrece volver a categorías, sin degradar silenciosamente a otra producción. Tras crear, el contrato ya persiste en los JSON existentes del trabajo. No se crea infraestructura ni tabla.

Se conserva el gate beta existente: usuarios no habilitados ven YouTube y Documentales como «Disponible pronto»; no se amplían permisos para anunciar acceso comercial general.

## Gates de liberación aún pendientes

El guard vigente «Podcast Studio Premium intacto» rechaza cualquier cambio bajo las rutas de podcast, incluidos estos guardas de propietario. No se desactiva ni se amplía para obtener verde. Se requiere revisión formal del alcance junto con el backend antes de integrar. La restricción total del historial directo sigue bloqueada por las políticas de producción, que esta misión prohíbe modificar. CI de un commit previo no acredita el candidato integrado. No hay nueva generación pagada ni certificación cinematográfica real en esta misión.

## Zero Waste — candidato estrictamente local

Continuidad desde b941593e. No push, CI remota ni despliegues autorizados en esta misión. La propuesta existente421 se incorpora localmente conservando todas las exclusiones: **false + única rama principal true; el ignored build compara con VERCEL_GIT_PREVIOUS_SHA y construye ante historial faltante. No se cambia el cron.

La compilación objetivo Vercel resuelve el inline ya prohibido a una frontera que falla cerrada; el worker real y las dos implementaciones audiovisuales no cambian. Se excluyen del trazado únicamente tests y capturas QA comerciales. No excluir indiscriminadamente docs/content ni FFmpeg: algunas rutas sí los requieren.

Los errores de Reel conservan referencia opaca de recuperación por cuenta y pestaña. Se restaura tema, estilo, duración, idioma, guion propio, aceptación de adaptación y token de repetición; perfil de marca/logotipo se recupera por su referencia privada original. Archivos de referencia locales deben reseleccionarse: no se sustituyen ni se reconstruyen. Si storage no permite guardar o el borrador pertenece a otra cuenta, se bloquea el envío. La recuperación no participa en el fingerprint financiero ni rota la llave existente.

Guard Audio y políticas RLS intactos; revisión formal y exclusividad total del historial siguen pendientes. No usar resultados locales como aprobación de CI del head remoto. No actuar en el corrector/WhatsApp/Premium ni usar presupuestos anteriores.
