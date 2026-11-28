/**
 * «Cerrar sesión» del panel: cierra SOLO la sesión de este dispositivo.
 *
 * `supabase.auth.signOut()` sin argumentos usa el alcance `global` y revoca
 * todas las sesiones de la cuenta (otros navegadores, el móvil, la sesión QA
 * compartida). Por decisión del propietario (orden t988u, punto D) el botón
 * del panel cierra únicamente la sesión actual. El restablecimiento de
 * contraseña sigue cerrando todas las sesiones (src/app/reset-password/actions.ts).
 */
export const DASHBOARD_SIGN_OUT_SCOPE = "local" as const;

export interface SignOutCapableAuth {
  signOut(options: { scope: typeof DASHBOARD_SIGN_OUT_SCOPE }): Promise<{ error: unknown }>;
}

/** Revoca solo la sesión actual. Un error no impide salir: la cookie local se borra igual. */
export async function endThisDeviceSession(auth: SignOutCapableAuth): Promise<{ ok: boolean }> {
  const { error } = await auth.signOut({ scope: DASHBOARD_SIGN_OUT_SCOPE });
  return { ok: !error };
}
