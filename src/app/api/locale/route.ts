import { NextResponse } from "next/server";
import { isAppLocale, LOCALE_COOKIE_MAX_AGE, LOCALE_COOKIE_NAME } from "@/lib/i18n";

/**
 * Sets the persistent UI locale cookie (`atomivid_locale`) via HTTP Set-Cookie.
 * Independent from generated content language.
 */
export async function POST(request: Request) {
  const body = (await request.json().catch(() => ({}))) as { locale?: unknown };
  if (!isAppLocale(body.locale)) {
    return NextResponse.json({ error: "Invalid locale" }, { status: 400 });
  }
  const response = NextResponse.json({ locale: body.locale });
  response.cookies.set(LOCALE_COOKIE_NAME, body.locale, {
    path: "/",
    maxAge: LOCALE_COOKIE_MAX_AGE,
    sameSite: "lax",
    httpOnly: false,
  });
  return response;
}
