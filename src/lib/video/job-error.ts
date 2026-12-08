import { decodeStoredFailure, type FailureAction } from "./failure-action";
import { EXHAUSTED_ATTEMPT_CLOSED, STALE_ATTEMPT_CLOSED, STALE_LONG_FORM_ATTEMPT_CLOSED, SUPPLY_WAIT_EXPIRED } from "./start-outcome";

/** Final customer text the server itself stores when it closes an attempt (start-outcome.ts): shown as is. */
const SERVER_AUTHORED = new Set([EXHAUSTED_ATTEMPT_CLOSED, STALE_ATTEMPT_CLOSED, STALE_LONG_FORM_ATTEMPT_CLOSED, SUPPLY_WAIT_EXPIRED]);

/** Provider details stay in the owner's private request, never rendered as raw HTML/text. */
export function renderFailureMessage(detail: string): string {
  return describeStoredFailure(detail).message;
}

/**
 * Customer text plus the typed action for a stored failure. The action comes from the server's tag; legacy
 * raw provider text (no tag, no diagnostic code) is classified here by its raw cause, as before.
 */
export function describeStoredFailure(stored: string): { message: string; action: FailureAction } {
  const decoded = decodeStoredFailure(stored);
  const message = classifyStoredText(decoded.message);
  if (decoded.action) return { message, action: decoded.action };
  return { message, action: message === ACCESS_REVIEW_MESSAGE ? "support" : "retry" };
}

const ACCESS_REVIEW_MESSAGE =
  "Un servicio de generación necesita revisión de acceso. Tu solicitud sigue guardada. Contacta al soporte; repetir ahora no resolverá el problema.";

function classifyStoredText(detail: string): string {
  // Blocker real de QA (2026-09-25): esta función se aplica sin
  // distinción a error_message venga de donde venga, pero solo el fallo
  // crudo que persiste el worker de render (run-job.ts, texto directo de
  // ElevenLabs/Pexels/etc., sin clasificar) necesita esta reclasificación
  // por patrones. Los mensajes de classifyScriptError/classifyRenderError
  // ya son finales y seguros por construcción — llevan su propio código
  // de diagnóstico "(Código: XXXXXXXX)" (generateDiagnosticId, 8 hex) al
  // final — y reclasificarlos aquí de nuevo solo podía perder la
  // especificidad que ya tenían, cayendo en el genérico de abajo (lo que
  // le pasó a un usuario real: vio "No se pudo completar este intento..."
  // en vez del mensaje específico que el servidor ya había producido).
  if (/\(Código: [0-9a-f]{8}\)$/.test(detail)) return detail;
  if (SERVER_AUTHORED.has(detail)) return detail;

  if (/timeout|timed? out|no terminó a tiempo|tiempo de espera/i.test(detail)) {
    return "El video no terminó dentro del tiempo disponible. Tu solicitud y guion siguen guardados. Revisa el estado antes de iniciar otro intento.";
  }
  if (/429|rate.?limit|too many requests/i.test(detail)) {
    return "El servicio está atendiendo demasiadas solicitudes. Tu guion sigue guardado; espera unos minutos antes de volver a intentarlo.";
  }
  if (/401|403|credential|api.?key|permis|not.configured/i.test(detail)) {
    return ACCESS_REVIEW_MESSAGE;
  }
  if (/duraci[oó]n|duration|integridad|integrity/i.test(detail)) {
    return "La validación del contenido no pasó. Revisa la duración y los archivos antes de otro intento.";
  }
  return "No se pudo completar este intento. Tu solicitud sigue guardada. Revisa su estado y contacta al soporte si el problema continúa.";
}

/**
 * Simple UX: en el historial el código de diagnóstico no va pegado al mensaje («… (Código: 0a1b2c3d)»); se separa para
 * mostrarlo aparte como referencia para soporte. El texto y el código no cambian, solo dónde se muestran.
 */
export function splitSupportCode(message: string): { text: string; code: string | null } {
  const m = /\s*\(Código: ([0-9a-f]{8})\)$/.exec(message);
  return m ? { text: message.slice(0, m.index), code: m[1] } : { text: message, code: null };
}
