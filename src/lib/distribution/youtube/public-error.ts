import { OAuthConfigError } from "./oauth";

/**
 * Texto de error que puede ver el cliente. Los OAuthConfigError son mensajes propios y sin secretos
 * (variable que falta, permiso no concedido, estado caducado). Cualquier otro error (por ejemplo el texto
 * crudo de Supabase/PostgREST, con nombres de tablas y restricciones) se registra en el servidor y se
 * sustituye por un texto fijo.
 */
export function publicOAuthError(e: unknown, fallback: string): string {
  if (e instanceof OAuthConfigError) return e.message;
  console.error("[youtube-oauth] unexpected error", e instanceof Error ? e.message : String(e));
  return fallback;
}
