# ULTRA QUALITY RELEASE — contrato de integración, 16-dic-2026

Base de trabajo `a1c928915416a77180855d7692a90fef8a1f55eb`; rama `codex/ultra-quality-release`. Coordinación existente: issue #320, comentarios 7774687618 y 7775230624. **ACK de Claude pendiente: este documento no acredita trabajo ni revisión independiente.**

Codex reserva contratos, autorización y motores; Claude conserva formularios, navegación y marca. Se requiere rama/SHA y reserva real antes de integrar UI. No modificar PR442, WhatsApp ni corrector HOLD.

- Formularios existentes: campo opcional `production_profile` (JSON); preflight existente `/api/production-check`: `productionProfile` (objeto).
- Categorías: `youtube` (long_form), `shorts` (short), `documentary_education` (cualquiera; focus documental `documentary` o didáctico `education`), `advertising` (cualquiera). `audience` y `level` opcionales. Contrato exacto: `src/lib/video/brand.ts`.
- Publicidad requiere `brand`: name, description, facts[{claim,evidence}], callToAction; slogan y colors opcionales. La evidencia aportada se atribuye al cliente y no se presenta como verificación independiente.
- Logo opcional: {path:`<ownerUUID>/brand/<archivo>`,sha256,mime}. Solo PNG/JPEG/WebP, hasta 2MiB y 4096px por lado. Los motores componen los bytes originales verificados; no se envían rutas/hash a la IA. La carga de marca y sus controles visuales **no están acreditados sin integración de interfaz y activos reales**.
- Persistencia: JSON existente `audiovisual_direction.productionProfile` para corto; `documentary_script_jobs.input.fields.productionProfile` y script terminado para largo. No requiere nueva tabla, cola ni ledger. Cambiar perfil cambia la identidad; ausencia conserva huellas previas.
- Podcasts: propietario canónico con correo confirmado; pertenencia QA/admin y habilitación global no conceden acceso. APIs, páginas, editor y workers tienen guardas. No cambiar roles ni crear usuarios QA.

**Liberación BLOCKED:** SELECT directo de las tablas podcast conserva RLS `user_id = auth.uid()` en producción; la exclusividad total del historial requiere autorización específica sobre políticas, prohibida en esta misión. Storage videos/podcast-editor es privado; no se atribuye acceso público a esos buckets. URLs firmadas previamente emitidas mantienen su vigencia hasta caducar. Ninguna política ni dato productivo se ha cambiado.

Las verificaciones de navegador/render con fixtures son aisladas y no certifican calidad de producciones nuevas ni acceso autenticado productivo. No usar presupuestos previos. No fusionar sin revisión independiente, CI exacta, Vercel verde, respaldo restaurado y cierre de los impedimentos críticos.

---

