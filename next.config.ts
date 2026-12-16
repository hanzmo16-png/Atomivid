import type { NextConfig } from "next";
import { withSentryConfig } from "@sentry/nextjs/config";
import { securityHeaders } from "./src/lib/security-headers";

const nextConfig: NextConfig = {
  // Production already forbids inline rendering on Vercel. Resolve that unreachable
  // worker to a fail-closed boundary at build time as well: lazy imports alone
  // still trace Remotion, Chromium tooling and local audit assets into functions.
  // Ordinary local/CI render workers keep the original implementation unchanged.
  ...(process.env.VERCEL === "1" ? { turbopack: { resolveAlias: {
    "@/lib/worker/inline": "./src/lib/worker/serverless-inline.ts",
  } } } : {}),
  // The isolated browser harness must test the same unobstructed controls as production.
  // Next's development badge can cover Back on touch viewports. This disables only that badge
  // (Next still surfaces compile/runtime errors), never the error overlay or security observers.
  // Leave production and ordinary development unchanged; reuse the existing fixture-only markers.
  devIndicators: process.env.NODE_ENV === "development"
    && process.env.NEXT_PUBLIC_SUPABASE_URL === "http://127.0.0.1:54321"
    && !!process.env.E2E_EGRESS_LOG ? false : undefined,
  // RC mission Avatar (2026-09-25): el límite anterior de 4mb forzaba el
  // límite artificial "foto+audio <= 3 MB" que rechazaba una grabación
  // real de ~45s (ver recording.ts, MAX_AVATAR_PHOTO_BYTES/
  // MAX_RECORDING_BYTES). createVideoRequest sigue enviando foto+audio
  // en una única Server Action (no se migró a upload directo a Storage,
  // que habría requerido nuevas policies de RLS del lado del cliente,
  // fuera del alcance de este cambio) — 30mb da margen real para el peor
  // caso combinado (8MB foto + 16MB audio) más overhead de multipart,
  // sin acercarse al límite. Si en QA real con dispositivo se topa con un
  // límite de plataforma de Vercel por debajo de este valor, la migración
  // a upload directo a Storage (con policies RLS por usuario) es el
  // siguiente paso correcto — no adivinar un número mayor aquí.
  experimental: { serverActions: { bodySizeLimit: "30mb" } },
  // CSP (frame-ancestors/object-src/base-uri aplicadas + política completa en modo informe), anti-iframe, nosniff y
  // Referrer-Policy en todas las rutas. Ver src/lib/security-headers.ts.
  async headers() {
    return [{ source: "/:path*", headers: securityHeaders() }];
  },
  // Remotion (y su webpack/esbuild internos) usan requires dinámicos por
  // plataforma que el bundler de Next no puede resolver estáticamente.
  serverExternalPackages: ["remotion", "@remotion/renderer", "@remotion/bundler", "@ffmpeg-installer/ffmpeg", "@ffprobe-installer/ffprobe"],
  // Test entry points and generated commercial QA captures are not runtime assets.
  // Keep content, public media, approvals, worker sources and all media binaries.
  outputFileTracingExcludes: {
    "/**/*": ["./src/**/*.test.ts", "./src/**/*.test.tsx", "./docs/commercial-redesign/evidencia/**/*"],
  },
  outputFileTracingIncludes: {
    "/dashboard/avatar/prepare": ["./node_modules/@ffmpeg-installer/linux-x64/**", "./node_modules/@ffprobe-installer/linux-x64/**"],
    // Podcast narration/recording master audio inside the function (no ffmpeg on PATH there).
    "/api/podcast/**": ["./node_modules/@ffmpeg-installer/linux-x64/**", "./node_modules/@ffprobe-installer/linux-x64/**"],
  },
};

// withSentryConfig es seguro de aplicar siempre, incluso sin cuenta de
// Sentry configurada (este sandbox de desarrollo, o cualquier build/CI sin
// SENTRY_AUTH_TOKEN todavía): sin ese token, la subida de sourcemaps se
// desactiva explícitamente abajo en vez de fallar el build, y `telemetry:
// false` evita que el propio plugin de Sentry intente llamar a sentry.io
// durante cada build (sin egress a ese dominio en este sandbox).
export default withSentryConfig(nextConfig, {
  org: process.env.SENTRY_ORG,
  project: process.env.SENTRY_PROJECT,
  authToken: process.env.SENTRY_AUTH_TOKEN,
  silent: true,
  telemetry: false,
  sourcemaps: { disable: !process.env.SENTRY_AUTH_TOKEN },
});
