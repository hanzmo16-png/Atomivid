"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { Card } from "@/components/ui/Card";
import { Button } from "@/components/ui/Button";
import { createClient } from "@/lib/supabase/client";
import { safeParseJsonResponse } from "@/lib/http/safe-json";
import { classifyClientFetchError } from "@/lib/http/client-error";
import { MODE_LABEL, MOODS, MOOD_LABEL } from "@/lib/podcast/v3/spec";
import { STUDIOS, type StudioId } from "@/lib/podcast/v3/studios";
import { progressView, type LedgerActivity } from "@/lib/podcast/v3/progress";
import { briefTemplateAllowed, normalizeLongInput, sameLongInput, segmentCount } from "@/lib/podcast/v3/long-script";
import { runScriptGeneration, type ScriptProgress, parseDialogue } from "@/lib/podcast/v3/script-client";
import { DRAFT_RECOVERY_KEY, draftOwner, hasParked, hasWork, parkDraft, takeParked } from "@/lib/podcast/v3/draft-recovery";
import { AtomProgress } from "@/components/podcast/AtomProgress";
import { StudioPreview, type PreviewHost } from "@/components/podcast/StudioPreview";
import { HostPicker, type HostCard } from "@/components/podcast/HostPicker";
import { SavedAvatarPicker } from "@/components/podcast/SavedAvatarPicker";
import { CONSENT_TEXT, INTENSITY_DB, MODALITIES, MODALITY_LABEL, SCREENS, SCREEN_SECTIONS, STEP, STUDIO_BUDGET_MAX_USD, screenErrors, screenOf, screenStart, withFormat, WIZARD_STORAGE_KEY, bindEpisode, defaultDraft, syncScriptNames, withSavedAvatar, avatarSummary, draftToSpec, releaseEpisode, specKey, draftToV2, durationFit, estimateMinutes, shortScriptNotice, loadDraft, modalityToMode, voiceKindFor, withHost, withoutHost, withVoiceKinds, type Modality, type WizardDraft, createIdempotencyKey, apiErrorMessage, stepErrors, withAutoSplit, withDefaultVoices, withPreferredHosts, markHostsChosen, durationSplit, autoAvatarMinutes } from "@/lib/podcast/v3/wizard";
import { aiScriptCost, type ScriptRates } from "@/lib/podcast/v3/script-cost";
import type { VisualProvider } from "@/lib/podcast/v3/studio";

import { AvatarControl } from "./AvatarControl";
import type { HeygenToday } from "@/lib/podcast/v3/readiness";
export type WizardVoice = { voiceId: string; name: string; available: boolean; note: string | null; kind: "sintetica" | "clonada"; previewUrl?: string | null; gender?: string | null };
export type WizardAvatar = { id: string; name: string; photoUrl?: string | null };
type LipSeg = { start: number; end: number; shot: string; speaker: "A" | "B" | null; lips: { A: string; B: string } };
type Estimate = { lines: { concept: string; detail: string; usd: number; provider: string }[]; totalUsd: number; assumptions: string[]; turns: number; mood: string; shots: Record<string, number>; overBudget: boolean; byProvider?: Record<string, number>; lipTimeline?: LipSeg[]; coverage?: Record<string, boolean>; turnList?: { id: string; speaker: "A" | "B"; kind: string; text: string }[];
  /** Duración que da el guion frente a la pedida (incidente 8f05fc37); en un episodio largo muy corto, hay que aceptarla. */
  duration?: { needsAcceptance: boolean; short: boolean; message: string | null; estimatedMinutes: number; targetMinutes: number };
  /** Avatar del plan exacto: clips (llamadas a HeyGen), segundos facturables y visibles, límite y lo que HeyGen admite hoy. */
  avatar?: { clips: number; billableSeconds: number; visibleSeconds: number; usd: number; capSeconds: number | null; heygen: HeygenToday | null; shortfall: string | null } };
type Status = { episode: { id?: string; title?: string; status: string; progress: unknown; updated_at?: string | null; error: string | null; cost_usd: number | null; output?: "audio" | "video"; audio_path?: string | null }; activity?: LedgerActivity | null; video_url: string | null; audio_url: string | null };
/** Anfitrión del catálogo con lo que la página necesita: tarjeta (foto, muestra de voz) y recorte para la vista previa. */
export type WizardHost = HostCard & { cutout: PreviewHost };

const USD = (n: number) => `USD ${n.toFixed(2)}`;
const MODE_HELP: Record<Modality, string> = {
  audio: "Una o dos voces, música opcional y exportación a MP3 o WAV. No se genera video (el más barato).",
  visual: "Una o dos voces con imágenes relacionadas, transiciones y música. Se entrega un MP4 y el audio por separado.",
  avatar: "Un presentador virtual (tu avatar) aparece hablando en tramos cortos, alternado con imágenes o clips de apoyo.",
  dialogo: "Dos participantes conversan (anfitrión e invitado), cada uno con su avatar y su voz: plano general de los dos y primeros planos.",
};
const SHOT_LABEL: Record<string, string> = { avatar_a: "Primer plano A", avatar_b: "Primer plano B", two_shot: "Plano general (los dos)", over_shoulder: "Sobre el hombro", imagen: "Imagen", recreacion: "Recreación", archivo: "Archivo", transicion: "Transición", titulo: "Título", estudio_quieto: "Anfitriones en el estudio (plano fijo)" };
const KIND_LABEL: Record<string, string> = { pregunta: "pregunta", respuesta: "respuesta", comentario: "comentario", reaccion: "reacción", desacuerdo: "desacuerdo", transicion: "transición", apertura: "apertura", cierre: "cierre", narracion: "narración" };

export function PodcastWizard({ voices, avatars, v2Enabled, v3Enabled, generationEnabled = v3Enabled, providers = [], previewNotice = null, hosts = [], heygen = null, scriptRates = null }: { voices: WizardVoice[]; avatars: WizardAvatar[]; v2Enabled: boolean; v3Enabled: boolean; generationEnabled?: boolean; providers?: VisualProvider[]; previewNotice?: string | null; hosts?: WizardHost[]; heygen?: HeygenToday | null; scriptRates?: ScriptRates | null }) {
  const router = useRouter();
  const [raw, setRawState] = useState<WizardDraft>(defaultDraft);
  // Cualquier cambio del borrador mantiene el guion al día con los nombres de los participantes (syncScriptNames).
  // Y si cambian los presentadores (participantes), queda la marca hostsChosen: los presentadores por defecto de la cuenta
  // (withPreferredHosts) solo aplican a un borrador sin tocar y nunca vuelven a pisar lo que la persona eligió.
  const setRaw = (u: WizardDraft | ((x: WizardDraft) => WizardDraft)) => setRawState((x) => markHostsChosen(x, syncScriptNames(x, typeof u === "function" ? u(x) : u)));
  const [loaded, setLoaded] = useState(false);
  // El tipo de voz se deriva del catálogo en el render: un efecto con setState rompe el lint del repo
  // (react-hooks/set-state-in-effect) y un catálogo vacío no debe reescribir un clon ya guardado.
  // El episodio del borrador queda ligado a su configuración (bindEpisode): otra configuración crea otro episodio.
  // Rediseño 4 pasos: reparto automático avatar/imágenes y voz por defecto (visibles y cambiables; nunca pisan una elección).
  const settle = (x: WizardDraft) => (loaded ? bindEpisode(withVoiceKinds(withDefaultVoices(withAutoSplit(x), voices), voices)) : x);
  const d = useMemo(() => settle(raw), [loaded, raw, voices]); // eslint-disable-line react-hooks/exhaustive-deps
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [scriptProgress, setScriptProgress] = useState<ScriptProgress | null>(null);
  /** Generación de guion en curso: cancelarla («Empezar de nuevo») impide que su respuesta tardía toque el borrador nuevo. */
  const scriptRun = useRef<{ id: number; ctl: AbortController } | null>(null);
  const scriptSeq = useRef(0);
  /** Borrador retomado al entrar (si tenía trabajo): se avisa con claridad y se ofrece empezar uno nuevo sin borrarlo. */
  const [resumed, setResumed] = useState<{ label: string; minutes: number } | null>(null);
  const [recoverable, setRecoverable] = useState(false);
  // Una estimación solo vale para los avatares, la duración y el guion con que se calculó: si cambian, se vuelve a calcular.
  const estimateInputs = `${d.avatarMinutes}|${d.avatarFrequency}|${d.avatarMaxSeconds}|${d.minutes}|${d.script.length}|${d.mode}|${d.count}`;
  const [estimateState, setEstimateState] = useState<{ key: string; value: Estimate } | null>(null);
  const estimate = estimateState && estimateState.key === estimateInputs ? estimateState.value : null;
  const setEstimate = (e: Estimate | null) => setEstimateState(e ? { key: estimateInputs, value: e } : null);
  // Aceptación explícita de la duración real (episodio largo cuyo guion no alcanza lo pedido). Se reinicia con cada estimación.
  const [acceptDuration, setAcceptDuration] = useState(false);
  const mustAcceptDuration = !!estimate?.duration?.needsAcceptance;
  const [status, setStatus] = useState<Status | null>(null);
  const [statusError, setStatusError] = useState<string | null>(null);
  const poll = useRef<ReturnType<typeof setInterval> | null>(null);
  const ownerRef = useRef<string | null>(null);
  // Borrador persistente: volver atrás o recargar no pierde nada.
  // Hidratación desde localStorage (solo existe en el cliente): un único setState al montar.
  // Aislamiento por cuenta (mismo navegador, otra sesión): el borrador activo de OTRA cuenta no se muestra ni se borra; se
  // aparca con su dueño y solo esa cuenta lo ve en «Recuperar». Sin cuenta legible (sin red), se comporta como antes.
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      const owner = await currentOwner();
      if (cancelled) return;
      ownerRef.current = owner;
      let raw: string | null = null;
      try {
        raw = localStorage.getItem(WIZARD_STORAGE_KEY);
        const other = draftOwner(raw);
        if (owner && other && other !== owner) { parkDraft(localStorage, raw); localStorage.removeItem(WIZARD_STORAGE_KEY); raw = null; }
      } catch { raw = null; }
      // Presentadores por defecto de la cuenta (Hans + Valeria) solo en un borrador sin tocar; uno viejo con Víctor y sin trabajo no los pisa.
      const draft = withPreferredHosts(loadDraft(raw), { avatars, voices, hosts });
      setRawState(draft); setLoaded(true); setResumed(resumedDraft(draft)); setRecoverable(hasParkedSafe(owner));
    })();
    return () => { cancelled = true; };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps -- solo al montar: avatars/voices/hosts son props fijas del servidor
  /** El borrador serializado con su dueño (para el aislamiento por cuenta). */
  const ownedRaw = (x: WizardDraft) => JSON.stringify(ownerRef.current ? { ...x, ownerId: ownerRef.current } : x);
  useEffect(() => { if (loaded) localStorage.setItem(WIZARD_STORAGE_KEY, ownedRaw(d)); }, [d, loaded]);
  const set = (patch: Partial<WizardDraft>) => setRaw((x) => ({ ...settle(x), ...patch }));
  const setP = (i: 0 | 1, patch: Partial<WizardDraft["participants"][0]>) => setRaw((x) => { const ps = [...x.participants] as WizardDraft["participants"]; ps[i] = { ...ps[i], ...patch }; return { ...x, participants: ps }; });
  const unavailable = voices.filter((v) => !v.available).map((v) => v.voiceId);
  const screen = screenOf(d.step);
  const on = (section: number) => SCREEN_SECTIONS[screen].includes(section);
  const errs = screenErrors(d, screen, { unavailableVoices: unavailable, providers });
  const studio = v3Enabled; // sin estudio, «Solo audio» usa el flujo actual (Podcast 2.x) y los modos con avatar quedan en espera
  const modeBlocked = !generationEnabled && d.mode !== null && (studio || d.modality !== "audio");
  /** La conversación ya está lista para estimar (narración: siempre; conversación: guion válido según el contrato). */
  const scriptReady = scriptReadyForEstimate(d, { unavailableVoices: unavailable, providers });
  const scriptCost = d.mode === "dialogo" && scriptRates ? aiScriptCost(d.minutes, scriptRates) : null;

  async function api(url: string, body?: unknown) {
    const res = await fetch(url, body === undefined ? undefined : { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    const out = await safeParseJsonResponse<Record<string, unknown>>(res);
    if (!out.ok) throw Object.assign(new Error(apiErrorMessage(out.status, out.error)), { status: out.status });
    return out.data;
  }
  /** Candado SÍNCRONO (doble clic en «Generar»): `busy` es estado de React y dos clics en el mismo render lo ven en false. */
  const inFlight = useRef(false);
  async function run(fn: () => Promise<void>) { if (busy || inFlight.current) return; inFlight.current = true; setBusy(true); setError(null); try { await fn(); } catch (e) { setError(classifyClientFetchError(e)); } finally { inFlight.current = false; setBusy(false); } }
  // Navegación por pantallas (Participantes · Contenido · Estilo · Producir); errores de toda la pantalla, en español.
  const go = (to: number) => { setError(null); set({ step: screenStart(to) }); };
  const next = () => { if (errs.length) { setError(errs.slice(0, 3).join(" ")); return; } if (screen + 1 === SCREENS.length - 1 && scriptReady) void loadEstimate(); go(screen + 1); };

  async function loadEstimate() {
    await run(async () => { const r = await api("/api/podcast/v3", { action: "estimate", spec: draftToSpec(withVoiceKinds(d, voices)) }); setEstimate(r.estimate as Estimate); setAcceptDuration(false); });
  }
  /** Parámetros del guion con IA: si cambian, un trabajo guardado ya no se continúa (el servidor empieza otro). */
  const scriptAsk = () => ({ topic: d.topic, hostName: d.participants[0].name, guestName: d.participants[1].name, guestRole: d.participants[1].role, hostPersonality: d.participants[0].personality, guestPersonality: d.participants[1].personality, minutes: d.minutes });
  /**
   * Conversación con IA por bloques (P0 2026-11-01): escaleta + un bloque de ~10 min por petición, con progreso real.
   * runScriptGeneration distingue los errores, reintenta lo transitorio con el MISMO estado (sin cobrar dos veces) y espera
   * si el paso sigue en curso. Cada generación tiene un número: si se cancela («Empezar de nuevo»), nada de lo que llegue
   * después escribe en el borrador. Nunca se sustituye por la plantilla: esa solo se usa si se elige expresamente.
   */
  async function generateScript(fresh = false) {
    if (busy) return;
    // Un trabajo a medias de OTRA configuración nunca se sustituye por uno nuevo sin elegirlo (Grok, CORRECCION-2,
    // defecto 4): el botón no se muestra y el aviso «trabajo-distinto» ofrece volver a esa configuración o empezar otro.
    if (staleJob(d.scriptJob, scriptAsk()) && !fresh) return;
    const ctl = new AbortController(), id = ++scriptSeq.current;
    scriptRun.current = { id, ctl };
    const live = () => scriptSeq.current === id && !ctl.signal.aborted;
    let initial: unknown = d.scriptJob ?? null;
    if (fresh && initial) {
      // «Empezar otro guion»: el borrador con el trabajo anterior y sus bloques pagados se aparca (recuperable) ANTES.
      try { if (parkDraft(localStorage, ownedRaw(d))) setRecoverable(true); } catch { /* sin almacenamiento: se sigue igual */ }
      initial = null;
    }
    setBusy(true); setError(null); setResumed(null);
    try {
      const r = await runScriptGeneration(scriptAsk(), initial, {
        fetchImpl: (input, init) => fetch(input, init), sleep: (ms) => new Promise((res) => setTimeout(res, ms)), signal: ctl.signal,
        onState: (st) => { if (live()) set({ scriptJob: st }); },
        onProgress: (p) => { if (live()) setScriptProgress((prev) => (p?.waiting && prev ? { ...prev, waiting: p.waiting } : p)); },
      });
      if (!live()) return;
      if (r.kind === "done") {
        // El texto que ya había en el cuadro «Guion» (p. ej. 5,9 min de una plantilla o pegado) no se pierde al llegar el
        // guion largo: el borrador con ese texto queda aparcado y se recupera con «Recuperar el borrador anterior».
        const prev = d.script.trim();
        if (prev && prev !== r.script.trim()) { try { if (parkDraft(localStorage, ownedRaw({ ...d, scriptJob: null }))) setRecoverable(true); } catch { /* sin almacenamiento */ } }
        set({ script: r.script, scriptJob: null, dialogue: r.dialogue ?? null }); setNote(r.note);
      }
      else if (r.reason !== "cancelado") setError(r.message);
    } finally {
      if (scriptSeq.current === id) { scriptRun.current = null; setBusy(false); setScriptProgress(null); }
    }
  }
  /**
   * «Empezar de nuevo»: cancela la generación en curso, aparca el borrador actual (si tenía trabajo) en la clave de
   * recuperación y abre uno vacío con identidad nueva (sin scriptJob). No borra episodios ni trabajos pagados.
   */
  function startOver() {
    scriptRun.current?.ctl.abort(); scriptSeq.current++; scriptRun.current = null;
    try {
      // Mismo formato de lista que la entrada «Personalizado» (#269): { v: 1, items: [...] }, el más reciente primero.
      if (parkDraft(localStorage, localStorage.getItem(WIZARD_STORAGE_KEY))) setRecoverable(true);
      localStorage.removeItem(WIZARD_STORAGE_KEY);
    } catch { /* almacenamiento no disponible: el borrador en memoria se reinicia igual */ }
    setRawState(withPreferredHosts(defaultDraft(), { avatars, voices, hosts })); setEstimate(null); setStatus(null); setNote(null); setError(null); setScriptProgress(null); setResumed(null); setBusy(false);
    router.refresh();
  }
  /** Recupera el borrador aparcado más reciente (explícito); el actual, si tenía trabajo, queda aparcado en su lugar. */
  function recoverPrevious() {
    let raw: string | null = null;
    try { raw = takeParked(localStorage, localStorage.getItem(WIZARD_STORAGE_KEY), undefined, ownerRef.current); } catch { raw = null; }
    if (!raw) { setRecoverable(false); return; }
    scriptRun.current?.ctl.abort(); scriptSeq.current++; scriptRun.current = null;
    setRecoverable(hasParkedSafe(ownerRef.current));
    const draft = loadDraft(raw);
    setRawState(draft); setEstimate(null); setStatus(null); setNote(null); setError(null); setScriptProgress(null); setBusy(false);
    setResumed(resumedDraft(draft));
  }
  /** «Volver a esa configuración»: el tema, la duración y los participantes del trabajo a medias vuelven al borrador. */
  function restoreJobConfig() {
    const patch = jobConfigPatch(d, d.scriptJob);
    if (patch) { set(patch); setError(null); }
  }
  /** Plantilla breve gratuita (unos 5 min), solo por elección expresa: su nota dice cuánto dura de verdad. */
  async function applyTemplate() {
    await run(async () => {
      const r = await api("/api/podcast/v3", { action: "script", ...scriptAsk() });
      set({ script: String(r.script), scriptJob: null, dialogue: parseDialogue(r.dialogue) }); setNote(`Conversación creada con la plantilla breve (sin IA, sin costo).${r.note ? " " + r.note : ""}`);
    });
  }
  async function uploadPhoto(i: 0 | 1, file: File) {
    await run(async () => {
      const t = await api("/api/podcast/v3", { action: "photo-ticket", mime: file.type, size: file.size });
      const { error: e } = await createClient().storage.from("videos").uploadToSignedUrl(String(t.path), String(t.token), file, { contentType: file.type });
      if (e) throw new Error("No se pudo subir la foto.");
      setP(i, { avatar: { kind: "foto", photo_path: String(t.path), consent: false, consent_at: null } });
    });
  }
  async function authorizeAndGenerate() {
    if (d.mode === "dialogo" && !scriptReady) { setError("Completa o recupera la conversación pendiente antes de autorizar la producción."); return; }
    if (!d.authorized) { setError("Marca la casilla para autorizar el cargo."); return; }
    // Producir es la última pantalla (sin «Siguiente»): sus límites (tope por episodio) se comprueban al generar.
    const blockers = screenErrors(d, SCREENS.length - 1, { unavailableVoices: unavailable, providers });
    if (blockers.length) { setError(blockers[0]); return; }
    await run(async () => {
      if (!generationEnabled && !studio && d.modality === "audio") {
        const r = await api("/api/podcast", draftToV2(withVoiceKinds(d, voices), v2Enabled));
        localStorage.removeItem(WIZARD_STORAGE_KEY);
        setRawState(defaultDraft());
        router.push(`/dashboard/podcast/${String(r.id)}`);
        return;
      }
      // El borrador creado se guarda aparte: el paso de progreso solo aparece cuando la autorización quedó registrada.
      if (mustAcceptDuration && !acceptDuration) { setError(estimate?.duration?.message ?? "Acepta la duración real del episodio para continuar."); return; }
      // Clave de idempotencia del borrador: un doble clic o un reintento tras perder la conexión recibe el MISMO borrador.
      const createKey = d.createKey ?? crypto.randomUUID();
      if (!d.createKey) set({ createKey });
      const created = d.draftId ? { id: d.draftId } : await api("/api/podcast/v3", { action: "create", idempotencyKey: createIdempotencyKey(d, createKey), spec: draftToSpec(withVoiceKinds(d, voices)), ...(mustAcceptDuration ? { acceptDuration: true } : {}) });
      set({ draftId: String(created.id), boundSpec: specKey(d) });
      const r = await api(`/api/podcast/v3/${String(created.id)}`, { confirm: true, authorizedUsd: d.budgetUsd });
      if (r.note) setNote(String(r.note));
      set({ step: STEP.generacion, episodeId: String(created.id) });
    });
  }
  // Tras recargar en Presupuesto/Vista previa, la estimación (gratis, sin red de pago) se recalcula sola.
  // Al terminar de escribir la conversación (paso 4) la estimación se calcula sola con el guion nuevo.
  useEffect(() => { if (loaded && screen === SCREENS.length - 1 && !d.episodeId && !estimate && !busy && scriptReady) void loadEstimate(); }, [loaded, d.step, d.script, busy]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!d.episodeId || screen !== SCREENS.length - 1) return;
    // Un episodio que la API ya no devuelve (borrado, de otra cuenta, 404) no se espera para siempre: el borrador lo suelta
    // y vuelve a «Producir» con un aviso. Antes, el átomo quedaba «cargando» sin salida y cada reingreso repetía lo mismo
    // (reporte de Hans, 2026-10-31). Otros fallos se reintentan, pero tras ~20 s se avisa a la vista.
    let misses = 0;
    const tick = async () => {
      try {
        const s = (await api(`/api/podcast/v3/${d.episodeId}`)) as unknown as Status; misses = 0; setStatusError(null); setStatus(s);
        if (s.episode.status === "ready" || s.episode.status === "failed") { if (poll.current) clearInterval(poll.current); }
      } catch (e) {
        const code = (e as { status?: number }).status;
        if (code === 404 || code === 403) {
          if (poll.current) clearInterval(poll.current);
          setStatus(null); setStatusError(null);
          setNote("No encontramos ese episodio en tu cuenta (no se cobró nada nuevo). Revisa «Tus episodios» o prepara uno nuevo con esta configuración.");
          setRaw((x) => ({ ...releaseEpisode(x), step: STEP.presupuesto }));
          return;
        }
        if (++misses >= 5) setStatusError("No pudimos consultar el avance del episodio. Seguimos intentándolo; el episodio no se pierde y aparecerá en «Tus episodios».");
      }
    };
    void tick(); poll.current = setInterval(tick, 4000);
    return () => { if (poll.current) clearInterval(poll.current); };
  }, [d.episodeId, screen]);

  const input = "block w-full min-w-0 max-w-full rounded border border-border-strong bg-surface-raised px-3 py-2 text-base sm:text-sm";
  const choice = (on: boolean) => `rounded-lg border p-3 text-left text-sm ${on ? "border-accent bg-surface" : "border-border"}`;
  const active = d.participants.slice(0, d.count);
  const tag = (i: number) => (i === 0 ? "A" : "B");
  const started = !!d.episodeId;
  // Solo cuenta el estado del episodio de ESTE borrador (una respuesta de otro episodio nunca se muestra).
  const cur = status && d.episodeId && status.episode.id === d.episodeId ? status : null;
  // Borrador antiguo que sigue en «Generación» con un episodio de otro título: no se muestra su avance como si fuera este.
  const foreign = !!cur && !!cur.episode.title && cur.episode.title !== d.title.trim();
  const previewHost = (i: 0 | 1): PreviewHost => hosts.find((h) => h.id === d.participants[i].host)?.cutout ?? null;
  return (
    <Card className="mt-4 min-w-0 max-w-full p-3 sm:p-4" data-testid="podcast-wizard" data-hydrated={loaded ? "1" : "0"} aria-busy={!loaded}>
      {previewNotice && <p className="mb-2 rounded bg-surface p-2 text-xs text-ink-muted" data-testid="preview-notice">{previewNotice}</p>}
      <ol className="flex min-w-0 max-w-full gap-1 overflow-x-auto pb-1 text-xs" aria-label="Pasos">
        {SCREENS.map((s, i) => (
          <li key={s} className="shrink-0"><button type="button" onClick={() => i <= screen && !(started && busy) && go(i)} disabled={i > screen} aria-current={i === screen ? "step" : undefined}
            className={`rounded px-2 py-1 ${i === screen ? "bg-accent text-accent-ink" : i < screen ? "bg-surface text-ink" : "text-ink-muted"}`}>{i + 1}. {s}</button></li>
        ))}
      </ol>
      <h2 className="mt-3 text-lg font-semibold text-ink" data-testid="wizard-step-title">Paso {screen + 1} de {SCREENS.length}: {SCREENS[screen]}</h2>
      {loaded && <p className="text-xs text-ink-muted" data-testid="wizard-autosave">Tu borrador se guarda automáticamente en este navegador.</p>}

      {on(STEP.tema) && (
        <div className="mt-3 grid gap-3 text-sm" data-testid="paso-contenido">
          <label className="font-medium text-ink">Título<input aria-label="Título del episodio" value={d.title} maxLength={200} onChange={(e) => set({ title: e.target.value })} className={`${input} mt-1 font-normal`} placeholder="Por ejemplo: Las 5 razas alienígenas más mencionadas" /></label>
          <label className="font-medium text-ink">¿Cuál es tu idea?<textarea aria-label="Tema" value={d.topic} maxLength={2000} rows={3} onChange={(e) => set({ topic: e.target.value })} className={`${input} mt-1 font-normal`} placeholder="Cuéntala en una o dos frases. Atomivid escribe la conversación por ti." /></label>
          <div className="grid gap-3 sm:grid-cols-2">
            <label>Duración: <b>{d.minutes} min</b><input aria-label="Duración en minutos" type="range" min={1} max={60} value={d.minutes} onChange={(e) => set({ minutes: Number(e.target.value) })} className="mt-2 w-full" /></label>
            <label>Idioma<select aria-label="Idioma" value={d.language} onChange={(e) => set({ language: e.target.value as "es" | "en" })} className={`${input} mt-1`}><option value="es">Español</option><option value="en">Inglés</option></select></label>
          </div>
        </div>
      )}

      {on(STEP.modalidad) && (
        <div className="mt-4 grid gap-2 sm:grid-cols-2" role="radiogroup" aria-label="Modalidad">
          <h3 className="text-sm font-semibold text-ink sm:col-span-2">¿Cómo lo quieres?</h3>
          {MODALITIES.map((m) => (
            <button key={m} type="button" role="radio" aria-checked={d.modality === m} className={choice(d.modality === m)} data-testid={`modalidad-${m}`}
              onClick={() => set({ modality: m, mode: modalityToMode(m), count: m === "dialogo" ? 2 : m === "avatar" ? 1 : d.count })}>
              <span className="font-medium text-ink">{MODALITY_LABEL[m]}</span><br /><span className="text-ink-muted">{MODE_HELP[m]}</span>
              {!studio && m !== "audio" && <span className="mt-1 block text-xs text-danger">Disponible cuando se active el estudio (pendiente de autorización).</span>}
            </button>
          ))}
        </div>
      )}

      {on(STEP.tema) && !!d.modality && (
        <div className="mt-3 grid gap-2 text-sm">
          {d.mode === "dialogo" ? (<>
            {!d.script.trim() && <p className="rounded-lg bg-surface p-3 text-xs text-ink" data-testid="ia-escribe">✨ No tienes que escribir el guion: en el paso 4 Atomivid escribe la conversación con IA, con los nombres de tus presentadores y <b>después de mostrarte su costo</b>.</p>}
            <details className="rounded border border-border p-2" data-testid="guion-propio">
              <summary className="cursor-pointer text-ink-muted">Ya tengo mi guion (opcional)</summary>
              <div className="mt-2 grid gap-2">
          {d.mode === "dialogo" && !busy && d.topic.trim().length >= 3 && briefTemplateAllowed(d.minutes) && <button type="button" className="justify-self-start text-xs text-ink-muted underline" onClick={applyTemplate} data-testid="usar-plantilla">Usar la plantilla breve (unos 5 min, sin IA)</button>}
                <label>Guion (una línea por turno: «Nombre: texto»)<textarea aria-label="Guion" value={d.script} rows={8} onChange={(e) => set({ script: e.target.value })} className={input} /></label>
  <p className="text-xs text-ink-muted">{d.script.trim().length.toLocaleString("es-MX")} caracteres · ~{estimateMinutes(d.script).toFixed(1)} min de episodio (objetivo {d.minutes} min){durationFit(d.script, d.minutes) === "corto" ? " · más corto que la duración elegida" : durationFit(d.script, d.minutes) === "largo" ? " · más largo que la duración elegida: acórtalo" : ""}</p>
          {shortScriptNotice(d.script, d.minutes) && <p className="rounded border border-border p-2 text-xs text-ink" data-testid="aviso-guion-corto">{shortScriptNotice(d.script, d.minutes)}</p>}
              </div>
            </details>
          </>) : (<>
            <label>Texto del episodio (un párrafo por idea)<textarea aria-label="Guion" value={d.script} rows={8} onChange={(e) => set({ script: e.target.value })} className={input} /></label>
  <p className="text-xs text-ink-muted">{d.script.trim().length.toLocaleString("es-MX")} caracteres · ~{estimateMinutes(d.script).toFixed(1)} min de episodio (objetivo {d.minutes} min){durationFit(d.script, d.minutes) === "corto" ? " · más corto que la duración elegida" : durationFit(d.script, d.minutes) === "largo" ? " · más largo que la duración elegida: acórtalo" : ""}</p>
          {shortScriptNotice(d.script, d.minutes) && <p className="rounded border border-border p-2 text-xs text-ink" data-testid="aviso-guion-corto">{shortScriptNotice(d.script, d.minutes)}</p>}
          </>)}
        </div>
      )}

      {on(STEP.participantes) && !!d.modality && (
        <div className="mt-3 grid gap-3 text-sm">
          <h3 className="text-sm font-semibold text-ink">Quién participa</h3>
          {d.modality && (
            <div className="flex flex-wrap gap-4" role="radiogroup" aria-label="Formato" data-testid="formato-personas">
              {d.modality === "audio" || d.modality === "visual" ? (<>
                <label><input type="radio" checked={d.count === 1} onChange={() => setRaw((x) => withFormat(settle(x), 1))} /> Una voz</label>
                <label><input type="radio" checked={d.count === 2} onChange={() => setRaw((x) => withFormat(settle(x), 2))} /> Dos voces que se alternan</label>
              </>) : (<>
                <label><input type="radio" checked={d.count === 1} onChange={() => setRaw((x) => withFormat(settle(x), 1))} /> 1 persona (presentador)</label>
                <label><input type="radio" checked={d.count === 2} onChange={() => setRaw((x) => withFormat(settle(x), 2))} /> 2 personas (conversación)</label>
              </>)}
            </div>
          )}
          {active.map((p, i) => (<div key={i} className="grid min-w-0 gap-2">
            {/* Tarjeta compacta: con presentador ya elegido, los catálogos quedan plegados («Cambiar»); así no se repiten abiertos. */}
            <details className="rounded-lg border border-border p-2" data-testid={`presentador-${tag(i)}`} open={(!p.host && p.avatar.kind === "ninguno" && (d.mode !== "narracion" || !p.voice_id)) || undefined}>
              <summary className="cursor-pointer text-ink"><b>{d.count === 2 ? `Presentador ${tag(i)}: ` : "Presentador: "}{p.name}</b> <span className="text-xs text-ink-muted">· {d.mode === "narracion" ? (p.host ? "voz del catálogo" : "voz propia") : avatarSummary(p, avatars)} · Cambiar</span></summary>
              <div className="mt-2 grid min-w-0 gap-2">
            {studio && !!d.mode && d.mode !== "narracion" && (
              <SavedAvatarPicker label={`Tus avatares guardados · ${i === 0 ? (d.mode === "dialogo" ? "anfitrión (A)" : "presentador") : "invitado (B)"}`} who={tag(i)}
                avatars={avatars} selected={!p.host && p.avatar.kind === "existente" ? p.avatar.avatar_id : null}
                disabledIds={active.filter((_, j) => j !== i).map((x) => (x.avatar.kind === "existente" ? x.avatar.avatar_id : "")).filter(Boolean)}
                onSelect={(a) => setRaw((x) => { const ps = [...x.participants] as WizardDraft["participants"]; ps[i] = withSavedAvatar(ps[i], a, i as 0 | 1, ps[i === 0 ? 1 : 0].name); return { ...x, participants: ps }; })} />
            )}
            {studio && hosts.length > 0 && (
              <HostPicker label={d.mode !== "narracion" && avatars.length ? "O un presentador del catálogo de Atomivid" : (i === 0 ? (d.mode === "dialogo" ? "Participante A: elige presentador" : "Elige presentador") : "Participante B: elige presentador")} hosts={hosts} selected={p.host ?? null}
                disabledIds={active.filter((_, j) => j !== i).map((x) => x.host).filter((x): x is NonNullable<typeof x> => !!x)}
                onSelect={(id) => setRaw((x) => { const ps = [...x.participants] as WizardDraft["participants"]; ps[i] = withHost(ps[i], id as NonNullable<WizardDraft["participants"][0]["host"]>); return { ...x, participants: ps }; })}
                onCustom={() => setRaw((x) => { const ps = [...x.participants] as WizardDraft["participants"]; ps[i] = withoutHost(ps[i]); return { ...x, participants: ps }; })} />
            )}
              </div>
            </details>
            {p.host ? <p className="text-xs text-ink-muted" data-testid={`anfitrion-elegido-${tag(i)}`}>{p.name}: rostro, voz y estilo del catálogo (personaje virtual de Atomicvid).</p> : (
            <fieldset className="grid gap-2 rounded border border-border p-2">
              <legend className="px-1">{i === 0 ? (d.mode === "dialogo" ? "Participante A (anfitrión)" : "Participante principal") : "Participante B (invitado o segunda voz)"}</legend>
              <label>Nombre<input aria-label={`Nombre ${tag(i)}`} value={p.name} maxLength={60} onChange={(e) => setP(i as 0 | 1, { name: e.target.value })} className={input} /></label>
              <details><summary className="cursor-pointer text-xs text-ink-muted">Rol, estilo y personalidad (opcional)</summary><div className="mt-2 grid gap-2">
              <label>Rol<input aria-label={`Rol ${tag(i)}`} value={p.role} maxLength={120} onChange={(e) => setP(i as 0 | 1, { role: e.target.value })} className={input} placeholder={i === 0 ? "Anfitrión" : "Experta invitada"} /></label>
              <label>Género / estilo de voz<select aria-label={`Género ${tag(i)}`} value={p.gender} onChange={(e) => setP(i as 0 | 1, { gender: e.target.value as WizardDraft["participants"][0]["gender"] })} className={input}><option value="neutro">Neutro</option><option value="femenino">Femenino</option><option value="masculino">Masculino</option></select></label>
              <label>Estilo<input aria-label={`Estilo ${tag(i)}`} value={p.style} maxLength={80} onChange={(e) => setP(i as 0 | 1, { style: e.target.value })} className={input} placeholder="Cálido, pausado" /></label>
              <label>Personalidad<input aria-label={`Personalidad ${tag(i)}`} value={p.personality} maxLength={160} onChange={(e) => setP(i as 0 | 1, { personality: e.target.value })} className={input} placeholder={i === 0 ? "Curioso, hace preguntas" : "Escéptica, discrepa con datos"} /></label>
              </div></details>
            </fieldset>)}
          </div>))}
        </div>
      )}

      {on(STEP.voces) && !!d.modality && (
        <div className="mt-3 grid min-w-0 gap-3 text-sm">
          <h3 className="text-sm font-semibold text-ink">Voces</h3>
          {active.map((p, i) => p.host ? (
            <p key={i} className="text-ink" data-testid={`voz-incluida-${tag(i)}`}>Voz de {p.name}: <b>{hosts.find((h) => h.id === p.host)?.voiceName ?? "del anfitrión"}</b> (incluida con el presentador).</p>
          ) : (() => { const cur = voices.find((v) => v.voiceId === p.voice_id); return (
            <div key={i} className="grid min-w-0 gap-1 rounded-lg border border-border p-2" data-testid={`voz-tarjeta-${tag(i)}`}>
              <p className="text-ink">Voz de {p.name}: <b>{cur?.name ?? "sin elegir"}</b>{cur?.note ? <span className="text-xs text-ink-muted"> · {cur.note}</span> : null}</p>
              {cur?.previewUrl ? <audio src={cur.previewUrl} controls preload="none" className="w-full max-w-full" aria-label={`Muestra de la voz ${cur.name}`} /> : cur ? <p className="text-xs text-ink-muted">Esta voz no tiene muestra disponible.</p> : null}
              <details><summary className="cursor-pointer text-xs text-ink-muted">Cambiar voz</summary>
                <select aria-label={`Voz ${tag(i)}`} value={p.voice_id} onChange={(e) => { const voice_id = e.target.value; setP(i as 0 | 1, { voice_id, voice_kind: voiceKindFor(voice_id, voices) }); }} className={`${input} mt-1`}>
                  <option value="">Elige una voz…</option>
                  {voices.map((v) => <option key={v.voiceId} value={v.voiceId} disabled={!v.available}>{v.name}{v.note ? ` — ${v.note}` : ""}</option>)}
                </select>
              </details>
            </div>); })())}
          {voices.some((v) => !v.available) && <p className="text-xs text-ink-muted">Las voces marcadas «No disponible» no se pueden usar y nunca se reemplazan por otra.</p>}
        </div>
      )}

      {on(STEP.avatares) && !!d.modality && (
        <div className="mt-3 grid min-w-0 gap-3 text-sm">
          <h3 className="sr-only">Avatares</h3>
          {d.mode === "narracion" ? <p className="text-ink-muted" data-testid="avatares-no-aplica">{d.modality === "audio" ? "Solo audio" : "Narración con imágenes"}: no se usan avatares. Puedes seguir.</p> : active.map((p, i) => p.host ? (
            <p key={i} className="sr-only" data-testid={`avatar-incluido-${tag(i)}`}>Avatar de {p.name}: el del catálogo (ya preparado).</p>
          ) : (
            <details key={i} className="rounded border border-border p-2" data-testid={`avatar-avanzado-${tag(i)}`} open={p.avatar.kind === "foto" || p.avatar.kind === "ninguno" || undefined}>
              <summary className="cursor-pointer text-ink-muted">Avatar de {p.name}: {avatarSummary(p, avatars)}{p.avatar.kind === "ninguno" ? " — elige uno arriba o créalo desde una foto" : ""}</summary>
              {p.avatar.kind !== "foto" && <button type="button" className="mt-2 text-xs underline" data-testid={`avatar-foto-${tag(i)}`} onClick={() => setP(i as 0 | 1, { avatar: { kind: "foto", photo_path: "", consent: false, consent_at: null } })}>Crear un avatar nuevo desde una foto</button>}
              {p.avatar.kind === "foto" && (
                <div className="mt-2 grid gap-1">
                  <input aria-label={`Foto ${tag(i)}`} type="file" accept="image/jpeg,image/png" className="mt-1 block w-full min-w-0 max-w-full" onChange={(e) => e.target.files?.[0] && uploadPhoto(i as 0 | 1, e.target.files[0])} />
                  {p.avatar.photo_path && <span className="text-xs text-ink-muted">Foto subida.</span>}
                  <label className="text-xs"><input type="checkbox" aria-label={`Consentimiento ${tag(i)}`} checked={p.avatar.consent} onChange={(e) => setP(i as 0 | 1, { avatar: { ...(p.avatar as Extract<typeof p.avatar, { kind: "foto" }>), consent: e.target.checked, consent_at: e.target.checked ? new Date().toISOString() : null } })} /> {CONSENT_TEXT}</label>
                </div>
              )}
            </details>
          ))}
        </div>
      )}

      {on(STEP.visuales) && (
        <div className="mt-3 grid min-w-0 gap-3 text-sm">
          <h3 className="text-sm font-semibold text-ink">Estudio e imágenes</h3>
          {d.modality !== "audio" && (() => { const sp = durationSplit(d); return (
            <div className="grid gap-2 rounded-lg border border-border p-3" data-testid="reparto-duracion">
              <p className="font-medium text-ink">Duración total: {sp.total} min{sp.avatar > 0 ? <> = <b>{sp.avatar} min con avatar</b> + <b>{sp.visual} min de imágenes</b></> : <> de imágenes cinematográficas</>}</p>
              {sp.avatar > 0 && <div className="flex h-2 overflow-hidden rounded bg-surface" aria-hidden><div className="bg-accent" style={{ width: `${(sp.avatar / sp.total) * 100}%` }} /></div>}
              {d.mode !== "narracion" && <p className="text-xs text-ink-muted">{d.avatarMinutesAuto === true ? "Repartido automáticamente (el avatar es lo más caro: ~1/6 del episodio rinde mejor por dólar)." : "Reparto ajustado a mano."}{d.avatarMinutesAuto !== true && <> <button type="button" className="underline" data-testid="reparto-auto" onClick={() => set({ avatarMinutesAuto: true, avatarMinutes: autoAvatarMinutes(d.minutes, d.mode) })}>Volver al reparto automático</button></>}</p>}
              {d.mode !== "narracion" && <details><summary className="cursor-pointer text-xs text-ink-muted">Ajustar el reparto</summary><AvatarControl d={d} set={(p) => set({ ...p, ...("avatarMinutes" in p ? { avatarMinutesAuto: false } : {}) })} heygen={heygen} /></details>}
            </div>); })()}
          {d.modality === "audio" ? <p className="text-ink-muted" data-testid="solo-audio-sin-video">Solo audio: se exporta el archivo de audio. No se genera video ni se buscan imágenes.</p> : (
            <div className="grid min-w-0 gap-2" role="radiogroup" aria-label="Proveedor visual">
              {providers.map((p) => (
                // Un proveedor no disponible nunca se presenta como elegido: queda deshabilitado y sin marcar, y la persona elige
                // otro a la vista (el paso no avanza hasta entonces; nada se sustituye solo).
                <label key={p.id} className={`${choice(p.available && d.provider === p.id)} min-w-0 max-w-full break-words ${p.available ? "" : "cursor-not-allowed opacity-60"}`} data-testid={`proveedor-${p.id}`} data-available={p.available ? "1" : "0"}>
                  <input type="radio" name="proveedor" aria-label={p.label} checked={p.available && d.provider === p.id} disabled={!p.available} onChange={() => set({ provider: p.id })} /> <b>{p.label}</b>{p.usdPerImage ? ` · USD ${p.usdPerImage}/imagen` : " · sin costo"}
                  {!p.available && <span className="ml-1 rounded bg-danger-soft px-1 text-xs font-medium text-danger">No disponible</span>}
                  {!p.available && <span className="mt-1 block text-xs text-danger">{p.reason}</span>}
                </label>
              ))}
            </div>
          )}
          {d.modality !== "audio" && (<>
          <div className="grid min-w-0 gap-2" role="radiogroup" aria-label="Estudio">
            <p className="text-sm font-medium text-ink">Estudio</p>
            <div className="grid min-w-0 grid-cols-3 gap-2">
              {STUDIOS.map((st) => (
                <button key={st.id} type="button" role="radio" aria-checked={d.set === st.id} onClick={() => set({ set: st.id })} className={`${choice(d.set === st.id)} min-w-0 p-1.5`} data-testid={`estudio-${st.id}`}>
                  <StudioPreview studio={st.id} a={previewHost(0)} b={d.count === 2 ? previewHost(1) : null} swap={d.swap} />
                  <span className="mt-1 block font-medium text-ink">{st.label}</span>
                  <span className="hidden text-xs text-ink-muted sm:block">{st.description}</span>
                </button>
              ))}
            </div>
            <StudioPreview studio={(STUDIOS.some((x) => x.id === d.set) ? d.set : "moderno") as StudioId} a={previewHost(0)} b={d.count === 2 ? previewHost(1) : null} swap={d.swap} className="mt-1" />
            <p className="text-xs text-ink-muted">Vista previa: los dos se sientan a cada lado de la mesa, con el cuadro ATOMICVID en la pared. {active.some((p) => !p.host) ? "Los participantes personalizados aparecen al producir (se recortan de su foto)." : ""}</p>
          </div>
          <label><input type="checkbox" checked={d.subtitles} onChange={(e) => set({ subtitles: e.target.checked })} /> Subtítulos</label>
          <div className="flex flex-wrap gap-4" role="radiogroup" aria-label="Formato de video">
            <label><input type="radio" checked={d.format === "16:9"} onChange={() => set({ format: "16:9" })} /> Horizontal 16:9 (YouTube)</label>
            <label><input type="radio" checked={d.format === "9:16"} onChange={() => set({ format: "9:16" })} /> Vertical 9:16 (Reels/TikTok)</label>
          </div>
          </>)}
          <details className="rounded border border-border p-2"><summary className="cursor-pointer text-ink-muted">Opciones avanzadas</summary><div className="mt-2 grid gap-2">
            {d.modality !== "audio" && d.mode === "dialogo" && <label><input type="checkbox" checked={d.swap} onChange={(e) => set({ swap: e.target.checked })} /> Invertir posiciones (anfitrión a la derecha)</label>}
            {d.modality !== "audio" && d.provider === "recraft" && <label><input type="checkbox" checked={d.recreations} onChange={(e) => set({ recreations: e.target.checked })} /> Permitir recreaciones (se marcan «Recreación» en pantalla)</label>}
            <div className="flex flex-wrap gap-4" role="radiogroup" aria-label="Formato de audio">
              <label><input type="radio" checked={d.audioExport === "mp3"} onChange={() => set({ audioExport: "mp3" })} /> Audio MP3</label>
              <label><input type="radio" checked={d.audioExport === "wav"} onChange={() => set({ audioExport: "wav" })} /> Audio WAV</label>
            </div>
          </div></details>
        </div>
      )}

      {on(STEP.musica) && (
        <div className="mt-3 grid gap-3 text-sm">
          <h3 className="text-sm font-semibold text-ink">Música</h3>
          <label><input type="checkbox" aria-label="Música de fondo" checked={d.musicEnabled} onChange={(e) => set({ musicEnabled: e.target.checked })} /> Música de fondo (biblioteca propia con licencia CC0)</label>
          {d.musicEnabled && (<>
            <label>Estilo musical<select aria-label="Ambiente musical" value={d.mood} onChange={(e) => set({ mood: e.target.value as WizardDraft["mood"] })} className={input}>
              <option value="auto">Automático según el guion</option>{MOODS.map((m) => <option key={m} value={m}>{MOOD_LABEL[m]}</option>)}</select></label>
            <details className="rounded border border-border p-2"><summary className="cursor-pointer text-ink-muted">Opciones avanzadas de música</summary><div className="mt-2 grid gap-2">
            <label>Intensidad<select aria-label="Intensidad de la música" value={d.intensity} onChange={(e) => { const v = e.target.value as WizardDraft["intensity"]; set({ intensity: v, volumeDb: INTENSITY_DB[v] }); }} className={input}>
              <option value="suave">Suave</option><option value="media">Media</option><option value="alta">Alta</option></select></label>
            <label><input type="checkbox" aria-label="Cortina de entrada" checked={d.intro} onChange={(e) => set({ intro: e.target.checked })} /> Cortina de entrada (intro)</label>
            <label><input type="checkbox" aria-label="Cortina de cierre" checked={d.outro} onChange={(e) => set({ outro: e.target.checked })} /> Cortina de cierre (outro)</label>
            <label><input type="checkbox" aria-label="Transiciones musicales" checked={d.stings} onChange={(e) => set({ stings: e.target.checked })} /> Transiciones entre bloques</label>
            <label><input type="checkbox" aria-label="Ducking bajo el diálogo" checked={d.ducking} onChange={(e) => set({ ducking: e.target.checked })} /> Bajar la música cuando alguien habla (ducking)</label>
            <label>Sonido ambiente<select aria-label="Sonido ambiente" value={d.ambient} onChange={(e) => set({ ambient: e.target.value as WizardDraft["ambient"] })} className={input}>
              <option value="ninguno">Ninguno</option><option value="lluvia">Lluvia</option><option value="viento">Viento</option><option value="noche">Noche</option></select></label>
            </div></details>
          </>)}
          <p className="text-xs text-ink-muted">El audio final se ajusta a −16 LUFS (pico real ≤ −1 dBTP).</p>
        </div>
      )}

      {on(STEP.presupuesto) && !started && d.mode === "dialogo" && (
        <section className="mt-3 grid gap-2 rounded-lg border border-border p-3 text-sm" data-testid="conversacion-ia" aria-label="Conversación">
          <h3 className="text-sm font-semibold text-ink">1 · La conversación</h3>
          {scriptReady ? (
            <p className="text-ink" data-testid="conversacion-lista">✔ Conversación lista: {d.script.trim().split("\n").filter(Boolean).length} turnos, unos {estimateMinutes(d.script).toFixed(1).replace(".", ",")} min. <button type="button" className="text-xs text-ink-muted underline" onClick={() => go(0)}>Revisarla o cambiarla</button></p>
          ) : (<>
            <p className="text-ink-muted">Atomivid escribe la conversación entre {active.map((p) => p.name).join(" y ")} a partir de tu idea: «{d.topic.trim().slice(0, 140)}».</p>
            {scriptCost ? (
              <p className="rounded bg-surface p-2 text-xs text-ink" data-testid="costo-guion-ia">Costo estimado de escribirla con IA: <b>hasta {USD(scriptCost.usdUpTo)}</b> ({scriptCost.calls} {scriptCost.calls === 1 ? "llamada" : "llamadas"}: escaleta + {scriptCost.blocks} {scriptCost.blocks === 1 ? "bloque" : "bloques"}). Si un bloque sale mal se reintenta (lo ya escrito no se vuelve a pagar); con ampliaciones e intentos adicionales se estiman hasta {scriptCost.callsWorstCase} llamadas y {USD(scriptCost.usdWorstCase)}. Antes de cada paso se revisa el consumo diario frente a {USD(scriptCost.dailyCapUsd)}; alcanzar ese umbral pausa nuevos pasos. La entrada por llamada es un supuesto (~{(scriptCost.inputTokensAssumed / scriptCost.calls).toLocaleString("es-MX")} tokens); la salida tiene tope fijo.</p>
            ) : <p className="rounded bg-surface p-2 text-xs text-ink" data-testid="costo-guion-desconocido">Costo de la IA: no disponible en esta pantalla (falta la tarifa configurada). No se muestra una cifra inventada.</p>}
          {d.mode === "dialogo" && staleJob(d.scriptJob, scriptAsk()) && !busy && (
            <div className="grid gap-2 rounded border border-border p-2 text-xs" role="status" data-testid="trabajo-distinto">
              <p>Tienes un guion con IA a medias ({pendingJob(d.scriptJob)}) de otra configuración: «{String((d.scriptJob as { input?: { topic?: unknown } }).input?.topic ?? "").slice(0, 80)}». No se perdió: elige cómo seguir.</p>
              <div className="flex flex-wrap gap-2">
                <Button type="button" variant="secondary" size="sm" onClick={restoreJobConfig} data-testid="volver-configuracion">Volver a esa configuración y continuar</Button>
                <Button type="button" variant="secondary" size="sm" onClick={() => void generateScript(true)} disabled={d.topic.trim().length < 3} data-testid="empezar-otro-guion">Empezar otro guion (el anterior queda guardado)</Button>
              </div>
            </div>
          )}
          {d.mode === "dialogo" && !staleJob(d.scriptJob, scriptAsk()) && <Button type="button" variant="secondary" size="sm" onClick={() => void generateScript()} loading={busy} disabled={d.topic.trim().length < 3} data-testid="generar-guion">{pendingJob(d.scriptJob, scriptAsk()) ? `Continuar la conversación (${pendingJob(d.scriptJob, scriptAsk())})` : "Escribir la conversación con IA"}</Button>}
          {d.mode === "dialogo" && scriptProgress && <p className="text-xs text-ink" role="status" data-testid="progreso-guion">{progressText(scriptProgress)}</p>}
          {/* Incidente «Base Dulce»: el guion con IA a medias vive en el borrador (scriptJob) y el cuadro «Guion» seguía vacío
              («0 caracteres») aunque había bloques guardados. Se muestra lo guardado, tal cual, sin mezclarlo con el guion final. */}
          {d.mode === "dialogo" && <SavedProgressPanel saved={savedProgress(d.scriptJob, { A: d.participants[0]?.name ?? "A", B: d.participants[1]?.name ?? "B" })} />}
          {d.mode === "dialogo" && scriptProgress?.note && <p className="text-xs text-ink-muted" data-testid="nota-bloque">{scriptProgress.note}</p>}
            {!busy && stepErrors(d, STEP.vista, { unavailableVoices: unavailable, providers }).slice(0, 1).map((m) => d.script.trim() ? <p key={m} className="text-xs text-danger">{m}</p> : null)}
          </>)}
          {!scriptReady && <LongScriptStatus status={longScriptStatus(d.minutes, d.script, staleJob(d.scriptJob, scriptAsk()) ? null : d.scriptJob)} />}
        </section>
      )}

      {on(STEP.presupuesto) && !started && (
        <div className="mt-3 grid min-w-0 gap-2 text-sm" data-testid="wizard-estimate">
          <h3 className="text-sm font-semibold text-ink">{d.mode === "dialogo" ? "2 · " : ""}Costo del episodio</h3>
          {!scriptReady ? <p className="text-xs text-ink-muted" data-testid="costo-espera-guion">El costo de producción (voces, avatar, imágenes y render) se calcula con la conversación terminada.</p>
          : !estimate ? <Button type="button" variant="secondary" size="sm" onClick={loadEstimate} loading={busy}>Calcular costo</Button> : (
            <>
              <dl className="grid grid-cols-[1fr_auto] gap-x-3 gap-y-1 rounded-lg bg-surface p-3" data-testid="resumen-costo">
                <dt>Producción (voces, avatar, imágenes y render)</dt><dd className="text-right">{USD(estimate.totalUsd)}</dd>
                {d.mode === "dialogo" && <><dt>Guion con IA</dt><dd className="text-right text-ink-muted" data-testid="costo-guion-linea">ya escrito · no se vuelve a cobrar</dd></>}
                <dt className="font-semibold">Total por cobrar al generar</dt><dd className="text-right font-semibold" data-testid="costo-total">{USD(estimate.totalUsd)}</dd>
              </dl>
              <details><summary className="cursor-pointer text-xs text-ink-muted">Ver desglose por proveedor y supuestos</summary>
              <div className="min-w-0 max-w-full overflow-x-auto"><table className="w-full text-left text-xs sm:text-sm"><thead><tr><th>Concepto</th><th>Proveedor</th><th>Detalle</th><th className="text-right">USD</th></tr></thead><tbody>
                {estimate.lines.map((l) => <tr key={l.concept}><td>{l.concept}</td><td>{l.provider}</td><td className="text-ink-muted">{l.detail}</td><td className="text-right">{l.usd.toFixed(2)}</td></tr>)}
                <tr className="font-semibold"><td colSpan={3}>Total estimado</td><td className="text-right">{USD(estimate.totalUsd)}</td></tr>
              </tbody></table></div>
              {estimate.byProvider && <ul className="text-xs" data-testid="costo-por-proveedor" aria-label="Costo por proveedor">{Object.entries(estimate.byProvider).map(([k, v]) => <li key={k}>{k}: {USD(v)}</li>)}</ul>}
              {estimate.avatar && estimate.avatar.clips > 0 && (
                <p className="text-xs" data-testid="avatar-plan">Avatar: <b>{estimate.avatar.clips}</b> clips (llamadas a HeyGen) · <b>{estimate.avatar.billableSeconds} s facturables</b>{estimate.avatar.capSeconds !== null ? ` de un límite de ${estimate.avatar.capSeconds} s` : ""} · {estimate.avatar.visibleSeconds} s visibles · {USD(estimate.avatar.usd)}.
                  {estimate.avatar.heygen ? ` HeyGen hoy: ${estimate.avatar.heygen.callsLeft} de ${estimate.avatar.heygen.maxDailyCalls} llamadas y USD ${estimate.avatar.heygen.usdLeft.toFixed(2)} disponibles.` : ""}</p>
              )}
              {estimate.avatar?.shortfall && <p role="alert" className="text-xs text-danger" data-testid="avatar-insuficiente">{estimate.avatar.shortfall}</p>}
              <p className="text-xs text-ink-muted">{estimate.turns} turnos · música: {estimate.mood}. Supuestos: {estimate.assumptions.join(" ")}</p>
              </details>
            </>
          )}
          <label>Presupuesto máximo del episodio (USD)<input aria-label="Presupuesto máximo" type="number" min={0.5} max={STUDIO_BUDGET_MAX_USD} step={0.5} value={d.budgetUsd} onChange={(e) => set({ budgetUsd: Number(e.target.value) })} className={input} /></label>
          {estimate && estimate.totalUsd > d.budgetUsd && <p className="text-danger">El costo estimado supera tu presupuesto: súbelo o reduce las apariciones del avatar.</p>}
          <p className="text-xs text-ink-muted">Nada se cobra todavía. El cargo solo se autoriza abajo, en «Generar».</p>
        </div>
      )}

      {on(STEP.vista) && !started && (
        <div className="mt-3 grid gap-2 text-sm" data-testid="wizard-preview">
          <h3 className="text-sm font-semibold text-ink">Resumen</h3>
          <p><b>{d.title}</b> · {d.modality ? MODALITY_LABEL[d.modality] : ""} · {d.minutes} min · {d.language === "es" ? "español" : "inglés"}</p>
          <p className="text-xs" data-testid="resumen-participantes">Participantes: {active.map((p) => `${p.name} (${p.role || "sin rol"}${p.personality ? `, ${p.personality}` : ""}${d.mode !== "narracion" ? ` · ${avatarSummary(p, avatars)}` : ""})`).join(" · ")}</p>
          <p className="text-xs">Música: {d.musicEnabled ? `${d.mood === "auto" ? "automática" : MOOD_LABEL[d.mood as keyof typeof MOOD_LABEL]}, intensidad ${d.intensity}${d.intro ? ", intro" : ""}${d.outro ? ", outro" : ""}${d.ducking ? ", ducking" : ""}` : "sin música"} · −16 LUFS</p>
          <details><summary className="cursor-pointer text-xs text-ink-muted">Detalles técnicos (turnos y planos)</summary>
          {estimate?.coverage && d.mode === "dialogo" && <p className="text-xs" data-testid="cobertura-planos">Planos: {estimate.coverage.general ? "✔ plano general de los dos" : "✘ sin plano general"} · {estimate.coverage.primerPlanoA ? "✔" : "✘"} primer plano A · {estimate.coverage.primerPlanoB ? "✔" : "✘"} primer plano B</p>}
          {estimate?.turnList && (
            <ol className="max-h-64 overflow-y-auto rounded border border-border p-2 text-xs" aria-label="Turnos del guion" data-testid="preview-turnos">
              {estimate.turnList.map((t) => <li key={t.id}><b>{t.speaker === "A" ? d.participants[0].name : d.participants[1].name}</b> <span className="text-ink-muted">({KIND_LABEL[t.kind] ?? t.kind})</span>: {t.text}</li>)}
            </ol>
          )}
          {estimate?.lipTimeline && d.mode !== "narracion" && (
            <ol className="max-h-48 overflow-y-auto rounded border border-border p-2 text-xs" aria-label="Línea de tiempo de planos" data-testid="preview-timeline">
              {estimate.lipTimeline.map((s, i) => <li key={i}>{s.start.toFixed(0)}–{s.end.toFixed(0)} s · {SHOT_LABEL[s.shot] ?? s.shot} · labios A: {s.lips.A} · B: {s.lips.B}</li>)}
            </ol>
          )}
          </details>
          {d.modality !== "audio" && <p className="text-xs">Imagen: {durationSplit(d).avatar > 0 ? `${durationSplit(d).avatar} min con avatar + ${durationSplit(d).visual} min de imágenes` : "imágenes cinematográficas"} · {d.format === "9:16" ? "vertical 9:16" : "horizontal 16:9"}</p>}
        </div>
      )}

      {on(STEP.generacion) && (
        <div className="mt-3 grid gap-2 text-sm">
          <h3 className="text-sm font-semibold text-ink">{d.mode === "dialogo" ? "3 · " : ""}Generar</h3>
          {!started && (modeBlocked ? <p className="text-danger" data-testid="generacion-bloqueada">{previewNotice ? "En esta vista previa la generación está desactivada: se activa con la migración propuesta y PODCAST_V3_ENABLED=1. La configuración queda guardada." : "Este modo se activa cuando el propietario autorice la migración y el interruptor del estudio."}</p> : (<>
            {shortScriptNotice(d.script, d.minutes) && !mustAcceptDuration && <p className="rounded border border-border p-2 text-xs text-ink" data-testid="aviso-guion-corto-producir">{shortScriptNotice(d.script, d.minutes)}</p>}
            {mustAcceptDuration && <DurationAcceptance message={estimate?.duration?.message ?? ""} minutes={estimate?.duration?.estimatedMinutes ?? 0} target={estimate?.duration?.targetMinutes ?? d.minutes}
              checked={acceptDuration} onChange={setAcceptDuration} />}
            <p>Se generará «{d.title}» ({d.modality ? MODALITY_LABEL[d.modality] : MODE_LABEL[d.mode ?? "narracion"]}). Costo estimado: <b>{estimate ? USD(estimate.totalUsd) : "—"}</b>. Nunca se cobrará más de <b>{USD(d.budgetUsd)}</b>.</p>
            <label><input type="checkbox" aria-label="Autorizo el cargo" checked={d.authorized} onChange={(e) => set({ authorized: e.target.checked })} /> Autorizo generar este episodio con un cargo máximo de {USD(d.budgetUsd)}.</label>
            <Button type="button" onClick={authorizeAndGenerate} loading={busy} disabled={!scriptReady || !d.authorized || (estimate?.totalUsd ?? 0) > d.budgetUsd || (mustAcceptDuration && !acceptDuration) || !!estimate?.avatar?.shortfall}>Generar episodio</Button>
            {(!d.authorized || (estimate?.totalUsd ?? 0) > d.budgetUsd || !!estimate?.avatar?.shortfall) && <p className="text-xs text-ink-muted" data-testid="motivo-generar">{estimate?.avatar?.shortfall ? "HeyGen no alcanza hoy para este plan de avatar: ajusta los minutos de avatar en «Estilo»." : (estimate?.totalUsd ?? 0) > d.budgetUsd ? "El costo estimado supera tu presupuesto máximo: súbelo o reduce las apariciones del avatar." : "Marca la casilla de autorización para poder generar."}</p>}
          </>))}
          {started && foreign && (
            <div data-testid="wizard-episodio-anterior" className="grid gap-2">
              <p>Esta pantalla seguía mostrando tu episodio anterior «{cur?.episode.title}», no la configuración actual. Ese episodio está en «Tus episodios».</p>
              <Button type="button" onClick={() => set(releaseEpisode(d))}>Preparar el episodio con esta configuración</Button>
            </div>
          )}
          {started && !foreign && (
            <div data-testid="wizard-progress" data-episode={d.episodeId ?? ""}>
              <AtomProgress view={cur ? progressView(cur.episode, undefined, cur.activity) : progressView({ status: "authorized" })} />
              {cur?.episode.status === "failed" && <p className="mt-2">No se pudo terminar. No se te cobra un episodio no entregado.</p>}
              {cur?.episode.error && <p className="mt-2 text-danger">{cur.episode.error}</p>}
              {cur?.episode.status === "failed" && <Button type="button" variant="secondary" size="sm" className="mt-2" onClick={() => { set({ draftId: d.episodeId, episodeId: null, authorized: false }); }}>Reintentar (no se cobra dos veces lo ya generado)</Button>}
              {cur?.episode.status === "authorized" && <Button type="button" variant="secondary" size="sm" className="mt-2" onClick={() => void run(async () => { const again = await api(`/api/podcast/v3/${d.episodeId}`, { confirm: true }); if (again.note) setNote(String(again.note)); })}>Volver a pedir el inicio (no se cobra otra vez)</Button>}
              {statusError && <p role="alert" className="mt-2 text-danger" data-testid="wizard-estado-sin-respuesta">{statusError}</p>}
              {cur?.episode.status !== "ready" && <p className="mt-2 text-xs text-ink-muted">Puedes cerrar esta página: el episodio sigue generándose y aparecerá en «Tus episodios».</p>}
              {cur?.episode.status === "ready" && <Button type="button" variant="secondary" size="sm" className="mt-2" data-testid="wizard-crear-otro" onClick={() => { set({ ...releaseEpisode(d), step: STEP.modalidad }); setStatus(null); }}>Crear otro episodio</Button>}
            </div>
          )}
          {!foreign && cur?.video_url && <video data-testid="wizard-player" src={cur.video_url} controls playsInline className="w-full rounded" />}
          {!foreign && cur?.audio_url && <audio data-testid="wizard-audio-player" src={cur.audio_url} controls className="w-full" />}
          {!foreign && cur?.video_url && <a className="text-accent underline" href={cur.video_url} data-testid="wizard-download-mp4">Descargar video (MP4)</a>}
          {!foreign && cur?.audio_url && <a className="text-accent underline" href={cur.audio_url} data-testid="wizard-download-audio">Descargar solo audio ({d.audioExport.toUpperCase()})</a>}
          {!foreign && cur?.episode.cost_usd != null && <p className="text-ink-muted">Costo registrado: {USD(Number(cur.episode.cost_usd))}</p>}
        </div>
      )}

      {resumed && !busy && (
        <div className="mt-3 rounded border border-border p-2 text-sm" data-testid="borrador-retomado">
          <p>Retomaste tu borrador «{resumed.label}»{resumed.minutes > 0 ? ` (guion de unos ${resumed.minutes.toFixed(1).replace(".", ",")} min)` : ""}. Se guardó en este navegador.</p>
          <div className="mt-1 flex gap-2">
            <Button type="button" variant="ghost" size="sm" onClick={() => setResumed(null)}>Seguir con este</Button>
            <Button type="button" variant="secondary" size="sm" onClick={startOver} data-testid="empezar-uno-nuevo">Empezar uno nuevo</Button>
          </div>
        </div>
      )}
      {recoverable && !resumed && !busy && !d.topic.trim() && !d.script.trim() && (
        <p className="mt-3 text-sm text-ink-muted" data-testid="hay-borrador-anterior">Tienes un borrador anterior guardado. <button type="button" className="underline" onClick={recoverPrevious} data-testid="recuperar-borrador">Recuperar el borrador anterior</button></p>
      )}
      {note && <p className="mt-3 text-sm text-ink-muted">{note}</p>}
      {error && <p role="alert" className="mt-3 text-sm text-danger">{error}</p>}
      <div className="sticky bottom-0 mt-4 flex justify-between gap-2 bg-canvas/95 py-2">
        <Button type="button" variant="ghost" size="sm" onClick={() => go(Math.max(0, screen - 1))} disabled={screen === 0 || busy}>Atrás</Button>
        <div className="flex gap-2">
          <Button type="button" variant="ghost" size="sm" onClick={startOver} data-testid="empezar-de-nuevo">Empezar de nuevo</Button>
          {screen < SCREENS.length - 1 && <Button type="button" size="sm" onClick={next} disabled={busy}>Siguiente</Button>}
        </div>
      </div>
    </Card>
  );
}

/**
 * Episodio largo cuyo guion no alcanza lo pedido (incidente 8f05fc37: 27 min pedidos, 5:33 entregados): se dice la
 * duración real y hay que aceptarla para producir; o se vuelve a «Contenido» a alargar el guion. Nada se rellena.
 */
export function DurationAcceptance({ message, minutes, target, checked, onChange }: { message: string; minutes: number; target: number; checked: boolean; onChange: (v: boolean) => void }) {
  const m = (minutes < 10 ? minutes.toFixed(1) : String(Math.round(minutes))).replace(".", ",");
  return (
    <div className="rounded border border-danger p-2 text-sm text-ink" role="alert" data-testid="duracion-aceptar">
      <p>{message}</p>
      <label className="mt-1 block"><input type="checkbox" aria-label="Acepto la duración real" checked={checked} onChange={(e) => onChange(e.target.checked)} /> Acepto que el episodio dure unos {m} min (no {target} min).</label>
    </div>
  );
}

/** Texto del progreso del guion con IA: paso 1 = escaleta; después, un bloque de ~10 min por paso (o su ampliación). */
export function progressText(p: { step: number; steps: number; phase?: string; waiting?: string }): string {
  if (p.waiting) return p.waiting;
  const blocks = Math.max(1, p.steps - 1);
  if (p.phase === "ampliando") return `Ampliando el bloque ${Math.max(1, p.step)} de ${blocks} (sin repetir lo escrito)…`;
  return p.step <= 1 ? `Escaleta lista. Escribiendo el bloque 1 de ${blocks}…` : p.step >= p.steps ? "Uniendo los bloques…" : `Bloque ${p.step - 1} de ${blocks} listo. Escribiendo el bloque ${p.step} de ${blocks}…`;
}
/** Misma clave (y mismo formato de lista) que la entrada «Personalizado» (#269): draft-recovery.ts. */
export const WIZARD_RECOVERABLE_KEY = DRAFT_RECOVERY_KEY;
function hasParkedSafe(owner?: string | null): boolean { try { return hasParked(localStorage, owner); } catch { return false; } }
/** Id de la cuenta con sesión, según el servidor (para el aislamiento de borradores); null si no responde en 4 s. */
async function currentOwner(): Promise<string | null> {
  const ctl = new AbortController(), timer = setTimeout(() => ctl.abort(), 4000);
  try {
    const res = await fetch("/api/podcast/v3", { method: "GET", cache: "no-store", signal: ctl.signal });
    const j = res.ok ? ((await res.json()) as { ownerId?: unknown }) : null;
    return typeof j?.ownerId === "string" && j.ownerId ? j.ownerId : null;
  } catch { return null; } finally { clearTimeout(timer); }
}
/** ¿Tiene trabajo este borrador guardado (tema, guion o un guion con IA a medias)? Uno vacío no se aparca. */
export const hasRecoverableDraft = hasWork;
/** Aviso al entrar: el borrador retomado y su guion (minutos estimados), o null si estaba vacío. */
export function resumedDraft(x: { title?: string; topic?: string; script?: string; scriptJob?: unknown }): { label: string; minutes: number } | null {
  const script = String(x.script ?? "");
  if (!String(x.topic ?? "").trim() && !script.trim() && !x.scriptJob) return null;
  const label = (String(x.title ?? "").trim() || String(x.topic ?? "").trim() || "sin título").slice(0, 70);
  return { label, minutes: script.trim() ? estimateMinutes(script) : 0 };
}
/** ¿Hay un guion con IA a medias que NO corresponde a la configuración actual (tema, duración o participantes)? */
export function staleJob(job: unknown, ask: Parameters<typeof pendingJob>[1]): boolean {
  return pendingJob(job) !== null && pendingJob(job, ask) === null;
}
/** Cambios del borrador que devuelven la configuración del trabajo a medias (para continuarlo con el MISMO jobId). */
export function jobConfigPatch(d: WizardDraft, job: unknown): Partial<WizardDraft> | null {
  const i = (job as { input?: Record<string, unknown> } | null)?.input;
  if (!i || typeof i.topic !== "string") return null;
  const [host, guest] = d.participants;
  return {
    topic: i.topic, minutes: Number(i.minutes) || d.minutes,
    participants: [
      { ...host, name: String(i.hostName ?? host.name), personality: String(i.hostPersonality ?? host.personality ?? "") },
      { ...guest, name: String(i.guestName ?? guest.name), role: String(i.guestRole ?? guest.role ?? ""), personality: String(i.guestPersonality ?? guest.personality ?? "") },
      ...d.participants.slice(2),
    ] as WizardDraft["participants"],
  };
}
/** Estado de un episodio LARGO (más de lo que se escribe de una vez): objetivo, lo recuperado, lo pendiente y el cuadro «Guion». */
export type LongStatus = { target: number; blocks: number; saved: number; savedMinutes: number; planReady: boolean; boxChars: number; boxMinutes: number; boxShort: boolean };
export function longScriptStatus(minutes: number, script: string, job: unknown): LongStatus | null {
  if (briefTemplateAllowed(minutes)) return null;
  const target = Math.round(Math.min(60, Math.max(1, Number(minutes) || 5)));
  const s = job as { plan?: { segments?: unknown[] } | null } | null | undefined;
  const sp = savedProgress(job, { A: "A", B: "B" });
  const blocks = Array.isArray(s?.plan?.segments) ? s!.plan!.segments!.length : segmentCount(target);
  return { target, blocks, saved: sp?.blocks ?? 0, savedMinutes: sp?.minutes ?? 0, planReady: Array.isArray(s?.plan?.segments), boxChars: script.trim().length, boxMinutes: script.trim() ? estimateMinutes(script) : 0, boxShort: durationFit(script, target) === "corto" };
}
const fmtMin = (x: number) => x.toFixed(1).replace(".", ",");
export function LongScriptStatus({ status: s }: { status: LongStatus | null }) {
  if (!s) return null;
  const pending = s.blocks - s.saved;
  return (
    <div className="grid gap-1 rounded border border-border p-2 text-xs text-ink" data-testid="estado-guion-largo">
      <p className="font-semibold">Episodio largo: objetivo {s.target} min. La conversación se escribe con IA en {s.blocks} bloques; la plantilla breve de unos 5 min no aplica a esta duración.</p>
      <p data-testid="estado-recuperado">Recuperado y guardado (no se vuelve a pagar): {s.saved} de {s.blocks} bloques{s.saved ? `, unos ${fmtMin(s.savedMinutes)} min` : ""}.</p>
      <p data-testid="estado-pendiente">Pendiente: {s.planReady ? "" : "la escaleta y "}{pending} {pending === 1 ? "bloque" : "bloques"}. Al continuar, cada paso pendiente es una nueva llamada de IA pagada (los intentos ya pagados se reutilizan sin costo).</p>
      <p data-testid="estado-cuadro">Cuadro «Guion»: {s.boxChars.toLocaleString("es-MX")} caracteres, unos {fmtMin(s.boxMinutes)} min de {s.target} min{s.boxChars && s.boxShort ? " — no es el episodio terminado. Cuando estén todos los bloques, el guion completo ocupa el cuadro y este texto queda guardado en «Recuperar el borrador anterior»" : ""}.</p>
    </div>
  );
}
/** Lo ya escrito y guardado del guion con IA (o nada si no hay bloques). */
export function SavedProgressPanel({ saved }: { saved: ReturnType<typeof savedProgress> }) {
  if (!saved) return null;
  return (
    <div className="rounded border border-border p-2 text-xs text-ink" data-testid="progreso-guardado">
      <p>Guardado en este navegador: {saved.blocks} de {saved.total} bloques ({saved.chars.toLocaleString("es-MX")} caracteres, unos {saved.minutes.toFixed(1).replace(".", ",")} min). Al terminar, el guion completo aparece en el cuadro «Guion»; lo guardado no se vuelve a pagar.</p>
      <details className="mt-1"><summary className="cursor-pointer">Ver lo escrito hasta ahora</summary>
        <pre className="mt-1 max-h-64 overflow-auto whitespace-pre-wrap break-words font-sans" data-testid="progreso-guardado-texto">{saved.text}</pre>
      </details>
    </div>
  );
}
/** Bloques del guion con IA ya guardados en el borrador (texto «Nombre: turno»), o null si no hay ninguno. */
export function savedProgress(job: unknown, names: { A: string; B: string }): { blocks: number; total: number; chars: number; minutes: number; text: string } | null {
  const s = job as { plan?: { segments?: unknown[] } | null; segments?: { speaker?: string; text?: string }[][] } | null | undefined;
  if (!s || !Array.isArray(s.segments) || !s.segments.length) return null;
  const turns = s.segments.flat().filter((t) => t && typeof t.text === "string" && (t.speaker === "A" || t.speaker === "B"));
  if (!turns.length) return null;
  const text = turns.map((t) => `${t.speaker === "A" ? names.A : names.B}: ${t.text}`).join("\n");
  const total = Array.isArray(s.plan?.segments) ? s.plan!.segments!.length : s.segments.length;
  return { blocks: s.segments.length, total, chars: turns.reduce((n, t) => n + String(t.text).length, 0), minutes: estimateMinutes(text), text };
}
/** A parseable partial draft is not a completed paid script: keep Resume/progress visible until all blocks finish. */
export function scriptReadyForEstimate(d: WizardDraft, ctx: Parameters<typeof stepErrors>[2]): boolean {
  return stepErrors(d, STEP.vista, ctx).length === 0 && !(d.mode === "dialogo" && pendingJob(d.scriptJob));
}
/** Trabajo de guion con IA a medias (guardado en el borrador): «bloque k de n», o null si no hay. */
export function pendingJob(job: unknown, ask?: { topic?: unknown; minutes?: unknown; hostName?: unknown; guestName?: unknown; guestRole?: unknown; hostPersonality?: unknown; guestPersonality?: unknown }): string | null {
  const s = job as { plan?: { segments?: unknown[] } | null; segments?: unknown[]; input?: unknown } | null | undefined;
  if (!s || !Array.isArray(s.segments)) return null;
  // Si el tema, la duración, los nombres, el rol o la personalidad cambiaron, el servidor empieza otro trabajo de pago.
  if (ask && !sameLongInput(s.input, normalizeLongInput(ask))) return null;
  const n = Array.isArray(s.plan?.segments) ? s.plan!.segments!.length : null;
  if (!n) return "escaleta";
  if (s.segments.length >= n) return null;
  return `bloque ${s.segments.length + 1} de ${n}`;
}
