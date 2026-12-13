/**
 * Datos SIMULADOS para el arnés visual del asistente de podcast (solo `next dev`; en producción la página y la API
 * responden 404). Sin Supabase, sin proveedores y sin costos: la estimación sale del motor real (studioAction →
 * preflight con proveedores de planificación), con voces, avatares y anfitriones ficticios.
 */
import type { AccountVoice } from "@/lib/podcast/voices";
import { HOST_CATALOG } from "@/lib/podcast/v3/catalog";
import type { VisualProvider } from "@/lib/podcast/v3/studio";
import { RECRAFT_USD_PER_IMAGE } from "@/lib/providers/image/recraft";

export const HARNESS_USER = { id: "00000000-0000-4000-8000-00000000d0d0", email: "arnes@atomivid-internal.test", email_confirmed_at: "2026-12-12T00:00:00Z" };
const v = (voiceId: string, name: string, gender: string): AccountVoice => ({ voiceId, name, category: "premade", language: "es", accent: "mexicano", gender, previewUrl: null });
export const HARNESS_VOICES: AccountVoice[] = [
  ...HOST_CATALOG.map((h) => v(h.voiceId, h.voiceName, h.gender === "femenino" ? "female" : "male")),
  v("HarnessMateo01", "Mateo", "male"), v("HarnessLucia01", "Lucía", "female"),
];
export const HARNESS_AVATARS = [
  { id: "5e2a7c1e-1111-4a6b-9c2d-0f1e2d3c4b5a", name: "Hans Estudio podcast", photoUrl: null },
  { id: "5e2a7c1e-2222-4a6b-9c2d-0f1e2d3c4b5a", name: "Avatar Hans exterior", photoUrl: null },
];
export const HARNESS_PROVIDERS: VisualProvider[] = [
  { id: "recraft", label: "Ilustraciones Recraft", available: true, reason: null, usdPerImage: RECRAFT_USD_PER_IMAGE },
  { id: "solo_set", label: "Solo estudio y anfitriones (sin imágenes)", available: true, reason: null, usdPerImage: 0 },
];
export const HARNESS_HOSTS = HOST_CATALOG.map((h) => ({ id: h.id, name: h.name, role: h.role, description: h.description, voiceName: h.voiceName, photoUrl: null, sampleUrl: null, cutout: null }));
