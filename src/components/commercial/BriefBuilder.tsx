"use client";

import { stashProductionProfile } from "@/components/video/ProductionChecklist";
import { uploadProductionBrandLogo } from "@/app/dashboard/new/actions";
import { useId, useMemo, useState, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { INPUT_CLASS } from "@/components/ui/Field";
import {
  AD_HORIZONTAL_MINUTES, AD_TONES, DOC_AUDIENCES, DOC_DEPTHS, DOC_STRUCTURES, DOC_TONES, DOC_VISUALS,
  LONG_FORM_MAX_MINUTES, LONG_FORM_MIN_MINUTES, REEL_DURATIONS, REEL_PURPOSES, YOUTUBE_PROFILES,
  composeBrief, type BriefInput, type Category, type Language, type Option,
} from "@/lib/commercial/categories";
import { THEME } from "./CategoryGrid";

/** Opciones como tarjetas seleccionables, con radios nativos (teclado y lector de pantalla sin trucos). */
function Choice({ legend, name, options, value, onChange, columns = 2 }: {
  legend: string; name: string; options: readonly Option[]; value: string; onChange: (id: string) => void; columns?: 2 | 3;
}) {
  return (
    <fieldset>
      <legend className="mb-2 text-sm font-medium text-ink">{legend}</legend>
      <div className={`grid grid-cols-1 gap-2 ${columns === 3 ? "sm:grid-cols-3" : "sm:grid-cols-2"}`}>
        {options.map((o) => {
          const on = value === o.id;
          return (
            <label key={o.id} data-testid={`${name}-${o.id}`}
              className={`flex min-h-12 cursor-pointer items-start gap-3 rounded-xl border px-3.5 py-3 text-sm transition-colors has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-accent ${on ? "border-accent bg-accent-soft text-ink" : "border-border-strong bg-surface-raised/60 text-ink-muted hover:border-white/25"}`}>
              <input type="radio" name={name} value={o.id} checked={on} onChange={() => onChange(o.id)} className="mt-0.5 size-4 shrink-0 accent-accent" />
              <span className="min-w-0">
                <span className={`block font-medium ${on ? "text-ink" : "text-ink"}`}>{o.label}</span>
                {o.help && <span className="mt-0.5 block text-xs text-ink-muted">{o.help}</span>}
              </span>
            </label>
          );
        })}
      </div>
    </fieldset>
  );
}

function TextField({ id, label, value, onChange, max, hint, required, multiline, placeholder }: {
  id: string; label: string; value: string; onChange: (v: string) => void; max: number; hint?: string; required?: boolean; multiline?: boolean; placeholder?: string;
}) {
  const hintId = `${id}-hint`;
  return (
    <div>
      <label htmlFor={id} className="mb-1.5 block text-sm font-medium text-ink">
        {label}{required ? <span className="text-danger" aria-hidden="true"> *</span> : <span className="font-normal text-ink-muted"> (opcional)</span>}
      </label>
      {multiline ? (
        <textarea id={id} value={value} maxLength={max} rows={3} required={required} aria-describedby={hint ? hintId : undefined}
          onChange={(e) => onChange(e.target.value)} placeholder={placeholder} className={INPUT_CLASS} />
      ) : (
        <input id={id} type="text" value={value} maxLength={max} required={required} aria-describedby={hint ? hintId : undefined}
          onChange={(e) => onChange(e.target.value)} placeholder={placeholder} className={INPUT_CLASS} />
      )}
      {hint && <p id={hintId} className="mt-1.5 text-xs text-ink-muted">{hint}</p>}
    </div>
  );
}

function LanguagePicker({ value, onChange }: { value: Language; onChange: (v: Language) => void }) {
  return (
    <div>
      <label htmlFor="brief-language" className="mb-1.5 block text-sm font-medium text-ink">Idioma de la narración</label>
      <select id="brief-language" value={value} onChange={(e) => onChange(e.target.value === "en" ? "en" : "es")} className={INPUT_CLASS}>
        <option value="es">Español</option>
        <option value="en">Inglés</option>
      </select>
    </div>
  );
}

function Seconds({ value, onChange }: { value: number; onChange: (v: number) => void }) {
  return (
    <fieldset>
      <legend className="mb-2 text-sm font-medium text-ink">Duración</legend>
      <div className="inline-flex flex-wrap gap-1 rounded-xl border border-border-strong bg-surface-raised/60 p-1">
        {REEL_DURATIONS.map((s) => (
          <label key={s} className={`inline-flex min-h-11 min-w-14 cursor-pointer items-center justify-center rounded-lg px-3 text-sm font-medium has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-accent ${value === s ? "bg-champagne text-obsidian" : "text-ink-muted hover:text-ink"}`}>
            <input type="radio" name="brief-seconds" value={s} checked={value === s} onChange={() => onChange(s)} className="sr-only" />
            {s} s
          </label>
        ))}
      </div>
    </fieldset>
  );
}

function Minutes({ value, onChange, options }: { value: number; onChange: (v: number) => void; options?: readonly number[] }) {
  if (options) return (
    <fieldset>
      <legend className="mb-2 text-sm font-medium text-ink">Duración</legend>
      <div className="inline-flex flex-wrap gap-1 rounded-xl border border-border-strong bg-surface-raised/60 p-1">
        {options.map((m) => (
          <label key={m} className={`inline-flex min-h-11 min-w-16 cursor-pointer items-center justify-center rounded-lg px-3 text-sm font-medium has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-accent ${value === m ? "bg-champagne text-obsidian" : "text-ink-muted hover:text-ink"}`}>
            <input type="radio" name="brief-minutes" value={m} checked={value === m} onChange={() => onChange(m)} className="sr-only" />
            {m} min
          </label>
        ))}
      </div>
    </fieldset>
  );
  return (
    <div>
      <label htmlFor="brief-minutes" className="mb-1.5 block text-sm font-medium text-ink">Duración (minutos)</label>
      <input id="brief-minutes" type="number" inputMode="numeric" min={LONG_FORM_MIN_MINUTES} max={LONG_FORM_MAX_MINUTES} step={1}
        value={Number.isFinite(value) ? value : ""} onChange={(e) => onChange(Math.round(Number(e.target.value)))} className={INPUT_CLASS} aria-describedby="brief-minutes-hint" />
      <p id="brief-minutes-hint" className="mt-1.5 text-xs text-ink-muted">Entre {LONG_FORM_MIN_MINUTES} y {LONG_FORM_MAX_MINUTES}. Más minutos tardan más y cuestan más.</p>
    </div>
  );
}

/**
 * Formulario de una categoría comercial. Arma el brief en vivo, muestra el resumen y el costo verificable, y «Continuar»
 * abre el formulario real del motor con todo precargado. Aquí no se crea ni se cobra nada.
 */
export function BriefBuilder({ category, initial, scriptCeilings, reelNote, ownerId }: {
  category: Category;
  ownerId: string;
  initial: BriefInput;
  /** Costo máximo del guion Long Form por minuto (servidor, script-cost-config). Vacío = sin dato. */
  scriptCeilings: Record<number, number>;
  /** Nota de cuota del plan (servidor) para el motor Reel. */
  reelNote: ReactNode;
}) {
  const router = useRouter();
  const [input, setInput] = useState<BriefInput>(initial);
  const [tried, setTried] = useState(false);
  const [going, setGoing] = useState(false);
  const [logoBusy,setLogoBusy]=useState(false);
  const [logoError,setLogoError]=useState("");
  const [draftError,setDraftError]=useState("");
  const [colorsRaw,setColorsRaw]=useState(initial.category==="publicidad"?(initial.colors??[]).join(", "):"");
  const plan = useMemo(() => composeBrief(input,true), [input]);
  const set = <K extends string>(k: K, v: unknown) => setInput((prev) => ({ ...prev, [k]: v }) as BriefInput);
  const errId = useId();
  const t = THEME[category.theme];
  const over = plan.topic.length > plan.topicMax;
  const ceiling = plan.durationMinutes != null ? scriptCeilings[plan.durationMinutes] : undefined;

  const go = () => {
    setTried(true);
    if (logoBusy || logoError) return;
    if (plan.errors.length) { requestAnimationFrame(() => document.getElementById(errId)?.focus()); return; }
    try {
      const reference=plan.productionProfile?stashProductionProfile(ownerId,plan.productionProfile,plan.engine==="long_form"?"long_form":"short"):null;
      setGoing(true);router.push(plan.href+(reference?"&production_profile_ref="+reference:""));
    } catch {setDraftError("El navegador no pudo conservar el brief privado. Habilita el almacenamiento de esta pestaña y vuelve a intentarlo; no se ha generado nada.");}
  };

  return (
    <div className="grid gap-6 lg:grid-cols-[1.35fr_1fr]" data-testid={`brief-${category.id}`}>
      <form className="glass space-y-6 rounded-2xl p-5 sm:p-7" onSubmit={(e) => { e.preventDefault(); go(); }} noValidate aria-describedby={tried && plan.errors.length ? errId : undefined}>
        {input.category === "youtube" && (<>
          <TextField id="brief-topic" label="¿De qué trata tu video?" required value={input.topic} onChange={(v) => set("topic", v)} max={200}
            placeholder="Ej. Göbekli Tepe: el templo que reescribió la historia" />
          <Choice legend="Perfil de producción" name="perfil" options={YOUTUBE_PROFILES} value={input.profile} onChange={(v) => set("profile", v)} />
          <div className="grid gap-4 sm:grid-cols-2">
            <Minutes value={input.minutes} onChange={(v) => set("minutes", v)} />
            <LanguagePicker value={input.language} onChange={(v) => set("language", v)} />
          </div>
        </>)}

        {input.category === "reels" && (<>
          <TextField id="brief-topic" label="Tu idea" required multiline value={input.topic} onChange={(v) => set("topic", v)} max={500}
            placeholder="Ej. 3 curiosidades del océano profundo que parecen ciencia ficción" />
          <Choice legend="Tipo de contenido" name="contenido" options={REEL_PURPOSES} value={input.purpose} onChange={(v) => set("purpose", v)} />
          <div className="grid gap-4 sm:grid-cols-2">
            <Seconds value={input.seconds} onChange={(v) => set("seconds", v)} />
            <LanguagePicker value={input.language} onChange={(v) => set("language", v)} />
          </div>
        </>)}

        {input.category === "documental" && (<>
          <TextField id="brief-topic" label="Tema" required value={input.topic} onChange={(v) => set("topic", v)} max={200}
            placeholder="Ej. La fotosíntesis explicada desde una hoja" />
          <Choice legend="Propósito" name="proposito" options={[{id:"documentary",label:"Documental",brief:"documental"},{id:"education",label:"Educación",brief:"educación"}]} value={input.focus??"documentary"} onChange={(v)=>set("focus",v)} />
          <Choice legend="Audiencia" name="audiencia" options={DOC_AUDIENCES} value={input.audience} onChange={(v) => set("audience", v)} />
          <Choice legend="Profundidad" name="profundidad" options={DOC_DEPTHS} value={input.depth} onChange={(v) => set("depth", v)} columns={3} />
          <Choice legend="Tono narrativo" name="tono" options={DOC_TONES} value={input.tone} onChange={(v) => set("tone", v)} />
          <Choice legend="Estructura" name="estructura" options={DOC_STRUCTURES} value={input.structure} onChange={(v) => set("structure", v)} />
          <Choice legend="Estilo visual" name="visual" options={DOC_VISUALS} value={input.visual} onChange={(v) => set("visual", v)} />
          <div className="grid gap-4 sm:grid-cols-2">
            <Minutes value={input.minutes} onChange={(v) => set("minutes", v)} />
            <LanguagePicker value={input.language} onChange={(v) => set("language", v)} />
          </div>
        </>)}

        {input.category === "publicidad" && (<>
          <div className="grid gap-4 sm:grid-cols-2">
            <TextField id="brief-company" label="Nombre de la empresa" required value={input.company} onChange={(v) => set("company", v)} max={80} />
            <TextField id="brief-slogan" label="Eslogan" value={input.slogan} onChange={(v) => set("slogan", v)} max={100} />
          </div>
          <TextField id="brief-evidence" label="Respaldo de las afirmaciones" required multiline value={input.evidence??""} onChange={(v)=>set("evidence",v)} max={1200} hint="Fuente, ficha o documento aportado por ti. No se presenta como verificación independiente." />
          <TextField id="brief-product" label="Producto o servicio" required value={input.product} onChange={(v) => set("product", v)} max={100} />
          <TextField id="brief-description" label="Descripción comercial" multiline value={input.description} onChange={(v) => set("description", v)} max={240} />
          <div className="grid gap-4 sm:grid-cols-2">
            <TextField id="brief-audience" label="Público objetivo" value={input.audience} onChange={(v) => set("audience", v)} max={100} />
            <TextField id="brief-offer" label="Oferta promocional" value={input.offer} onChange={(v) => set("offer", v)} max={100} />
          </div>
          <TextField id="brief-benefits" label="Beneficios principales" value={input.benefits} onChange={(v) => set("benefits", v)} max={160} hint="Separados por comas." />
          <TextField id="brief-cta" label="Llamada a la acción" required value={input.cta} onChange={(v) => set("cta", v)} max={80} placeholder="Ej. Reserva hoy en nuestra web" />
          <Choice legend="Estilo audiovisual" name="estilo-anuncio" options={AD_TONES} value={input.tone} onChange={(v) => set("tone", v)} />
          <fieldset>
            <legend className="mb-2 text-sm font-medium text-ink">Formato</legend>
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              {([["vertical", "Vertical 9:16", "Reels, TikTok, Shorts e historias. 15 a 90 s."], ["horizontal", "Horizontal 16:9", "YouTube y web. Motor Long Form: mínimo 3 minutos."]] as const).map(([id, label, help]) => {
                const disabled = id === "horizontal" && !category.engines.includes("long_form");
                const on = input.orientation === id;
                return (
                  <label key={id} data-testid={`formato-${id}`} aria-disabled={disabled || undefined}
                    className={`flex min-h-12 items-start gap-3 rounded-xl border px-3.5 py-3 text-sm has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-accent ${disabled ? "cursor-not-allowed border-border opacity-60" : "cursor-pointer"} ${on ? "border-accent bg-accent-soft" : "border-border-strong bg-surface-raised/60"}`}>
                    <input type="radio" name="formato" value={id} checked={on} disabled={disabled} onChange={() => set("orientation", id)} className="mt-0.5 size-4 shrink-0 accent-accent" />
                    <span><span className="block font-medium text-ink">{label}</span><span className="mt-0.5 block text-xs text-ink-muted">{disabled ? "Disponible pronto para tu cuenta." : help}</span></span>
                  </label>
                );
              })}
            </div>
          </fieldset>
          <div className="grid gap-4 sm:grid-cols-2">
            {input.orientation === "vertical"
              ? <Seconds value={input.seconds} onChange={(v) => set("seconds", v)} />
              : <Minutes value={input.minutes} onChange={(v) => set("minutes", v)} options={AD_HORIZONTAL_MINUTES} />}
            <LanguagePicker value={input.language} onChange={(v) => set("language", v)} />
          </div>
          <TextField id="brief-colors" label="Colores de marca" value={colorsRaw} onChange={(v)=>{setColorsRaw(v);set("colors",v.split(",").map(x=>x.trim()).filter(Boolean));}} max={44} hint="Hasta cinco colores #RRGGBB separados por comas. Se aplican al acento y a la dirección visual; las imágenes generadas requieren revisión." />
          <div>
            <label htmlFor="brief-logo" className="mb-1.5 block text-sm font-medium text-ink">Logotipo original (opcional)</label>
            <input id="brief-logo" type="file" accept="image/png,image/jpeg,image/webp" disabled={logoBusy} className={INPUT_CLASS} onChange={async(e)=>{
              const file=e.target.files?.[0];setLogoError("");set("logo",undefined);if(!file)return;
              if(file.size>2*1024*1024){setLogoError("Máximo 2 MiB.");return;}
              setLogoBusy(true);const data=new FormData();data.set("logo",file);
              try{const result=await uploadProductionBrandLogo(data);if(result.ok)set("logo",result.logo);else setLogoError(result.error);}
              catch{setLogoError("No se confirmó la carga; vuelve a seleccionar el archivo para conciliar su referencia.");}finally{setLogoBusy(false);}
            }} />
            <p className="mt-1.5 text-xs text-ink-muted" role="status">{logoBusy?"Verificando el archivo original…":input.logo?"Original verificado por SHA-256. Se compondrá sin recrearlo con IA.":"PNG, JPEG o WebP; hasta 2 MiB y 4096 px por lado. No se genera contenido al cargarlo."}</p>
            {logoError&&<p role="alert" className="text-sm text-danger">{logoError}</p>}
            {(input.logo || logoError) && <button type="button" className="mt-2 min-h-11 text-sm underline" onClick={()=>{set("logo",undefined);setLogoError("");const field=document.getElementById("brief-logo") as HTMLInputElement|null;if(field)field.value="";}}>Quitar logo de este borrador</button>}
          </div>
        </>)}

        {draftError&&<p role="alert" className="text-sm text-danger">{draftError}</p>}
        {tried && plan.errors.length > 0 && (
          <div id={errId} tabIndex={-1} role="alert" className="rounded-xl border border-danger/40 bg-danger-soft p-3.5 text-sm text-ink" data-testid="brief-errores">
            <p className="font-medium">Revisa estos datos:</p>
            <ul className="mt-1 list-disc pl-5">{plan.errors.map((e) => <li key={e}>{e}</li>)}</ul>
          </div>
        )}

      </form>

      <aside aria-labelledby="resumen-titulo" className="h-fit space-y-4 lg:sticky lg:top-24">
        <div className="glass rounded-2xl p-5" data-testid="brief-resumen">
          <p className={`text-[11px] font-semibold uppercase tracking-[0.22em] ${t.accent}`}>Resumen</p>
          <h2 id="resumen-titulo" className="mt-1 text-lg font-semibold text-ink">Tu configuración</h2>
          <dl className="mt-3 divide-y divide-border text-sm">
            {plan.summary.map((r) => (
              <div key={r.label} className="grid grid-cols-[7.5rem_1fr] gap-3 py-2">
                <dt className="text-ink-muted">{r.label}</dt>
                <dd className="min-w-0 break-words text-ink">{r.value}</dd>
              </div>
            ))}
          </dl>
          <div className="mt-4">
            <p className="text-xs font-medium text-ink-muted">Tema; la dirección y los datos de marca se conservan por separado</p>
            <p className="mt-1 max-h-40 overflow-auto whitespace-pre-wrap break-words rounded-lg border border-border bg-black/30 p-3 text-sm text-ink" data-testid="brief-texto">
              {plan.topic || <span className="text-ink-muted">Completa el formulario…</span>}
            </p>
            <p className={`mt-1 text-right text-xs ${over ? "text-danger" : "text-ink-muted"}`} aria-live="polite" data-testid="brief-contador">
              {plan.topic.length} / {plan.topicMax}
            </p>
          </div>
        </div>

        <div className="glass rounded-2xl p-5 text-sm text-ink-muted" data-testid="brief-costo">
          <p className="font-medium text-ink">Recursos y costo</p>
          {plan.engine === "long_form" ? (
            <p className="mt-1.5">
              {ceiling !== undefined
                ? <>Guion de {plan.durationMinutes} min: <strong className="text-ink">hasta USD {ceiling.toFixed(2)}</strong> como máximo (peor caso con las tarifas configuradas del proveedor). </>
                : <>El costo máximo del guion se muestra en el siguiente paso. </>}
              La voz y las imágenes se presupuestan aparte y solo se producen cuando confirmas el costo, después de revisar el guion.
            </p>
          ) : (
            <>
              <p className="mt-1.5">El techo estimado de esta producción se calcula y se muestra en el siguiente paso, antes de crear la solicitud.</p>
              {reelNote}
            </>
          )}
          <p className="mt-3 text-xs">El progreso y la descarga aparecen en <a href="/dashboard#proyectos" className="text-accent underline">Mis proyectos</a>.</p>
        </div>

        <SubmitArea going={going} disabled={logoBusy || Boolean(logoError)} onClick={go} />
      </aside>
    </div>
  );
}

function SubmitArea({ going, disabled=false, onClick }: { going: boolean; disabled?: boolean; onClick: () => void }) {
  return (
    <div>
      {/* Champán sobre obsidiana (como «Nuevo video»): el violeta de acento con texto blanco no llega a 4,5:1 (axe). */}
      <button type="button" onClick={onClick} disabled={going || disabled} aria-busy={going || undefined} data-testid="brief-continuar"
        className="inline-flex min-h-12 w-full items-center justify-center gap-2.5 rounded-xl bg-champagne px-6 py-3.5 text-base font-semibold text-obsidian shadow-[0_10px_30px_-10px_rgba(230,207,159,0.7)] transition-colors hover:bg-champagne-strong focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-champagne disabled:cursor-not-allowed disabled:opacity-60">
        {going && <span className="size-3.5 shrink-0 animate-spin rounded-full border-2 border-current border-t-transparent" aria-hidden="true" />}
        Continuar: revisar y crear
      </button>
      <p className="mt-2 text-center text-xs text-ink-muted">Aquí no se crea ni se cobra nada. En el siguiente paso revisas el formulario del motor y confirmas.</p>
    </div>
  );
}
