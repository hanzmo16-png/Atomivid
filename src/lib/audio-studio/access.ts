import { canAccessOwnerPodcast } from "@/lib/video/long-form/private-access";

type U = { id?: string; email?: string; email_confirmed_at?: string } | null;

/**
 * Audio Podcast Studio es exclusivo de la cuenta interna del propietario (correo confirmado). `AUDIO_STUDIO_DISABLED=1` apaga el módulo (ruta, API y enlace) sin desplegar código nuevo.
 */
export function canAccessAudioStudio(user: U, env: Record<string, string | undefined> = process.env): boolean {
  if (env.AUDIO_STUDIO_DISABLED === "1") return false;
  return !!user?.id && canAccessOwnerPodcast(user, env);
}
