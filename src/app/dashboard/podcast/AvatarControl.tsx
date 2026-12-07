"use client";

import { AVATAR_MINUTES_MAX, avatarCapSeconds, estimateMinutes, type WizardDraft } from "@/lib/podcast/v3/wizard";
import { estimateHeygenCost } from "@/lib/providers/avatar/heygen";
import type { HeygenToday } from "@/lib/podcast/v3/readiness";

/**
 * Control de avatares (Podcast Video). Tres decisiones a la vista, no escondidas:
 *  - minutos ACUMULADOS de avatar facturable (límite obligatorio que respetan el servidor, el planificador y el worker);
 *  - proporción de turnos con avatar frente a imágenes cinematográficas;
 *  - duración máxima de cada aparición.
 * Muestra el reparto resultante (visible frente a facturable, ambos presentadores, clips = llamadas a HeyGen) y lo que
 * HeyGen admite hoy, ANTES de seguir configurando. El cálculo exacto llega con la estimación en «Producir».
 */
export function avatarPreview(d: Pick<WizardDraft, "avatarMinutes" | "minutes" | "avatarMaxSeconds" | "avatarFrequency" | "script" | "count" | "mode">) {
  const episodeSeconds = Math.round((d.script.trim() ? estimateMinutes(d.script) : d.minutes) * 60);
  const capSeconds = Math.min(avatarCapSeconds(d), episodeSeconds);
  const clips = capSeconds <= 0 ? 0 : Math.ceil(capSeconds / Math.max(3, d.avatarMaxSeconds));
  const perPresenter = d.mode === "dialogo" && d.count === 2 ? Math.round(capSeconds / 2) : capSeconds;
  const usd = clips === 0 ? 0 : Math.round(clips * estimateHeygenCost(Math.max(1, capSeconds / clips)) * 100) / 100;
  const imagesSeconds = Math.max(0, episodeSeconds - capSeconds);
  return { episodeSeconds, capSeconds, clips, perPresenter, usd, imagesPct: episodeSeconds ? Math.round(imagesSeconds / episodeSeconds * 100) : 100 };
}

const mmss = (s: number) => `${Math.floor(s / 60)}:${String(Math.round(s % 60)).padStart(2, "0")}`;

export function AvatarControl({ d, set, heygen }: { d: WizardDraft; set: (p: Partial<WizardDraft>) => void; heygen: HeygenToday | null }) {
  const v = avatarPreview(d);
  const maxMinutes = Math.min(AVATAR_MINUTES_MAX, d.minutes);
  const tooManyCalls = heygen !== null && v.clips > heygen.callsLeft;
  const tooMuchUsd = heygen !== null && v.usd > heygen.usdLeft;
  return (
    <fieldset className="grid min-w-0 gap-2 rounded border border-border p-2" data-testid="control-avatares">
      <legend className="px-1 font-semibold">Control de avatares</legend>
      <label>Minutos de avatar (máximo facturable en todo el episodio): <b data-testid="avatar-minutos">{(Math.min(d.avatarMinutes, maxMinutes)).toLocaleString("es-MX", { maximumFractionDigits: 1 })} min</b>
        <input aria-label="Minutos de avatar" type="range" min={0} max={maxMinutes} step={0.5} value={Math.min(d.avatarMinutes, maxMinutes)} onChange={(e) => set({ avatarMinutes: Number(e.target.value) })} className="w-full" /></label>
      <label>Proporción de apariciones: avatar en {Math.round(d.avatarFrequency * 100)}% de los turnos; el resto, imágenes cinematográficas
        <input aria-label="Proporción de avatar e imágenes" type="range" min={0.1} max={1} step={0.1} value={d.avatarFrequency} onChange={(e) => set({ avatarFrequency: Number(e.target.value) })} className="w-full" /></label>
      <label>Duración máxima de cada aparición: {d.avatarMaxSeconds} s
        <input aria-label="Duración máxima del avatar" type="range" min={5} max={90} step={5} value={d.avatarMaxSeconds} onChange={(e) => set({ avatarMaxSeconds: Number(e.target.value) })} className="w-full" /></label>
      <ul className="grid gap-1 text-xs" data-testid="avatar-reparto">
        <li>Episodio: ~{mmss(v.episodeSeconds)} · avatar facturable: hasta <b>{mmss(v.capSeconds)}</b>{d.mode === "dialogo" && d.count === 2 ? ` (≈ ${mmss(v.perPresenter)} por presentador, repartidos a lo largo del episodio)` : ""} · imágenes cinematográficas: ~{v.imagesPct}% del tiempo, con la voz de {d.count === 2 ? "ambos presentadores" : "el presentador"} todo el episodio.</li>
        <li>Unas <b data-testid="avatar-clips">{v.clips}</b> apariciones (cada una es una llamada a HeyGen) · avatar ≈ <b>USD {v.usd.toFixed(2)}</b>.</li>
        {d.mode === "dialogo" && d.count === 2 && <li>Tomas individuales (primer plano de quien habla) y compartidas (los dos en el estudio). En la compartida solo se cobra a quien habla: el otro es una foto fija, por eso el tiempo visible puede ser mayor que el facturable.</li>}
        <li>Los segmentos de imágenes nunca generan avatar.</li>
      </ul>
      {heygen ? (
        <p className={`text-xs ${tooManyCalls || tooMuchUsd ? "text-danger" : "text-ink-muted"}`} data-testid="heygen-hoy" role={tooManyCalls || tooMuchUsd ? "alert" : undefined}>
          HeyGen hoy: {heygen.callsLeft} de {heygen.maxDailyCalls} llamadas y USD {heygen.usdLeft.toFixed(2)} de USD {heygen.dailyCapUsd.toFixed(2)} disponibles (política diaria de Atomicvid){heygen.walletUsd !== null ? ` · saldo verificado en HeyGen USD ${heygen.walletUsd.toFixed(2)}` : ""}.
          {tooManyCalls ? " Con esta configuración no alcanzan las llamadas de hoy: baja los minutos de avatar o alarga cada aparición." : tooMuchUsd ? " Con esta configuración se pasaría del gasto de hoy: baja los minutos de avatar." : ""}
        </p>
      ) : <p className="text-xs text-ink-muted" data-testid="heygen-hoy">La disponibilidad de HeyGen se comprueba al calcular el costo, antes de producir.</p>}
    </fieldset>
  );
}
