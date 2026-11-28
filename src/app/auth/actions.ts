"use server";

import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { endThisDeviceSession } from "@/lib/auth/sign-out";

export async function signOut() {
  const supabase = await createClient();
  // Solo esta sesión (alcance local); las demás sesiones de la cuenta siguen activas.
  await endThisDeviceSession(supabase.auth);
  redirect("/login");
}
