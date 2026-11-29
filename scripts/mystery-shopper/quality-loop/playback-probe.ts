/**
 * Navegador del inspector y sonda de reproducción (orden t988u, punto A).
 *
 * El Chromium que instala Playwright es una compilación abierta SIN códecs propietarios
 * (H.264/AAC): `canPlayType('video/mp4; codecs="avc1…"')` devuelve "" y un MP4 válido da
 * MEDIA_ERR_SRC_NOT_SUPPORTED. Por eso `playback-sample` nunca pasó en YouTube, Reels ni
 * Podcast audiovisual (MP4) y sí en Audio (MP3). Google Chrome estable (preinstalado en los
 * runners ubuntu-24.04) sí decodifica H.264/AAC.
 */
import { existsSync } from "node:fs";

export const GOOGLE_CHROME_STABLE = "/usr/bin/google-chrome";

/** MS_CHROME explícito > Google Chrome estable si existe > (sin códecs) Chromium de Playwright. */
export function resolveInspectorBrowser(env: Record<string, string | undefined>, exists: (p: string) => boolean = existsSync): string | undefined {
  if (env.MS_CHROME) return env.MS_CHROME;
  return exists(GOOGLE_CHROME_STABLE) ? GOOGLE_CHROME_STABLE : undefined;
}

export interface PlaybackResult { canPlay: string; played: boolean; error: number | null; currentTime: number }

/**
 * Se ejecuta en la página: decodifica bytes locales (ya leídos y acotados), sin red.
 * Se exporta como TEXTO: el transpilador de pruebas inyecta helpers (__name) que no existen en la página.
 */
export const PLAYBACK_PROBE_SOURCE = `async ({ base64, mime, codecs }) => {
  const bytes = Uint8Array.from(atob(base64), c => c.charCodeAt(0));
  const url = URL.createObjectURL(new Blob([bytes], { type: mime }));
  const media = document.createElement(mime.startsWith("audio") ? "audio" : "video");
  const canPlay = media.canPlayType(codecs ? mime + '; codecs="' + codecs + '"' : mime);
  media.muted = true; media.src = url;
  return await new Promise(resolve => {
    let timer = 0;
    const done = played => { clearTimeout(timer); const r = { canPlay, played, error: media.error ? media.error.code : null, currentTime: media.currentTime }; media.pause(); media.removeAttribute("src"); URL.revokeObjectURL(url); resolve(r); };
    timer = setTimeout(() => done(media.currentTime > 0), 4000);
    media.onloadeddata = () => void media.play().catch(() => {});
    media.ontimeupdate = () => { if (media.currentTime > 0) done(true); };
    media.onerror = () => done(false);
  });
}`;

/** Ejecuta la sonda en una página de Playwright. */
export async function probePlayback(page: { evaluate(fn: string): Promise<unknown> }, input: { base64: string; mime: string; codecs?: string }): Promise<PlaybackResult> {
  return await page.evaluate(`(${PLAYBACK_PROBE_SOURCE})(${JSON.stringify(input)})`) as PlaybackResult;
}
