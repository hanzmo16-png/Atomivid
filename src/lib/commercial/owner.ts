/**
 * Dueño de la plataforma (Hans): el mismo gate de un solo dueño que ya usa la app (AVATAR_PREPARATION_OWNER_EMAIL o
 * INTERNAL_PRODUCTION_OWNER_USER_ID, con correo confirmado). Sin listas adicionales: ni administradores del Command
 * Center ni cuentas QA.
 *
 * Uso: decide qué ve la interfaz (Podcast audiovisual y Audio Podcast dejan la oferta pública). NO sustituye la
 * restricción en servidor de esas rutas y APIs, que es parte del contrato con Codex (docs/commercial-redesign).
 */
import { canPrepareAvatar } from "@/lib/video/avatar/private-access";

export type OwnerUser = { id?: string; email?: string; email_confirmed_at?: string } | null;

export function isPlatformOwner(user: OwnerUser, env: Record<string, string | undefined> = process.env): boolean {
  return canPrepareAvatar(user, env.AVATAR_PREPARATION_OWNER_EMAIL, env);
}
