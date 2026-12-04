import type { StudioVoiceMode } from "./voice";

/**
 * Audio projects are Storage documents, not video_requests rows. The existing atomic
 * pi_reserve_job_supply RPC cannot reserve an Audio job. A per-segment ledger alone
 * would not protect the whole authorization, nor make spentUsd replay atomic.
 * The new paid-supply-port contract is required for uncached real TTS.
 * Without its verified atomic reservation, never submit uncached real TTS. Do not create
 * a synthetic video request, another ledger, or a production/environment bypass.
 */
export const AUDIO_WHOLE_JOB_SUPPLY = "BLOCKED_AUDIO_JOB_RESERVATION_UNAVAILABLE" as const;

export class AudioPaidSupplyBlockedError extends Error {
  readonly code = AUDIO_WHOLE_JOB_SUPPLY;
  constructor(message?: string) {
    super(message ?? "La voz real está en espera de una reserva de recursos verificada. Esta intervención no se envió al proveedor ni generó un cargo nuevo. La voz ya guardada se conserva; podrás reanudar cuando esté disponible el control de recursos.");
    this.name = "AudioPaidSupplyBlockedError";
  }
}

/** Cache hits never enter this gate. Only the two existing local adapters may synthesize. */
export function assertAudioSegmentSupplyAdmission(mode: StudioVoiceMode, providerName: string): void {
  if (mode === "fixture" && providerName === "fixture-espeak") return;
  if (mode === "demo" && providerName === "demo-espeak") return;
  throw new AudioPaidSupplyBlockedError();
}

<<<<<<< HEAD
/** Fecha corta en español (UTC) para mensajes al cliente. */
const fecha = (iso: string) => { const d = new Date(iso); return Number.isFinite(d.getTime()) ? `${d.getUTCDate()} de ${["enero","febrero","marzo","abril","mayo","junio","julio","agosto","septiembre","octubre","noviembre","diciembre"][d.getUTCMonth()]}` : null; };

/**
 * Motivo concreto cuando la reserva se rechaza porque la cuenta del proveedor NO tiene créditos suficientes para todo el
 * episodio (lectura verificada de la API del proveedor). El rechazo es correcto: empezar dejaría el episodio a medias.
 * Lo que faltaba era decirlo: cuánto necesita, cuánto queda y cuándo se renueva.
 */
export function insufficientCreditsMessage(needed: number, available: number, renewal: string | null): string {
  const n = (x: number) => Math.round(x).toLocaleString("es-MX");
  const when = renewal ? fecha(renewal) : null;
  return `La cuenta de voz de ElevenLabs no tiene créditos suficientes para este episodio: necesita ${n(needed)} y quedan ${n(available)}${when ? ` (se renuevan el ${when})` : ""}. `
    + "No se envió nada al proveedor ni se hizo ningún cargo; el guion, la voz y la música se conservan. "
    + "Podrás pulsar Reanudar cuando haya créditos suficientes, o cambiar el modelo a V4 Turbo, que consume la mitad de créditos (requiere volver a autorizar).";
=======
/**
 * Motivo concreto cuando la reserva se rechaza porque la cuenta del proveedor NO tiene créditos suficientes para todo el
 * episodio (lectura reciente y verificada de la API del proveedor). El rechazo es correcto: empezar dejaría el episodio a
 * medias. La cuenta del proveedor es de Atomivid y compartida: el mensaje no revela su saldo ni su ciclo de facturación.
 */
export function insufficientCreditsMessage(suggestTurbo: boolean): string {
  return "La voz real no puede empezar: los créditos de voz disponibles en este momento no alcanzan para el episodio completo, y empezar lo dejaría a medias. "
    + "No se envió nada al proveedor ni se hizo ningún cargo; el guion, la voz y la música se conservan. "
    + "Podrás pulsar Reanudar cuando haya créditos suficientes"
    + (suggestTurbo ? ", o cambiar el modelo a V4 Turbo, que consume la mitad de créditos (requiere volver a autorizar)." : ".");
>>>>>>> origin/claude/atomivid-mvp-setup-0079jv
}
