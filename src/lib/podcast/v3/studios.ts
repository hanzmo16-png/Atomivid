/**
 * Podcast — estudios compartidos (Moderno, Cálido, Minimalista). Los dos participantes se SIENTAN en el mismo estudio,
 * uno a cada lado de la mesa: se recorta a cada persona de su fondo original (matte.py) y se coloca por su CARA en su
 * asiento, con la mesa y los micrófonos delante (capa de primer término). Un único espacio virtual de 1920×1080 por
 * estudio y una «cámara» que lo encuadra:
 *  - plano general: plano de conjunto de los dos en sus asientos, con la mesa y un micrófono por asiento;
 *  - primer plano (plano medio): acercamiento al asiento de quien habla (misma posición: A a la izquierda, B a la derecha), con el
 *    fondo desenfocado como una cámara real y la persona a su resolución propia (no se amplía el plano general).
 * Recursos fijos (sin coste por episodio): public/podcast/estudios/<id>.jpg (fondo con el cuadro de neón ATOMICVID) y
 * <id>-frente.png (primer término con alfa), construidos con scripts/podcast-3-0/build-studios.py desde studios.json.
 */
import data from "./studios.json";

export const STUDIO_IDS = ["moderno", "calido", "minimalista"] as const;
export type StudioId = (typeof STUDIO_IDS)[number];
export type Seat = { x: number; face: number; faceH: number };
/** deskTop: y (espacio 1920x1080 del estudio) donde empieza la mesa de primer término (-frente.png) a la altura de los asientos. */
export type StudioDef = { id: StudioId; label: string; description: string; deskTop: number; seats: { A: Seat; B: Seat }; grade: { warm: number; brightness: number; saturation: number } };
/** Espacio virtual de cada estudio (el fondo y el primer término tienen exactamente este tamaño). */
export const STUDIO_W = 1920, STUDIO_H = 1080;

export const STUDIOS: StudioDef[] = (data.studios as unknown as StudioDef[]).filter((s) => (STUDIO_IDS as readonly string[]).includes(s.id));
export function studioDef(id: string): StudioDef {
  const s = STUDIOS.find((x) => x.id === legacyStudio(id));
  if (!s) throw new Error(`Estudio desconocido: ${id}`);
  return s;
}
/** Escenarios anteriores (degradados de color) → estudio compartido equivalente: los episodios guardados siguen siendo válidos. */
export function legacyStudio(id: string): StudioId {
  if ((STUDIO_IDS as readonly string[]).includes(id)) return id as StudioId;
  return id === "estudio_calido" || id === "biblioteca" ? "calido" : id === "minimalista" ? "minimalista" : "moderno";
}
export const studioPlatePath = (id: StudioId) => `public/podcast/estudios/${id}.jpg`;
export const studioFrontPath = (id: StudioId) => `public/podcast/estudios/${id}-frente.png`;
export const studioThumbUrl = (id: StudioId) => `/podcast/estudios/${id}-mini.jpg`;

/** Cara detectada en un recorte: [x, y, ancho, alto] en píxeles del recorte. */
export type Face = [number, number, number, number];
export type Matte = { fg: string; alpha: string | null; w: number; h: number; face: Face | null; still: boolean };
export type Camera = { zoom: number; ox: number; oy: number; blur: number; frontBlur: number };
export type Layer = { x: number; y: number; w: number; h: number };
export type Frame = { w: number; h: number };

/** Cara de respaldo si el detector no encuentra ninguna: tercio superior centrado de un retrato. */
export function faceOf(m: Pick<Matte, "w" | "h" | "face">): Face {
  if (m.face && m.face[2] > 8) return m.face;
  const s = Math.round(Math.min(m.w, m.h) * 0.36);
  return [Math.round((m.w - s) / 2), Math.round(m.h * 0.16), s, s];
}

/** Asiento de cada participante (con «invertir posiciones», A pasa a la derecha). */
export function seatOf(st: StudioDef, who: "A" | "B", swap: boolean): Seat {
  return st.seats[(who === "A") !== swap ? "A" : "B"];
}

/**
 * Cámara del plano: zoom y desplazamiento del espacio virtual al cuadro de salida.
 *  - general 16:9: el estudio entero; 9:16: una franja centrada que abarca los dos asientos — el relleno lo pone la
 *    composición;
 *  - primer plano: la cara del asiento queda en (0,40·w | 0,60·w, 0,38·h) con la altura de cara pedida; el fondo se
 *    desenfoca en proporción al acercamiento (profundidad de campo) y el primer término todavía más (está más cerca).
 */
export function cameraFor(kind: "general" | "primer", seat: Seat, side: "izquierda" | "derecha", fr: Frame, span?: [number, number]): Camera {
  if (kind === "general") {
    // Plano general = plano de conjunto de los dos a la mesa (span): abarca solo los dos asientos con margen de hombros.
    // 9:16: una franja sobre el estudio desenfocado; las personas salen ~1,4× más grandes que con el estudio entero (prueba
    // real 2026-10-28: se veían diminutas). 16:9: el estudio entero dejaba a cada persona en ~1/10 del alto con media
    // pantalla de mesa (prueba real 51883d1c); ahora un plano de conjunto con las caras en el 40 % del alto y el fondo
    // apenas desenfocado (profundidad de campo de una cámara real).
    const vertical = fr.h > fr.w;
    const fit = span ? fr.w / Math.min(STUDIO_W, span[1] - span[0] + 2 * (vertical ? 2.4 : 2.6) * seat.faceH) : fr.w / STUDIO_W;
    const zoom = Math.max(fr.w / STUDIO_W, fit);
    const ox = span ? Math.round(Math.min(Math.max(((span[0] + span[1]) / 2) * zoom - fr.w / 2, 0), STUDIO_W * zoom - fr.w)) : 0;
    if (vertical || STUDIO_H * zoom <= fr.h) return { zoom, ox, oy: -Math.round((fr.h - STUDIO_H * zoom) / 2), blur: 0, frontBlur: 0 };
    const oy = Math.round(Math.min(Math.max(seat.face * zoom - fr.h * 0.4, 0), STUDIO_H * zoom - fr.h));
    const rel = zoom / (fr.w / STUDIO_W), px = Math.min(fr.w, fr.h) / STUDIO_H;
    return { zoom, ox, oy, blur: Math.min(3, (rel - 1) * 2) * px, frontBlur: 0 };
  }
  const vertical = fr.h > fr.w;
  // 9:16: cara algo mayor para que los hombros de un retrato cerrado salgan por los bordes (no se ve dónde termina).
  // 16:9: plano medio (cara ~1/5 del alto, pecho, mesa y micrófono en cuadro), no un primerísimo plano: con la cara en
  // 1/4 del alto el micrófono de la mesa salía enorme y desenfocado (prueba real 51883d1c).
  const faceH = fr.h * (vertical ? 0.18 : 0.2);
  const zoom = faceH / seat.faceH;
  const cx = fr.w * (vertical ? 0.5 : side === "izquierda" ? 0.4 : 0.6), cy = fr.h * (vertical ? 0.34 : 0.36);
  // Sin salirse del fondo: el desplazamiento se limita al estudio ampliado (la persona se coloca con la MISMA cámara).
  const ox = Math.round(Math.min(Math.max(seat.x * zoom - cx, 0), STUDIO_W * zoom - fr.w));
  const oy = Math.round(Math.min(Math.max(seat.face * zoom - cy, 0), STUDIO_H * zoom - fr.h));
  // Desenfoque relativo al plano general del MISMO cuadro (en cuadros pequeños de prueba el zoom puede ser < 1).
  // El radio se escala con el tamaño del cuadro para que el desenfoque se vea igual en cualquier resolución.
  const rel = zoom / (fr.w / STUDIO_W), px = Math.min(fr.w, fr.h) / STUDIO_H;
  // La mesa y el micrófono están a la misma distancia que quien habla (en foco, casi nítidos); el fondo sí se desenfoca.
  return { zoom, ox, oy, blur: Math.max(0, Math.min(14, (rel - 1) * 3.2)) * px, frontBlur: Math.max(0, Math.min(2, (rel - 1) * 0.6)) * px };
}

const even = (n: number) => Math.max(2, Math.round(n / 2) * 2);
/**
 * Extensión inferior de matte.py (--extend 0.3): bajo la imagen original se añade 0,3·h de cuerpo cuyo alfa cae de 1 a 0
 * (smootherstep), así que a 0,15·h ya está al 50 %: ese es el «fondo sólido» de una persona recortada.
 */
export const MATTE_EXTEND = 0.3;
/** Altura sólida (px del recorte) de una persona recortada con la extensión inferior de producción. */
export const solidHeight = (m: Pick<Matte, "h">) => (m.h * (1 + MATTE_EXTEND / 2)) / (1 + MATTE_EXTEND);
/** Alturas de cara que hay del centro de la cara al fondo sólido del recorte. */
export const belowFaceRatio = (m: Pick<Matte, "w" | "h" | "face">, solid?: number) => {
  const [, fy, , fh] = faceOf(m);
  return ((solid ?? solidHeight(m)) - (fy + fh / 2)) / fh;
};
/** Alturas de cara que hay del centro de la cara del asiento al borde de la mesa de primer término (2,30 en los tres estudios). */
export const deskReachRatio = (st: Pick<StudioDef, "deskTop">, seat: Seat) => (st.deskTop - seat.face) / seat.faceH;
/** Mínimo de «cuerpo bajo la cara» (en alturas de cara) para que el busto llegue a la mesa; lo exigen el catálogo y su prueba. */
export const MIN_BELOW_FACE_RATIO = 2.3;
/** Margen extra (alturas de cara) por debajo del borde de la mesa y ajustes máximos de la corrección. */
export const DESK_MARGIN = 0.15, DESK_MAX_SCALE = 1.12, DESK_MAX_DROP = 0.5;
export type DeskGuard = { top: number; /** altura sólida del recorte (px); por defecto, la de producción (solidHeight). */ solid?: number };

/**
 * Posición y tamaño del recorte de un participante en el cuadro: su cara mide seat.faceH (× zoom) y queda en el asiento.
 * Con guard (borde de la mesa), si el cuerpo sólido terminaría POR ENCIMA de la mesa (busto «flotando», episodio 5b616e40:
 * retrato cerrado de Víctor) se corrige: primero se agranda hasta ×1,12 y luego se baja hasta 0,5 alturas de cara, para
 * que el cuerpo llegue detrás de la mesa. Un recorte que ya llega no se toca (misma posición que antes).
 */
export function placeInSeat(m: Pick<Matte, "w" | "h" | "face">, seat: Seat, cam: Camera, guard?: DeskGuard): Layer {
  const [fx, fy, fw, fh] = faceOf(m);
  let k = 1, drop = 0;
  if (guard) {
    const below = ((guard.solid ?? solidHeight(m)) - (fy + fh / 2)) * (seat.faceH / fh);
    const need = guard.top + DESK_MARGIN * seat.faceH - seat.face;
    if (below > 0 && below < need) {
      k = Math.min(DESK_MAX_SCALE, need / below);
      drop = Math.min(Math.max(0, need - below * k), DESK_MAX_DROP * seat.faceH);
    }
  }
  const s = ((seat.faceH * k) / fh) * cam.zoom;
  const w = even(m.w * s), h = even(m.h * s);
  const x = Math.round(seat.x * cam.zoom - cam.ox - (fx + fw / 2) * s);
  const y = Math.round((seat.face + drop) * cam.zoom - cam.oy - (fy + fh / 2) * s);
  return { x, y, w, h };
}

/** Corrección de color por estudio (ffmpeg): integra a las personas en la luz del estudio. */
export function gradeFilter(st: StudioDef): string {
  const g = st.grade, w = g.warm.toFixed(3);
  return `colorbalance=rm=${w}:bm=-${w}:rh=${(g.warm / 2).toFixed(3)}:bh=-${(g.warm / 2).toFixed(3)},eq=brightness=${g.brightness.toFixed(3)}:saturation=${g.saturation.toFixed(3)}`;
}
