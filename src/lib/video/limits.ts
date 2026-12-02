/**
 * Límites del render en segundo plano, compartidos entre la ruta API que
 * dispara el worker y la UI que decide cuándo ofrecer un reintento.
 */

/** Reintentos máximos por solicitud antes de pedir crear una nueva. */
export const MAX_RENDER_ATTEMPTS = 3;

/**
 * Si una solicitud lleva más de esto en "processing" sin actualizarse, se
 * trata como colgada (el worker probablemente murió sin poder reportar el
 * error) y se permite reintentar en vez de bloquear para siempre.
 */
export const RENDER_TIMEOUT_MS = 15 * 60 * 1000;

/**
 * Long Form: sin latido del worker (actualización de long_form_progress)
 * durante este tiempo, la producción se considera colgada. Cubre de sobra
 * la espera más larga sin latidos del pipeline (sondeo de un clip de video
 * IA, con reanudaciones acotadas, y el bundle de Remotion) — el render en
 * sí late con cada tramo de fotogramas.
 */
export const LONG_FORM_HEARTBEAT_STALE_MS = 25 * 60 * 1000;

/**
 * Espera máxima por capacidad de proveedores (progress_stage «queued» con supply_wait_started_at). Sin cron de
 * reanudación, una solicitud aparcada no tenía salida salvo «Reanudar» del dueño; pasado este plazo se cierra como
 * fallo recuperable y libera la parte no usada de su reserva (exhausted-attempt.ts).
 */
export const SUPPLY_WAIT_MAX_MS = 24 * 60 * 60 * 1000;
