import Link from "next/link";
import type { Category, CategoryId } from "@/lib/commercial/categories";

/** Identidad de cada categoría: degradado y acento propios sobre el mismo sistema de vidrio de la app. */
export const THEME: Record<Category["theme"], { glow: string; accent: string; ring: string; chip: string }> = {
  crimson: { glow: "bg-[radial-gradient(120%_90%_at_15%_0%,rgba(229,72,77,0.38)_0%,rgba(10,8,14,0)_60%)]", accent: "text-[#ff8a8f]", ring: "hover:border-[#ff8a8f]/45 focus-visible:outline-[#ff8a8f]", chip: "border-[#ff8a8f]/35 text-[#ffc4c6]" },
  violet: { glow: "bg-[radial-gradient(120%_90%_at_85%_0%,rgba(143,127,245,0.45)_0%,rgba(10,8,14,0)_60%)]", accent: "text-accent-hover", ring: "hover:border-accent-hover/50 focus-visible:outline-accent-hover", chip: "border-accent-hover/40 text-[#cfc7ff]" },
  amber: { glow: "bg-[radial-gradient(120%_90%_at_15%_0%,rgba(240,169,58,0.38)_0%,rgba(10,8,14,0)_60%)]", accent: "text-warning", ring: "hover:border-warning/45 focus-visible:outline-warning", chip: "border-warning/35 text-[#ffd9a0]" },
  gold: { glow: "bg-[radial-gradient(120%_90%_at_85%_0%,rgba(230,207,159,0.40)_0%,rgba(10,8,14,0)_60%)]", accent: "text-champagne", ring: "hover:border-champagne/45 focus-visible:outline-champagne", chip: "border-champagne/40 text-champagne" },
};

export const CATEGORY_ICON: Record<CategoryId, string> = {
  youtube: "M2 5a2 2 0 012-2h12a2 2 0 012 2v10a2 2 0 01-2 2H4a2 2 0 01-2-2V5zm6 2.5v5l4.5-2.5L8 7.5z",
  reels: "M6 2a2 2 0 00-2 2v12a2 2 0 002 2h8a2 2 0 002-2V4a2 2 0 00-2-2H6zm2 5.5l4.5 2.5L8 12.5v-5z",
  documental: "M10 2.5L1.5 7 10 11.5 18.5 7 10 2.5zM4.5 9.6v3.6c0 1.6 2.5 3.3 5.5 3.3s5.5-1.7 5.5-3.3V9.6L10 12.6 4.5 9.6z",
  publicidad: "M15 3.5a1 1 0 00-1.45-.9L8 5.5H4a2 2 0 00-2 2v2a2 2 0 002 2h.5l1 4.5a1 1 0 001 .8h1a1 1 0 001-1.2l-.9-4.1h.4l5.55 2.9A1 1 0 0015 12.5v-9zM17 7a1 1 0 011 1v1a1 1 0 11-2 0V8a1 1 0 011-1z",
};

function Art({ c }: { c: Category }) {
  const t = THEME[c.theme];
  return (
    <div className="relative h-36 overflow-hidden sm:h-40" aria-hidden="true">
      {c.image ? (
        // eslint-disable-next-line @next/next/no-img-element -- imagen propia comprimida, carga diferida
        <img src={c.image} alt="" loading="lazy" decoding="async"
          className={`absolute inset-0 size-full object-cover transition-transform duration-[1200ms] ease-out motion-reduce:transition-none ${c.available ? "group-hover:scale-[1.05]" : "grayscale"}`} />
      ) : (
        <div className="absolute inset-0 bg-[linear-gradient(135deg,#17130b_0%,#0b0a10_55%,#05060c_100%)]">
          {/* Composición tipográfica propia: sin fotografías de terceros ni marcas reales. */}
          <span className="absolute left-5 top-12 font-serif text-5xl italic tracking-tight text-champagne/25 sm:text-6xl">Tu marca</span>
          <span className="absolute bottom-6 right-5 rounded-full border border-champagne/40 px-3 py-1 text-[11px] font-semibold uppercase tracking-[0.25em] text-champagne/70">Compra ahora</span>
        </div>
      )}
      <div className={`absolute inset-0 ${t.glow}`} />
      <div className="absolute inset-0 bg-[linear-gradient(180deg,rgba(5,6,12,0)_35%,rgba(5,6,12,0.92)_100%)]" />
      <span className="absolute left-4 top-4 flex size-10 items-center justify-center rounded-xl border border-white/15 bg-black/40 backdrop-blur">
        <svg width="20" height="20" viewBox="0 0 20 20" fill="currentColor" className={t.accent}><path fillRule="evenodd" clipRule="evenodd" d={CATEGORY_ICON[c.id]} /></svg>
      </span>
      <span className="absolute right-4 top-4 rounded border border-white/25 bg-black/30 px-1.5 py-0.5 font-mono text-[10px] tracking-widest text-white/75">{c.aspect}</span>
    </div>
  );
}

/**
 * «¿Qué clase de video quieres producir?» — las cuatro categorías comerciales. Cada tarjeta abre su formulario
 * (/dashboard/crear/<id>). Sin acceso: «Disponible pronto» y sin enlace, nunca como si funcionara.
 */
export function CategoryGrid({ categories, headingLevel = "h2", title = "¿Qué clase de video quieres producir?" }: {
  categories: Category[]; headingLevel?: "h1" | "h2"; title?: string;
}) {
  const H = headingLevel;
  return (
    <section aria-labelledby="categorias-titulo" data-testid="categorias">
      <p className="text-[11px] font-semibold uppercase tracking-[0.28em] text-champagne/80">Producción con IA</p>
      <H id="categorias-titulo" className="mt-2 text-2xl font-semibold tracking-tight text-ink sm:text-3xl">{title}</H>
      <p className="mt-2 max-w-2xl text-sm leading-relaxed text-ink-muted">
        Elige el objetivo y te damos un formulario adaptado. Revisas el guion y el costo máximo antes de producir; nada se cobra sin tu confirmación.
      </p>
      <ul className="mt-6 grid grid-cols-1 gap-4 sm:grid-cols-2">
        {categories.map((c) => {
          const t = THEME[c.theme];
          const body = (
            <>
              <Art c={c} />
              <div className="flex flex-1 flex-col p-5">
                <p className={`text-[11px] font-semibold uppercase tracking-[0.22em] ${t.accent}`}>{c.eyebrow}</p>
                <h3 className="mt-1.5 text-lg font-semibold text-ink">{c.title}</h3>
                <p className="mt-1.5 text-sm leading-relaxed text-ink-muted">{c.available ? c.pitch : c.unavailableReason}</p>
                {c.available && (
                  <ul className="mt-3 space-y-1 text-xs text-ink-muted">
                    {c.deliverables.map((d) => (
                      <li key={d} className="flex items-start gap-2">
                        <svg className={`mt-0.5 size-3.5 shrink-0 ${t.accent}`} viewBox="0 0 20 20" fill="currentColor" aria-hidden="true"><path fillRule="evenodd" d="M16.7 5.3a1 1 0 010 1.4l-7.4 7.4a1 1 0 01-1.4 0L3.3 9.5a1 1 0 111.4-1.4l3.9 3.9 6.7-6.7a1 1 0 011.4 0z" clipRule="evenodd" /></svg>
                        {d}
                      </li>
                    ))}
                  </ul>
                )}
                {c.available && (
                  <span className={`mt-auto inline-flex items-center gap-1.5 pt-4 text-sm font-medium ${t.accent}`}>
                    Configurar
                    <svg width="16" height="16" viewBox="0 0 20 20" fill="currentColor" aria-hidden="true" className="transition-transform group-hover:translate-x-1 motion-reduce:transition-none"><path fillRule="evenodd" d="M7.3 4.3a1 1 0 011.4 0l5 5a1 1 0 010 1.4l-5 5a1 1 0 01-1.4-1.4L11.6 10 7.3 5.7a1 1 0 010-1.4z" clipRule="evenodd" /></svg>
                  </span>
                )}
              </div>
            </>
          );
          const cls = "glass group flex h-full flex-col overflow-hidden rounded-2xl transition-all duration-300 motion-reduce:transition-none";
          return (
            <li key={c.id} data-testid={`categoria-${c.id}`} data-available={c.available ? "1" : "0"}>
              {c.available ? (
                <Link href={`/dashboard/crear/${c.id}`} className={`${cls} hover:-translate-y-0.5 focus-visible:outline-2 focus-visible:outline-offset-2 ${t.ring}`}>{body}</Link>
              ) : (
                <div aria-disabled="true" className={`${cls} opacity-70`}>{body}</div>
              )}
            </li>
          );
        })}
      </ul>
    </section>
  );
}
