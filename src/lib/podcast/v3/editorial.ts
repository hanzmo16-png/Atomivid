/**
 * Podcast 3.0 — planificador editorial DETERMINISTA (misma entrada → mismo plan, sin red).
 * Decide por turno qué se ve: avatar hablando, segundo participante, two-shot, sobre el hombro, imagen documental,
 * recreación (etiquetada «Recreación»), archivo o transición. Reglas:
 *  - VERACIDAD: una recreación nunca se presenta como evidencia; siempre lleva la etiqueta en pantalla.
 *  - Coherencia: la imagen de un turno se elige por palabras del propio turno (sin escenas ajenas al diálogo);
 *    nunca la misma imagen dos veces en el episodio salvo que la biblioteca se agote (se informa).
 *  - Continuidad: estudio compartido, A a la izquierda y B a la derecha en todos los planos; las apariciones del avatar
 *    respetan frecuencia y duración máxima (costo).
 */
import type { StudioMode } from "./spec";
import { estimateSeconds, type Turn } from "./script";

export type ShotKind = "avatar_a" | "avatar_b" | "two_shot" | "over_shoulder" | "imagen" | "recreacion" | "archivo" | "transicion" | "titulo" | "estudio_quieto";
export type VisualAsset = { id: string; query: string; kind: "foto" | "archivo" | "recreacion" | "ilustracion"; tags: string[]; credit?: string;
  /** Ilustración generada para UN turno concreto (Recraft): ese turno la usa antes que cualquier otra. */
  forTurn?: string };
export type Shot = {
  turn_id: string | null; speaker: "A" | "B" | null; kind: ShotKind; start: number; end: number;
  asset_id?: string; label?: "Recreación" | "Archivo" | "Ilustración"; reason: string;
  /** Alternativa explícita cuando la imagen del turno no superó la verificación: tarjeta con la idea del turno. */
  card?: string;
  /** En sobre el hombro: quién mira a cámara (habla) y quién queda de espaldas. */
  facing?: "A" | "B";
  /** En «estudio_quieto»: quiénes aparecen sentados (foto fija, sin labios ni costo de avatar). */
  people?: ("A" | "B")[];
};
export type PlanInput = {
  mode: StudioMode; turns: (Turn & { seconds?: number })[]; assets: VisualAsset[];
  avatarFrequency: number; avatarMaxSeconds: number; recreations: boolean; hasAvatar: { A: boolean; B: boolean };
  introSeconds?: number;
  /** Términos del tema: un turno sin imagen propia usa una imagen NO usada del tema antes que un plano vacío. */
  topicTerms?: string[];
  /**
   * Límite ACUMULADO de segundos FACTURABLES de avatar (HeyGen cobra el clip de quien habla; el oyente de un plano
   * compartido es una foto fija sin costo). Ausente = sin límite total (episodios anteriores). 0 = sin avatar.
   */
  avatarTotalSeconds?: number;
  /** Máximo de clips de avatar (llamadas a HeyGen) del episodio. Ausente = sin límite de clips. */
  avatarClipsMax?: number;
};
export type EditorialPlan = { shots: Shot[]; issues: string[]; avatarSeconds: { A: number; B: number }; assetsUsed: string[];
  /** Segundos de clips de HeyGen (lo que se factura) y número de clips (llamadas). */
  avatarBillableSeconds?: number; avatarClips?: number;
  /** Segundos con algún avatar en pantalla (incluye al oyente fijo de un plano compartido, que no se factura). */
  avatarVisibleSeconds?: number };

/** Duración mínima útil de una aparición del avatar: por debajo no se genera un clip (se cubre con imagen). */
export const MIN_AVATAR_CLIP_SECONDS = 3;

/**
 * Reparto del límite acumulado de avatar: qué turnos llevan avatar y cuántos segundos. Determinista.
 * - Candidatos: los turnos que la frecuencia ya elegía (mismo acumulador por hablante que el plan).
 * - Equilibrio: con dos avatares, cada presentador recibe la mitad de los segundos y de los clips.
 * - Reparto uniforme: se eligen apariciones espaciadas a lo largo del episodio (no se gasta todo al principio).
 * - Cada clip ≤ duración máxima por aparición y ≥ MIN_AVATAR_CLIP_SECONDS; nunca se pasa del total ni de los clips.
 * Devuelve null si no hay límite total ni de clips (comportamiento anterior).
 */
export function allocateAvatar(input: PlanInput): Map<string, number> | null {
  if (input.avatarTotalSeconds === undefined && input.avatarClipsMax === undefined) return null;
  const out = new Map<string, number>();
  const total = Math.max(0, input.avatarTotalSeconds ?? Infinity), clipsMax = Math.max(0, Math.floor(input.avatarClipsMax ?? Infinity));
  if (input.mode === "narracion" || input.avatarFrequency <= 0 || total < MIN_AVATAR_CLIP_SECONDS || clipsMax < 1) return out;
  const acc = { A: 1 - input.avatarFrequency, B: 1 - input.avatarFrequency };
  const cands: Record<"A" | "B", { id: string; len: number }[]> = { A: [], B: [] };
  for (const turn of input.turns) {
    acc[turn.speaker] += input.avatarFrequency;
    if (acc[turn.speaker] >= 1 - 1e-9 && input.hasAvatar[turn.speaker]) {
      acc[turn.speaker] -= 1;
      const len = Math.min(turn.seconds ?? estimateSeconds(turn.text), input.avatarMaxSeconds);
      if (len >= MIN_AVATAR_CLIP_SECONDS) cands[turn.speaker].push({ id: turn.id, len });
    }
  }
  const speakers = (["A", "B"] as const).filter((x) => cands[x].length > 0);
  if (!speakers.length) return out;
  // Reparto entre presentadores: mitad y mitad; lo que uno no puede usar pasa al otro.
  const shareSec: Record<"A" | "B", number> = { A: 0, B: 0 }, shareClips: Record<"A" | "B", number> = { A: 0, B: 0 };
  if (speakers.length === 1) { shareSec[speakers[0]] = total; shareClips[speakers[0]] = clipsMax; }
  else {
    shareClips.A = Math.ceil(clipsMax / 2); shareClips.B = Math.floor(clipsMax / 2);
    if (clipsMax === Infinity) { shareClips.A = Infinity; shareClips.B = Infinity; }
    shareSec.A = total / 2; shareSec.B = total / 2;
    for (const [x, y] of [["A", "B"], ["B", "A"]] as const) {
      const need = cands[x].reduce((n, c) => n + c.len, 0);
      if (need < shareSec[x]) { shareSec[y] += shareSec[x] - need; shareSec[x] = need; }
      if (cands[x].length < shareClips[x]) { shareClips[y] += shareClips[x] - cands[x].length; shareClips[x] = cands[x].length; }
    }
  }
  for (const x of speakers) {
    const list = cands[x];
    const maxK = Math.min(list.length, shareClips[x]);
    if (!(maxK >= 1) || shareSec[x] < MIN_AVATAR_CLIP_SECONDS) continue;
    // k apariciones espaciadas uniformemente; A empieza por el principio y B termina al final, así el avatar se reparte
    // por todo el episodio aunque cada uno tenga una sola aparición. Se toma el menor k que agota los segundos.
    const spaced = (k: number) => [...new Set(k <= 1 ? [x === "A" || speakers.length === 1 ? 0 : list.length - 1]
      : Array.from({ length: k }, (_, j) => Math.round(j * (list.length - 1) / (k - 1))))];
    let pick = spaced(1);
    for (let k = 1; k <= maxK; k++) {
      pick = spaced(k);
      if (pick.reduce((n, i) => n + list[i].len, 0) >= shareSec[x] - 1e-9) break;
    }
    let left = shareSec[x];
    for (const i of pick) {
      const len = Math.min(list[i].len, left);
      if (len < MIN_AVATAR_CLIP_SECONDS) break;
      out.set(list[i].id, Math.round(len * 100) / 100); left -= len;
    }
  }
  return out;
}

const STOP = new Set("de la el los las un una y o que en a por para con se su sus es son lo al del como más pero sus este esta eso esa muy ya no sí si le les me te nos hay fue era ser hace hoy aquí allí the of and to in is".split(" "));
export const keywords = (text: string) => [...new Set(text.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").split(/[^a-z0-9ñ]+/).filter((w) => w.length > 3 && !STOP.has(w)))];

/** Términos que anclan las búsquedas de imágenes al tema del episodio: los del tema si lo hay; si no, las palabras clave
 *  las del título (sin cifras ni fechas); si tampoco, las palabras clave repetidas del guion (empate → primera aparición). Sin ancla, una frase como «Va de salida» buscaba
 *  «salida» y traía un letrero de salida de un estacionamiento (prueba real 2026-10-28). */
export function salientTerms(topic: string, texts: string[], n = 2, title = ""): string[] {
  const words = (t: string) => keywords(t).filter((w) => !/^\d+$/.test(w));
  for (const head of [topic, title]) { const w = words(head); if (w.length) return w.slice(0, n); }
  const count = new Map<string, number>();
  for (const t of texts) for (const w of keywords(t)) count.set(w, (count.get(w) ?? 0) + 1);
  return [...count.entries()].filter(([, c]) => c >= 2).sort((a, b) => b[1] - a[1]).slice(0, n).map(([w]) => w);
}

/** Mejor recurso NO usado para el turno; puntuación = coincidencias de palabras clave; empate → id (estable). */
export function pickAsset(text: string, assets: VisualAsset[], used: Set<string>, allowRecreation: boolean): { asset: VisualAsset; score: number } | null {
  const kw = new Set(keywords(text));
  const scored = assets.filter((a) => !used.has(a.id) && (allowRecreation || a.kind !== "recreacion"))
    .map((a) => ({ asset: a, score: [...new Set([...a.tags.map((t) => t.toLowerCase()), ...keywords(a.query)])].filter((t) => kw.has(t)).length }))
    .filter((x) => x.score >= 1)
    // VERACIDAD: material real (foto/archivo) antes que una recreación; luego más coincidencias; empate → id (estable).
    .sort((x, y) => Number(x.asset.kind === "recreacion") - Number(y.asset.kind === "recreacion") || y.score - x.score || x.asset.id.localeCompare(y.asset.id));
  return scored[0] ?? null;
}

export function planEpisode(input: PlanInput): EditorialPlan {
  const shots: Shot[] = [];
  const issues: string[] = [];
  const used = new Set<string>();
  const avatarSeconds = { A: 0, B: 0 };
  let t = input.introSeconds ?? 0;
  if (t > 0) shots.push({ turn_id: null, speaker: null, kind: "titulo", start: 0, end: t, reason: "Apertura con título y cortina musical." });
  const n = input.turns.length;
  // Frecuencia: el avatar aparece en ~freq de los turnos DE CADA PARTICIPANTE, repartido de forma uniforme (un acumulador
  // determinista por hablante). Con un único acumulador, una conversación que alterna A/B con freq 0.5 daba TODAS las
  // apariciones al mismo hablante (prueba real 2026-10-28, episodio 0a482791: Valeria nunca habló a cámara).
  // Arranca de modo que el primer turno de cada uno lo presente su avatar.
  const acc = { A: 1 - input.avatarFrequency, B: 1 - input.avatarFrequency };
  // Límite acumulado: los turnos con avatar y sus segundos se deciden antes (reparto uniforme y equilibrado).
  const allocation = allocateAvatar(input);
  // Turno sin avatar ni imagen (p. ej. «Solo estudio y anfitriones»): los anfitriones siguen sentados en el estudio en
  // un plano fijo (foto, sin labios ni costo de avatar). Antes quedaba el estudio VACÍO (prueba real 2026-10-31,
  // episodio ba27b6f7: ~25 de 54 s sin nadie en pantalla).
  const seated = (["A", "B"] as const).filter((x) => input.hasAvatar[x]);
  const still = (why: string) => input.mode !== "narracion" && seated.length
    ? { kind: "estudio_quieto" as const, people: [...seated], reason: `${why}: los anfitriones en el estudio (plano fijo, sin costo de avatar).` }
    : { kind: "transicion" as const, reason: `${why}: transición.` };
  input.turns.forEach((turn, i) => {
    const dur = turn.seconds ?? estimateSeconds(turn.text);
    const start = t, end = t + dur;
    acc[turn.speaker] += input.avatarFrequency;
    // Frecuencia 0 = sin avatar (el acumulador arranca en 1 y daba igualmente el primer turno).
    const byFrequency = input.mode !== "narracion" && input.avatarFrequency > 0 && acc[turn.speaker] >= 1 - 1e-9 && input.hasAvatar[turn.speaker];
    if (byFrequency) acc[turn.speaker] -= 1;
    const wantsAvatar = allocation ? allocation.has(turn.id) : byFrequency;
    const allocated = allocation?.get(turn.id);
    const visual = () => {
      // Ilustración propia del turno (Recraft): describe ESTA intervención; nunca se reparte entre turnos.
      const own = input.assets.find((a) => a.forTurn === turn.id && !used.has(a.id));
      if (own) { used.add(own.id); return { kind: "imagen" as const, asset_id: own.id, reason: "Ilustración generada para el contenido de este turno." }; }
      const pick = pickAsset(turn.text, input.assets.filter((a) => !a.forTurn), used, input.recreations);
      if (pick) {
        used.add(pick.asset.id);
        const kind: ShotKind = pick.asset.kind === "recreacion" ? "recreacion" : pick.asset.kind === "archivo" ? "archivo" : "imagen";
        return { kind, asset_id: pick.asset.id, ...(kind === "recreacion" ? { label: "Recreación" as const } : kind === "archivo" ? { label: "Archivo" as const } : {}), reason: `Imagen relacionada con el turno (${pick.score.toFixed(0)} coincidencias).` };
      }
      // Sin imagen propia del turno: una imagen del TEMA aún no usada (encontrada por la búsqueda del tema), nunca una
      // ajena. Solo si tampoco la hay, el plano queda en transición.
      const topic = new Set((input.topicTerms ?? []).map((w) => w.toLowerCase()));
      const onTopic = topic.size === 0 ? undefined : input.assets
        .filter((a) => a.kind !== "recreacion" && !a.forTurn && !used.has(a.id) && a.tags.some((tag) => topic.has(tag.toLowerCase())))
        .sort((x, y) => x.id.localeCompare(y.id))[0];
      if (onTopic) {
        used.add(onTopic.id);
        const kind: ShotKind = onTopic.kind === "archivo" ? "archivo" : "imagen";
        return { kind, asset_id: onTopic.id, ...(kind === "archivo" ? { label: "Archivo" as const } : {}), reason: "Imagen del tema del episodio (el turno no tiene imagen propia)." };
      }
      return null;
    };
    let shot: Omit<Shot, "turn_id" | "speaker" | "start" | "end">;
    if (input.mode === "narracion") {
      shot = visual() ?? { kind: "transicion", reason: "Sin imagen relacionada sin repetir: se usa un plano de transición (no una imagen ajena)." };
    } else if (wantsAvatar) {
      const capped = Math.min(dur, input.avatarMaxSeconds, allocated ?? Infinity);
      if (input.mode === "dialogo" && input.hasAvatar.A && input.hasAvatar.B) {
        // Estudio compartido (2026-10-28): plano general de los dos sentados a la mesa para abrir, cerrar, cambiar de bloque,
        // reaccionar o discrepar; el resto, primer plano de quien habla en su asiento (misma posición que en el general).
        // El «sobre el hombro» (oyente oscuro y desenfocado encima del otro) se retiró: parecía dos retratos superpuestos.
        const kind: ShotKind = (turn.kind === "reaccion" || turn.kind === "apertura" || turn.kind === "cierre" || turn.kind === "transicion" || turn.kind === "desacuerdo") ? "two_shot" : turn.speaker === "A" ? "avatar_a" : "avatar_b";
        shot = { kind, facing: turn.speaker, reason: kind === "two_shot" ? "Plano general: los dos en el mismo estudio, a cada lado de la mesa." : "Primer plano de quien habla, en su asiento." };
      } else shot = { kind: turn.speaker === "A" ? "avatar_a" : "avatar_b", reason: "El avatar presenta este turno." };
      // Duración máxima por aparición: el resto del turno pasa a imagen relacionada (la voz sigue).
      // Con límite acumulado el corte es exacto (nunca se factura de más); sin él, la tolerancia de siempre.
      if (capped < dur - (allocated !== undefined ? 1e-6 : 0.05)) {
        shots.push({ turn_id: turn.id, speaker: turn.speaker, start, end: start + capped, ...shot });
        avatarSeconds[turn.speaker] += capped;
        if (shot.kind === "two_shot") avatarSeconds[turn.speaker === "A" ? "B" : "A"] += capped;
        const rest = visual() ?? still("Resto del turno sin imagen relacionada");
        const why = allocated !== undefined && allocated < Math.min(dur, input.avatarMaxSeconds) - 0.05 ? "Límite acumulado de avatar del episodio" : `Límite de ${input.avatarMaxSeconds}s por aparición`;
        shots.push({ turn_id: turn.id, speaker: turn.speaker, start: start + capped, end, ...rest, reason: `${why}; ${rest.reason}` });
        t = end; return;
      }
      avatarSeconds[turn.speaker] += dur;
      if (shot.kind === "two_shot") avatarSeconds[turn.speaker === "A" ? "B" : "A"] += dur;
    } else {
      shot = visual() ?? still("Sin imagen relacionada sin repetir (no se fuerza otra aparición de pago)");
    }
    // Plano/contraplano: A siempre a la izquierda y B a la derecha (también en los primeros planos), así que dos primeros
    // planos seguidos de hablantes distintos mantienen la continuidad de posiciones y no necesitan un plano intermedio.
    shots.push({ turn_id: turn.id, speaker: turn.speaker, start, end, ...shot });
    t = end;
    if (i === n - 1 && used.size === 0 && input.mode === "narracion" && input.assets.length > 0) issues.push("Ninguna imagen relacionada: revisa las búsquedas visuales.");
  });
  const ids = shots.filter((s) => s.asset_id).map((s) => s.asset_id!);
  if (new Set(ids).size !== ids.length) issues.push("Imagen repetida en el plan.");
  const onCamera = shots.filter((s) => isAvatarShot(s.kind));
  const avatarBillableSeconds = Math.round(onCamera.reduce((n, s) => n + (s.end - s.start), 0) * 100) / 100;
  if (input.avatarTotalSeconds !== undefined && avatarBillableSeconds > input.avatarTotalSeconds + 0.01) issues.push("El plan supera el límite acumulado de avatar.");
  if (input.avatarClipsMax !== undefined && onCamera.length > input.avatarClipsMax) issues.push("El plan supera el máximo de clips de avatar.");
  return { shots, issues, avatarSeconds, assetsUsed: ids, avatarBillableSeconds, avatarClips: onCamera.length,
    avatarVisibleSeconds: Math.round((avatarSeconds.A + avatarSeconds.B) * 100) / 100 };
}

/** Plano con clip de avatar hablando (lo que HeyGen genera y cobra). */
export const isAvatarShot = (k: ShotKind) => k === "avatar_a" || k === "avatar_b" || k === "two_shot" || k === "over_shoulder";

/** Comprobaciones del plan (pruebas y QC): continuidad temporal, etiquetas de recreación, sin repeticiones. */
export function planIssues(plan: EditorialPlan): string[] {
  const out: string[] = [...plan.issues];
  for (let i = 1; i < plan.shots.length; i++) if (Math.abs(plan.shots[i].start - plan.shots[i - 1].end) > 1e-6) out.push(`Hueco/solape entre planos ${i - 1} y ${i}.`);
  for (const s of plan.shots) if (s.kind === "recreacion" && s.label !== "Recreación") out.push(`Recreación sin etiqueta en ${s.turn_id}.`);
  return out;
}

/** Pistas de que un texto habla del pasado (su ilustración es una reconstrucción → «Recreación»). */
export const PAST_RE = /\b(antigu|histori|siglo|milenio|civilizaci|imperio|mesopotam|sumer|babilon|asiri|egipci|fara[oó]n|roman|griego|maya|azteca|inca|medieval|prehist|tablilla|cuneiform|arqueol|ruina|templo|zigurat)/i;
/**
 * Época visual del episodio. Episodio real 51883d1c («Vida después de la visa»): 27 ilustraciones de ruinas y arcos,
 * porque todo episodio se ilustraba como documental histórico (referencias de estilo de un zigurat y un museo, y una lista
 * negativa que prohibía aviones, coches y teléfonos). «historica» solo si el tema, o al menos un tercio de los turnos,
 * habla del pasado; si no, «actual».
 */
export function topicEra(topic: string, texts: string[]): "historica" | "actual" {
  if (PAST_RE.test(topic)) return "historica";
  return texts.length && texts.filter((t) => PAST_RE.test(t)).length * 3 >= texts.length ? "historica" : "actual";
}
/** Encuadres que se alternan turno a turno: dos ilustraciones seguidas nunca comparten composición. */
export const SHOT_VARIETY = [
  "wide establishing shot",
  "medium shot of people in a candid everyday moment",
  "close-up of a meaningful object, shallow depth of field",
  "over-the-shoulder view of a person doing an everyday task",
  "street-level scene with depth and movement",
  "interior scene with warm window light",
  "symbolic still life on a table",
  "high-angle view of the place",
] as const;
/** Lista negativa de un episodio de actualidad: lo antiguo no aparece y lo moderno (aviones, teléfonos…) sí puede. */
export const NEGATIVE_ACTUAL = "text, letters, captions, watermarks, logos, ancient ruins, pyramids, ziggurats, stone arches, temples, museum display cases, archaeological artifacts, holiday decorations, clothing catalog, product photos";

