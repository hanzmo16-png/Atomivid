/**
 * Vigilante — eventos de RECORRIDO del cliente (incidente 2026-12-12). Una acción que la API rechaza ANTES de crear un
 * trabajo no deja ninguna fila «failed»: sin este registro el vigilante es ciego a lo que más le duele al cliente.
 * Solo metadatos (superficie, acción, estado HTTP, código); nunca contenido, mensajes ni datos del cliente.
 * Nunca rompe la respuesta: si no se puede registrar, se sigue (best effort con tope de tiempo).
 */
export type FailureEvent = { user_id: string; surface: string; action: string; http_status: number; code: string };

const SURFACE = /^[a-z0-9_-]{1,40}$/, ACTION = /^[a-z0-9_-]{1,32}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** Resultados esperados del negocio que NO son fallas: sesión vencida y presupuesto insuficiente elegido por la persona. */
export const NOT_A_FAILURE = new Set([401, 402]);

/** Código estable a partir de la respuesta: el `code` del cuerpo si es válido; si no, HTTP_<estado>. */
export function failureCode(status: number, body: unknown): string {
  const raw = (body as { code?: unknown } | null)?.code;
  const c = typeof raw === "string" ? raw.toUpperCase().replace(/[^A-Z0-9_]/g, "_").slice(0, 40) : "";
  return /^[A-Z0-9_]{1,40}$/.test(c) ? c : `HTTP_${status}`;
}

/** El evento a registrar para esta respuesta, o null si no corresponde (éxito, no-falla, datos inválidos). */
export function failureEventFor(i: { userId: string | null | undefined; surface: string; action: unknown; status: number; body: unknown }): FailureEvent | null {
  if (!i.userId || !UUID.test(i.userId)) return null;
  if (!Number.isInteger(i.status) || i.status < 400 || i.status > 599 || NOT_A_FAILURE.has(i.status)) return null;
  if (!SURFACE.test(i.surface)) return null;
  const action = typeof i.action === "string" && ACTION.test(i.action) ? i.action : "desconocida";
  return { user_id: i.userId.toLowerCase(), surface: i.surface, action, http_status: i.status, code: failureCode(i.status, i.body) };
}

export type EventInsert = (row: FailureEvent) => PromiseLike<{ error: unknown } | null | undefined>;
/** Inserta el evento sin bloquear ni romper la respuesta (máximo `timeoutMs`). Devuelve si quedó registrado. */
export async function recordCustomerFailure(insert: EventInsert, ev: FailureEvent | null, timeoutMs = 1500): Promise<boolean> {
  if (!ev) return false;
  try {
    const r = await Promise.race([Promise.resolve(insert(ev)), new Promise<"timeout">((res) => setTimeout(() => res("timeout"), timeoutMs))]);
    return r !== "timeout" && !(r && (r as { error?: unknown }).error);
  } catch { return false; }
}
