/**
 * Identidades separadas. Se prefieren GitHub Apps con tokens temporales (actions/create-github-app-token).
 * La cuenta compartida `hanzmo16-png` (que usan todos los agentes) NUNCA cuenta como identidad independiente.
 */
export type Role = "DETECTOR" | "CORRECTOR" | "REVIEWER" | "OWNER";
export type Identity = { role: Role; login: string; type: "Bot" | "User"; appSlug: string | null; simulated?: boolean };
export const SHARED_ACCOUNT = "hanzmo16-png";
export const APP_SLUGS: Record<Exclude<Role, "OWNER">, string> = { DETECTOR: "atomivid-detector", CORRECTOR: "atomivid-corrector", REVIEWER: "atomivid-reviewer" };

/** Permisos mínimos de cada App (manifiesto). El propietario es el único con merge/admin. */
export const APP_PERMISSIONS: Record<Exclude<Role, "OWNER">, Record<string, "read" | "write">> = {
  DETECTOR: { metadata: "read", actions: "read", checks: "read", contents: "read", deployments: "read", issues: "read", pull_requests: "read" },
  CORRECTOR: { metadata: "read", contents: "write", pull_requests: "write" },
  REVIEWER: { metadata: "read", contents: "read", checks: "read", pull_requests: "write" },
};
/** Environment de GitHub donde vive la clave privada de cada App (un environment por identidad). */
export const APP_ENVIRONMENTS: Record<Exclude<Role, "OWNER">, string> = { DETECTOR: "corrector-detector", CORRECTOR: "corrector-writer", REVIEWER: "corrector-reviewer" };
/** Página de alta (flujo de manifiesto) servida desde el preview de Vercel del PR #391. */
export const SETUP_CALLBACK_URL = "https://atomivid-git-grok-corrector-v2-atomivid.vercel.app/corrector-setup/callback.html";

/** Devuelve el motivo si la identidad no es válida para el rol; null si lo es. */
export function identityProblem(id: Identity, role: Exclude<Role, "OWNER">): string | null {
  if (id.role !== role) return `ROLE_MISMATCH:${id.role}!=${role}`;
  if (id.login === SHARED_ACCOUNT || id.type !== "Bot") return "SHARED_IDENTITY_NOT_INDEPENDENT";
  if (id.appSlug !== APP_SLUGS[role] || id.login !== `${APP_SLUGS[role]}[bot]`) return "APP_IDENTITY_MISMATCH";
  return null;
}

/** Revisor independiente: App distinta de la del corrector, nunca la cuenta compartida ni el mismo actor. */
export function independent(corrector: Identity, reviewer: Identity): string | null {
  return identityProblem(corrector, "CORRECTOR") ?? identityProblem(reviewer, "REVIEWER") ?? (corrector.login === reviewer.login ? "SELF_REVIEW" : null);
}

/** Manifiestos para el flujo "GitHub App from manifest" (https://docs.github.com/apps/sharing-github-apps/registering-a-github-app-from-a-manifest). */
export function appManifest(role: Exclude<Role, "OWNER">) {
  return {
    name: APP_SLUGS[role], url: "https://github.com/hanzmo16-png/Atomivid", public: false,
    hook_attributes: { url: "https://github.com/hanzmo16-png/Atomivid", active: false },
    redirect_url: SETUP_CALLBACK_URL, default_permissions: APP_PERMISSIONS[role], default_events: [],
    description: `ATOMIVID ${role}: identidad técnica del corrector autónomo (permisos mínimos, sin merge ni administración).`,
  };
}
