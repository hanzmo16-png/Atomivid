import { NextResponse, type NextRequest } from "next/server";
import { updateSession } from "@/lib/supabase/middleware";

/** Rutas máquina-a-máquina (webhooks de Meta): no tienen sesión de usuario. Se autentican solas (firma HMAC / token de
 * verificación) y no deben depender de Supabase Auth ni sumar latencia o un punto de falla antes de responder a Meta. */
const SESSIONLESS_PREFIXES = ["/api/webhooks/"] as const;

export async function proxy(request: NextRequest) {
  if (SESSIONLESS_PREFIXES.some((p) => request.nextUrl.pathname.startsWith(p))) return NextResponse.next();
  return updateSession(request);
}

export const config = {
  matcher: [
    "/((?!_next/static|_next/image|favicon.ico|.*\\.(?:svg|png|jpg|jpeg|gif|webp)$).*)",
  ],
};
