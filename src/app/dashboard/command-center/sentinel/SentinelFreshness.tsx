"use client";
import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";

/** Antigüedad de la lectura mostrada (la tarjeta es una foto del servidor): pasado el umbral lo dice y ofrece releer. No recalcula importes. */
export const STALE_AFTER_MS = 5 * 60_000;
export function freshnessOf(generatedAt: string, now: number): { stale: boolean; minutes: number | null } {
  const t = Date.parse(generatedAt);
  if (!Number.isFinite(t)) return { stale: true, minutes: null };
  const ms = Math.max(0, now - t);
  return { stale: ms > STALE_AFTER_MS, minutes: Math.floor(ms / 60_000) };
}

/** Sólo se monta en el navegador (tras el primer efecto), donde el router de la app existe. */
/** Refreshes this read-only server view, never a provider, queue or financial mutation. */
export function createViewRefresher(input: {
  generatedAt: string; refresh: () => void; now: () => number; visible: () => boolean;
}) {
  const initial = input.now(), generated = Date.parse(input.generatedAt);
  let lastRequested = Number.isFinite(generated) && generated <= initial ? generated : initial;
  if (!Number.isFinite(generated)) lastRequested = initial - STALE_AFTER_MS;
  return () => {
    const now = input.now();
    if (!input.visible() || !Number.isFinite(now) || now - lastRequested < STALE_AFTER_MS) return;
    lastRequested = now; // A failed response must not cause a request every 30 seconds.
    input.refresh();
  };
}

function Reread({ generatedAt }: { generatedAt: string }) {
  const router = useRouter();
  const [pending, setPending] = useState(false);
  useEffect(() => {
    const tick = createViewRefresher({ generatedAt, refresh: () => router.refresh(),
      now: Date.now, visible: () => document.visibilityState !== "hidden" });
    const timer = setInterval(tick, 30_000);
    tick();
    return () => clearInterval(timer);
  }, [generatedAt, router]);
  return <button type="button" onClick={() => { setPending(true); router.refresh(); setTimeout(() => setPending(false), 4000); }} disabled={pending} className="inline-flex min-h-11 items-center rounded-lg border border-white/15 px-3 font-medium text-white hover:bg-white/10 disabled:opacity-60">{pending ? "Releyendo…" : "Releer ahora"}</button>;
}

export function SentinelFreshness({ generatedAt }: { generatedAt: string }) {
  const [now, setNow] = useState<number | null>(null);
  useEffect(() => {
    const tick = () => setNow(Date.now());
    const first = setTimeout(tick, 0);
    const t = setInterval(tick, 30_000);
    return () => { clearTimeout(first); clearInterval(t); };
  }, [generatedAt]);
  if (now === null) return null;
  const f = freshnessOf(generatedAt, now);
  return (
    <div className={`mt-3 flex flex-wrap items-center gap-3 rounded-xl px-3 py-2 text-xs ${f.stale ? "border border-amber-500/40 bg-amber-500/10 text-amber-200" : "text-zinc-400"}`} role="status" data-testid="sentinel-freshness" data-stale={f.stale}>
      <span>{f.minutes === null ? "Lectura sin hora válida: trátala como desactualizada." : f.stale ? `Esta vista se leyó hace ${f.minutes} min y puede no reflejar el estado actual.` : `Lectura de hace ${f.minutes < 1 ? "menos de 1" : f.minutes} min.`}</span>
      <Reread generatedAt={generatedAt} />
    </div>
  );
}
