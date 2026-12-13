/**
 * Podcast 3.0 — pruebas de render de punta a punta con proveedores SIMULADOS (requiere ffmpeg; USD 0).
 * NO prueban proveedores reales: prueban nuestra orquestación, mezcla, composición, sincronía, costos y reintentos.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, stat, copyFile, rm } from "node:fs/promises";
import { readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import path from "node:path";
import { StudioSpec, STUDIO_VERSION } from "./spec";
import { runEpisode, MemoryRunGuard, DuplicateRunError, preflight, PaidArtifactMissingError, stillListeners, type ArtifactStore } from "./pipeline";
import { MemoryLedger, UnauthorizedChargeError, UncertainChargeError } from "./cost";
import { mockProviders } from "./mocks";
import { ebur128, readPcm, rmsDb, ffprobeDuration } from "./ffmpeg";
import { bundledV2Music, ensureBundledMusic } from "./music-library";
import { licensedMusic } from "../v2/narrate-v2";

const MUSIC = path.join(tmpdir(), "p30-test-music");
const probe = (f: string) => JSON.parse(spawnSync("ffprobe", ["-v", "error", "-show_entries", "stream=codec_type,codec_name,width,height:format=duration", "-of", "json", f], { encoding: "utf8" }).stdout);
const base = { version: STUDIO_VERSION, language: "es", format: "16:9", audio_export: "mp3", budget_usd: 5, target_minutes: 1 };
const A = StudioSpec.parse({ ...base, mode: "narracion", title: "Señal Wow", script: "En 1977 el radiotelescopio Big Ear registró una señal intensa.\n\nEl astrónomo Jerry Ehman escribió Wow en el margen de la impresión.\n\nLa señal nunca volvió a detectarse en Sagitario.",
  participants: [{ id: "A", name: "Narrador", voice_id: "vozNarradorA" }, { id: "B", name: "Voz 2", voice_id: "vozNarradorB" }], visual: { recreations: true }, music: { enabled: true, mood: "misterio", stings: true } });
const B = StudioSpec.parse({ ...base, mode: "avatar", title: "Volcanes", script: "Hola, hoy hablamos de volcanes y su lava ardiente.\n\nEl volcán Olympus Mons está en Marte y es enorme.\n\nLos volcanes crean islas como Hawái.\n\nGracias por ver este episodio sobre volcanes.",
  participants: [{ id: "A", name: "Hans", voice_id: "vozHansSint", avatar: { kind: "existente", avatar_id: "av-hans" } }], visual: { avatar_frequency: 0.5, avatar_max_seconds: 3, recreations: false }, music: { enabled: true, mood: "documental" } });
const C = StudioSpec.parse({ ...base, mode: "dialogo", format: "9:16", title: "Europa", script: "Ana: Bienvenidos, hoy hablamos de Europa con Luis.\nLuis: Gracias Ana, Europa es fascinante.\nAna: ¿Por qué buscar vida en Europa?\nLuis: Porque bajo su hielo hay un océano de agua.\nAna: ¡Increíble!\nLuis: Es un candidato, no una prueba.",
  participants: [{ id: "A", name: "Ana", voice_id: "vozAnaHost", avatar: { kind: "existente", avatar_id: "av-ana" } }, { id: "B", name: "Luis", voice_id: "vozLuisInv", avatar: { kind: "existente", avatar_id: "av-luis" } }],
  visual: { avatar_frequency: 1, avatar_max_seconds: 30, set: "neon" }, music: { enabled: true, mood: "auto" } });

async function render(spec: StudioSpec, opts: { providers?: ReturnType<typeof mockProviders>; ledger?: MemoryLedger; authorizedUsd?: number | null; episode?: string; guard?: MemoryRunGuard; artifacts?: ArtifactStore } = {}) {
  const providers = opts.providers ?? mockProviders({ tonesOnly: true });
  const ledger = opts.ledger ?? new MemoryLedger();
  const dir = await mkdtemp(path.join(tmpdir(), "p30-render-"));
  const r = await runEpisode(spec, { owner: "u1", episode: opts.episode ?? "ep", dir, providers, ledger, guard: opts.guard ?? new MemoryRunGuard(), authorizedUsd: opts.authorizedUsd === undefined ? 5 : opts.authorizedUsd, small: true, musicDir: MUSIC, artifacts: opts.artifacts });
  return { r, providers, ledger };
}
const gapsDb = async (file: string, timeline: { start: number; end: number }[]) => {
  const pcm = await readPcm(file, 16000);
  const gaps = timeline.slice(0, -1).map((e, i) => [e.end + 0.06, timeline[i + 1].start - 0.04]).filter(([a, b]) => b - a > 0.15);
  return gaps.map(([a, b]) => rmsDb(pcm, 16000, a, b)).reduce((s, x) => s + x, 0) / gaps.length;
};

test("música: biblioteca propia generada con LICENSES.md, reconocida por Podcast 2.x (sin PODCAST_MUSIC_DIR)", { timeout: 300_000 }, async () => {
  await ensureBundledMusic(MUSIC);
  const v2 = await bundledV2Music(MUSIC);
  assert.equal(licensedMusic(v2).length, v2.library.length);
  assert.ok(v2.library.some((l) => l.moods.includes("suspense")));
  const q = await ebur128(path.join(MUSIC, "atomivid-misterio.wav"));
  assert.ok(q.lufs > -16 && q.lufs < -12 && q.clipped === 0, JSON.stringify(q));
});

test("modo A: narración 2 voces alternadas, imágenes sin repetir, música presente en pausas, −16 LUFS, TP ≤ −1, sincronía A/V, MP3", { timeout: 600_000 }, async () => {
  const { r, providers } = await render(A);
  assert.deepEqual(providers.calls.tts.map((c) => c.split(":")[0]), ["vozNarradorA", "vozNarradorB", "vozNarradorA"], "voces alternadas por párrafo");
  const assets = r.plan.shots.filter((s) => s.asset_id).map((s) => s.asset_id);
  assert.equal(new Set(assets).size, assets.length, "sin imágenes repetidas");
  assert.ok(r.plan.shots.filter((s) => s.kind === "recreacion").every((s) => s.label === "Recreación"));
  const q = await ebur128(r.mp4!);
  assert.ok(Math.abs(q.lufs + 16) <= 1, `LUFS ${q.lufs}`); assert.ok(q.truePeak <= -1, `TP ${q.truePeak}`); assert.equal(q.clipped, 0);
  const p = probe(r.mp4!); const v = p.streams.find((s: { codec_type: string }) => s.codec_type === "video"), a = p.streams.find((s: { codec_type: string }) => s.codec_type === "audio");
  assert.equal(v.codec_name, "h264"); assert.equal(a.codec_name, "aac"); assert.equal(v.width, 640);
  const vd = await ffprobeDuration(r.mp4!); const ad = r.timeline[r.timeline.length - 1].end;
  assert.ok(vd >= ad, "el video no corta la última voz");
  assert.equal(probe(r.audio).streams[0].codec_name, "mp3");
  // Música: la misma producción con música apagada tiene silencio en las pausas; con música, energía clara.
  const off = await render(StudioSpec.parse({ ...A, music: { ...A.music, enabled: false } }));
  const on = await gapsDb(r.mp4!, r.timeline), silent = await gapsDb(off.r.mp4!, off.r.timeline);
  assert.ok(on > -45 && on - silent > 15, `pausas con música ${on.toFixed(1)} dBFS vs sin música ${silent.toFixed(1)} dBFS`);
  assert.equal(off.r.musicTrack, null); assert.equal(r.musicTrack, "atomivid-misterio.wav");
});

test("modo B: avatar por segmento con tope de duración y frecuencia; reintento completo no vuelve a pagar (caché idempotente)", { timeout: 600_000 }, async () => {
  const ledger = new MemoryLedger(), providers = mockProviders({ tonesOnly: true });
  const { r } = await render(B, { ledger, providers });
  const av = r.plan.shots.filter((s) => s.kind === "avatar_a");
  assert.equal(av.length, providers.calls.avatar.length, "un clip de avatar por aparición");
  assert.equal(av.length, 2, "50 % de 4 turnos");
  assert.ok(av.every((s) => s.end - s.start <= 3 + 1e-6), "duración máxima por aparición");
  const t1 = r.timeline.find((t) => t.turn_id === av[0].turn_id)!;
  assert.ok(Math.abs(av[0].start - t1.start) < 1e-6, "el avatar empieza con la voz de su turno (sincronía labial)");
  const spent = r.spentUsd, calls = providers.calls.avatar.length + providers.calls.tts.length;
  const again = await render(B, { ledger, providers });
  assert.equal(again.r.paidOps, 0); assert.ok(again.r.reusedOps >= calls);
  assert.equal(providers.calls.avatar.length + providers.calls.tts.length, calls, "sin llamadas nuevas");
  assert.equal(again.r.spentUsd, spent, "sin doble cobro");
});

test("modo C: dos voces, plano general + primeros planos en el estudio compartido, 9:16; fallo incierto del avatar bloquea reintento sin doble cobro", { timeout: 600_000 }, async () => {
  const { r, providers } = await render(C);
  assert.deepEqual([...new Set(providers.calls.tts.map((c) => c.split(":")[0]))].sort(), ["vozAnaHost", "vozLuisInv"]);
  const kinds = new Set(r.plan.shots.map((s) => s.kind));
  assert.ok(kinds.has("two_shot") && (kinds.has("avatar_a") || kinds.has("avatar_b")), [...kinds].join());
  assert.ok(!kinds.has("over_shoulder"), "sin plano «sobre el hombro» (oyente superpuesto)");
  const v = probe(r.mp4!).streams.find((s: { codec_type: string }) => s.codec_type === "video");
  assert.deepEqual([v.width, v.height], [360, 640]);
  assert.ok((await stat(r.mp4!)).size > 10_000);
  const ledger = new MemoryLedger(), flaky = mockProviders({ tonesOnly: true, failAvatarTimes: 1 });
  await assert.rejects(render(C, { ledger, providers: flaky, episode: "ep-c2" }), /tiempo de espera/);
  assert.equal([...ledger.rows.values()].filter((x) => x.state === "uncertain").length, 1);
  assert.equal([...ledger.rows.values()].filter((x) => x.state === "reserved").length, 0, "nada queda reservado sin conciliar");
  const before = flaky.calls.avatar.length;
  await assert.rejects(render(C, { ledger, providers: flaky, episode: "ep-c2" }), UncertainChargeError);
  assert.equal(flaky.calls.avatar.length, before, "no se vuelve a llamar al proveedor");
});

test("control de costos: sin autorización suficiente no hay ninguna llamada; ejecución duplicada rechazada; rechazo de voz liberado y reintentado", { timeout: 600_000 }, async () => {
  const p0 = mockProviders({ tonesOnly: true });
  await assert.rejects(render(B, { providers: p0, authorizedUsd: 0.001 }), UnauthorizedChargeError);
  assert.equal(p0.calls.tts.length + p0.calls.avatar.length, 0);
  const pf = await preflight(B, mockProviders({ tonesOnly: true }));
  // voz, avatar, imágenes (Recraft), verificación (Anthropic), video y render.
  assert.ok(pf.estimate.totalUsd > 0 && pf.estimate.lines.length === 6, pf.estimate.lines.map((l) => l.concept).join());
  assert.ok(pf.estimate.lines.some((l) => l.concept === "imagenes" && l.provider === "Recraft" && l.usd > 0), "la estimación incluye Recraft");
  const guard = new MemoryRunGuard();
  const [x, y] = await Promise.allSettled([render(A, { guard, episode: "dup" }), render(A, { guard, episode: "dup" })]);
  assert.equal([x, y].filter((s) => s.status === "rejected" && s.reason instanceof DuplicateRunError).length, 1);
  assert.equal([x, y].filter((s) => s.status === "fulfilled").length, 1);
  const ledger = new MemoryLedger(), rej = mockProviders({ tonesOnly: true, failTtsRejectTimes: 1 });
  await assert.rejects(render(A, { ledger, providers: rej, episode: "rej" }), /sin cargo/);
  assert.equal([...ledger.rows.values()].filter((r) => r.state === "released").length, 1);
  const ok = await render(A, { ledger, providers: rej, episode: "rej" });
  assert.ok(ok.r.mp4);
});

// ── Cierre de auditoría Podcast V3 (USD 0, proveedores SIMULADOS) ─────────────────────────────────────────────

const grayFrame = (file: string, n: number, w: number, h: number) => spawnSync("ffmpeg", ["-v", "error", "-i", file, "-vf", `select=eq(n\\,${n})`, "-frames:v", "1", "-s", `${w}x${h}`, "-f", "rawvideo", "-pix_fmt", "gray", "-"], { maxBuffer: 1 << 24 }).stdout as Buffer;

test("modo A solo audio: entrega solo el audio — sin imágenes, sin planos, sin MP4", { timeout: 600_000 }, async () => {
  const audioOnly = StudioSpec.parse({ ...A, output: "audio", visual: { ...A.visual, provider: "solo_set", recreations: false } });
  const { r, providers } = await render(audioOnly);
  assert.equal(r.mp4, null, "no se genera video");
  assert.equal(r.shotFiles.length, 0, "no se renderiza ningún plano");
  assert.equal(providers.calls.images.length + providers.calls.recreate.length + providers.calls.avatar.length, 0, "ni búsquedas de imágenes ni recreaciones ni avatar");
  assert.equal(providers.calls.tts.length, 3);
  const p = probe(r.audio);
  assert.equal(p.streams.length, 1); assert.equal(p.streams[0].codec_name, "mp3");
  const q = await ebur128(r.audio);
  assert.ok(Math.abs(q.lufs + 16) <= 1 && q.truePeak <= -1 && q.clipped === 0, JSON.stringify(q));
  assert.equal(r.musicTrack, "atomivid-misterio.wav");
});

test("modo C: quien escucha en el plano general se mueve (cámara sutil), no es un fotograma congelado", { timeout: 600_000 }, async () => {
  const { r } = await render(C, { episode: "ep-listener" });
  const W = 360, H = 640;
  const idx = r.plan.shots.findIndex((s, i) => s.kind === "two_shot" && (s.end - s.start) > 1.6 && r.shotFiles[i]);
  assert.ok(idx >= 0, "hay un plano general con duración suficiente");
  const shot = r.plan.shots[idx], file = r.shotFiles[idx];
  const frames = Number(spawnSync("ffprobe", ["-v", "error", "-count_frames", "-select_streams", "v", "-show_entries", "stream=nb_read_frames", "-of", "csv=p=0", file], { encoding: "utf8" }).stdout.trim());
  // Región de quien escucha (9:16: hablante arriba o abajo según el lado); se evitan fundidos y subtítulos.
  const speakerFirst = shot.speaker === "A"; // C no invierte lados
  const [y0, y1] = speakerFirst ? [Math.round(H * 0.53), Math.round(H * 0.74)] : [Math.round(H * 0.11), Math.round(H * 0.44)];
  const a = grayFrame(file, 8, W, H), b = grayFrame(file, frames - 9, W, H);
  let changed = 0, total = 0;
  for (let y = y0; y < y1; y++) for (let x = Math.round(W * 0.12); x < Math.round(W * 0.88); x++) { total++; if (Math.abs(a[y * W + x] - b[y * W + x]) > 8) changed++; }
  // 0,2 %: el borde de la guarda de mesa baja/agranda a la persona sintética (cuerpo corto) y mueve el umbral original (0,5 %); un fotograma congelado da 0 %.
  assert.ok(changed / total > 0.002, `quien escucha cambió en ${(100 * changed / total).toFixed(2)} % de sus píxeles`);
  assert.ok(changed / total < 0.6, "movimiento sutil, no un corte");
});

test("avatar desde foto: la subida al proveedor pasa por el libro — un reintento no vuelve a subir ni cobrar", { timeout: 600_000 }, async () => {
  const foto = StudioSpec.parse({ ...B, participants: [{ ...B.participants[0], avatar: { kind: "foto", photo_path: "u1/podcast-studio/photos/x.jpg", consent: { given: true, at: "2026-10-23T00:00:00Z", text: "Consentimiento expreso de prueba" } } }] });
  const ledger = new MemoryLedger(), providers = mockProviders({ tonesOnly: true });
  await render(foto, { ledger, providers, episode: "ep-foto" });
  assert.equal(providers.calls.prepare.length, 1);
  assert.ok(providers.calls.avatar.every((c) => c.startsWith("asset:mock-")), "los clips usan la referencia preparada");
  assert.ok([...ledger.rows.values()].some((x) => x.op === "avatar_prepare" && x.state === "settled"));
  await render(foto, { ledger, providers, episode: "ep-foto" });
  assert.equal(providers.calls.prepare.length, 1, "reintento: la foto no se vuelve a subir");
});

test("barreras previas: saldo insuficiente o presupuesto menor que la estimación → cero llamadas de pago", { timeout: 600_000 }, async () => {
  const { ProviderNotReadyError } = await import("./pipeline");
  const { BudgetExceededError } = await import("./cost");
  const p1 = { ...mockProviders({ tonesOnly: true }), readiness: async () => "HeyGen: saldo USD 0.00" };
  const ledger = new MemoryLedger();
  await assert.rejects(render(B, { providers: p1, ledger, episode: "ep-saldo" }), ProviderNotReadyError);
  assert.equal(p1.calls.tts.length + p1.calls.avatar.length, 0); assert.equal(ledger.rows.size, 0, "nada reservado");
  const p2 = mockProviders({ tonesOnly: true });
  await assert.rejects(render(StudioSpec.parse({ ...B, budget_usd: 0.01 }), { providers: p2, episode: "ep-tope" }), BudgetExceededError);
  assert.equal(p2.calls.tts.length + p2.calls.avatar.length, 0);
});

test("cuota diaria de llamadas: la verificación previa recibe solo las llamadas que faltan (lo liquidado se reutiliza)", { timeout: 600_000 }, async () => {
  // P2 real 2026-10-28: la cuota de voz se agotó en el 7.º de 14 turnos, después de pagar 6. La verificación previa
  // ahora cuenta las llamadas nuevas por proveedor; en un reintento descuenta las ya liquidadas.
  const { ProviderNotReadyError } = await import("./pipeline");
  const ledger = new MemoryLedger();
  const seen: { ttsCalls?: number; avatarCalls?: number;ttsChars:number;ttsUsd:number }[] = [];
  const capture = (p: ReturnType<typeof mockProviders>) => ({ ...p, readiness: async (n: { ttsCalls?: number; avatarCalls?: number;ttsChars:number;ttsUsd:number }) => { seen.push(n); return "elevenlabs: daily request quota"; } });
  await assert.rejects(render(B, { providers: capture(mockProviders({ tonesOnly: true })) as never, ledger, episode: "ep-cuota" }), ProviderNotReadyError);
  const turns = seen[0].ttsCalls!;
  assert.ok(turns > 2, `una llamada por turno (${turns})`); assert.ok(seen[0].avatarCalls! > 0, "los clips de avatar cuentan");
  assert.equal(ledger.rows.size, 0, "rechazado antes del primer cargo");
  // Un intento que paga 2 voces y se corta en la 3.ª: el reintento solo pide cupo para las que faltan.
  await assert.rejects(render(B, { providers: mockProviders({ tonesOnly: true, rejectTtsCall: 3 }), ledger, episode: "ep-cuota" }));
  await assert.rejects(render(B, { providers: capture(mockProviders({ tonesOnly: true })) as never, ledger, episode: "ep-cuota" }), ProviderNotReadyError);
  assert.equal(seen[1].ttsCalls, turns - 2);
  assert.ok(seen[1].ttsChars < seen[0].ttsChars,"settled voices must not request prepaid characters again");
  assert.ok(seen[1].ttsUsd < seen[0].ttsUsd,"settled voices must not request their synthesis cost again");
});

/** Almacén de lo pagado en disco (en el worker real: Supabase Storage). Simula que el runner siguiente es OTRA máquina. */
async function diskArtifacts(): Promise<ArtifactStore & { puts: number }> {
  const root = await mkdtemp(path.join(tmpdir(), "p30-paid-"));
  const st = { puts: 0, async put(key: string, local: string) { st.puts++; const ref = `store:${key.slice(0, 24)}${path.extname(local)}`; await copyFile(local, path.join(root, ref.slice(6))); return ref; },
    async get(ref: string, dest: string) { await copyFile(path.join(root, ref.slice(6)), dest); } };
  return st;
}

test("reintento en OTRO runner: lo pagado (voz y clips) se recupera del almacén — cero llamadas y cero USD nuevos", { timeout: 600_000 }, async () => {
  const ledger = new MemoryLedger(), providers = mockProviders({ tonesOnly: true }), artifacts = await diskArtifacts();
  const first = await render(B, { ledger, providers, artifacts, episode: "ep-runner" });
  const calls = providers.calls.tts.length + providers.calls.avatar.length;
  // Guion visual y verificación son pagos SIN archivo (su resultado es el veredicto, guardado en el libro).
  const noFile = [...ledger.rows.values()].filter((x) => x.op === "guion_visual" || x.op === "verificacion").length;
  assert.equal(artifacts.puts, first.r.paidOps - noFile, "todo lo pagado con archivo queda en el almacén");
  await rm(path.dirname(first.r.mp4!), { recursive: true, force: true }); // el runner anterior desaparece
  const second = await render(B, { ledger, providers, artifacts, episode: "ep-runner" });
  assert.equal(second.r.paidOps, 0); assert.equal(providers.calls.tts.length + providers.calls.avatar.length, calls, "sin llamadas nuevas");
  assert.equal(second.r.spentUsd, first.r.spentUsd, "sin cargo nuevo");
  assert.ok((await stat(second.r.mp4!)).size > 10_000);
  // Sin almacén (ruta local de otro runner): falla claro y NO vuelve a pagar.
  const l2 = new MemoryLedger(), p2 = mockProviders({ tonesOnly: true });
  const a = await render(B, { ledger: l2, providers: p2, episode: "ep-legacy" });
  await rm(path.dirname(a.r.mp4!), { recursive: true, force: true });
  const n2 = p2.calls.tts.length + p2.calls.avatar.length;
  await assert.rejects(render(B, { ledger: l2, providers: p2, episode: "ep-legacy" }), PaidArtifactMissingError);
  assert.equal(p2.calls.tts.length + p2.calls.avatar.length, n2, "nunca se repaga lo que no se encuentra");
});

test("duraciones reales mayores que la estimación: se para ANTES de pedir clips de avatar; al ampliar el monto, la voz se reutiliza", { timeout: 600_000 }, async () => {
  const providers = mockProviders({ tonesOnly: true, ttsStretch: 2.5 }), ledger = new MemoryLedger(), artifacts = await diskArtifacts();
  const B2 = StudioSpec.parse({ ...B, visual: { ...B.visual, avatar_max_seconds: 60 } }); // sin tope corto: el clip dura lo que la voz real
  const pf = await preflight(B2, providers);
  const exact = Math.round((pf.estimate.totalUsd - pf.estimate.lines.find((l) => l.concept === "render")!.usd) * 1e4) / 1e4;
  const { BudgetExceededError } = await import("./cost");
  await assert.rejects(render(B2, { ledger, providers, artifacts, authorizedUsd: exact, episode: "ep-real" }), BudgetExceededError);
  assert.equal(providers.calls.avatar.length, 0, "ningún clip pedido sin presupuesto para terminar");
  const tts = providers.calls.tts.length; assert.ok(tts > 0);
  const ok = await render(B2, { ledger, providers, artifacts, authorizedUsd: 5, episode: "ep-real" });
  assert.equal(providers.calls.tts.length, tts, "la voz pagada se reutiliza");
  assert.ok(ok.r.mp4 && providers.calls.avatar.length > 0);
});

test("modo C: fallo al leer la foto fija DESPUÉS de pagar voz y clips → reintento del mismo episodio sin llamadas ni cargos nuevos", { timeout: 600_000 }, async () => {
  // Caso real P2 (episodio 0de4b445): 8 voces + 1 clip pagados, luego «FOTO» al leer la foto fija del oyente.
  const ledger = new MemoryLedger(), providers = mockProviders({ tonesOnly: true }), artifacts = await diskArtifacts();
  const realStill = providers.avatar.still.bind(providers.avatar);
  let broken = true;
  providers.avatar.still = async (ref: string, dest: string) => { if (broken) throw new Error("FOTO"); return realStill(ref, dest); };
  await assert.rejects(render(C, { ledger, providers, artifacts, episode: "ep-foto" }), /FOTO/);
  const ttsPaid = providers.calls.tts.length, clipsPaid = providers.calls.avatar.length;
  assert.ok(ttsPaid > 0 && clipsPaid > 0, "voz y al menos un clip ya pagados antes del fallo");
  const before = new Map([...ledger.rows].map(([k, r]) => [k, JSON.stringify(r)]));
  broken = false; // arreglo desplegado (foto en el bucket correcto)
  const retry = await render(C, { ledger, providers, artifacts, episode: "ep-foto" });
  assert.equal(providers.calls.tts.length, ttsPaid, "ninguna voz se vuelve a pedir");
  assert.equal(providers.calls.avatar.length, clipsPaid + (retry.r.paidOps), "solo se piden los clips que faltaban");
  assert.ok(retry.r.mp4 && (await stat(retry.r.mp4)).size > 10_000, "el episodio se completa");
  for (const [k, r] of before) assert.equal(JSON.stringify(ledger.rows.get(k)), r, `operación pagada ${k} reutilizada sin cambios (sin segundo cobro)`);
  const newRows = [...ledger.rows.keys()].filter((k) => !before.has(k));
  assert.equal(newRows.length, retry.r.paidOps, "las únicas operaciones nuevas son las que faltaban");
  assert.ok(newRows.every((k) => !/tts|voz|voice/i.test(k)), `sin voz nueva: ${newRows.join(",")}`);
});

test("P2 real reproducido: guion de 8 turnos, mismo avatar existente para A y B; «FOTO» tras pagar 8 voces y clips → reintento del mismo episodio: 8 voces reutilizadas, clips pagados reutilizados, «ready» con MP4 y MP3 reproducibles y firmables", { timeout: 900_000 }, async () => {
  const P2 = StudioSpec.parse({ ...base, mode: "dialogo", title: "Prueba real P2", script: "Ana: ¿De verdad un cometa puede venir de otra estrella?\nLuis: Sí, y lo sabemos por su velocidad: ningún objeto ligado al Sol va tan rápido.\nAna: ¿Y no podría ser un error de medición?\nLuis: Lo midieron varios observatorios durante semanas. Los datos coinciden.\nAna: Entonces, ¿qué nos dice de su origen?\nLuis: Que los sistemas planetarios expulsan restos, y algunos cruzan el espacio durante millones de años.\nAna: Me cuesta imaginarlo. ¿Volverá?\nLuis: No. Va de salida, y nunca más lo veremos.",
    participants: [{ id: "A", name: "Ana", voice_id: "CeFSZuaHs4SxcBxb9nCr", avatar: { kind: "existente", avatar_id: "av-hans" } }, { id: "B", name: "Luis", voice_id: "vozLuisInv", avatar: { kind: "existente", avatar_id: "av-hans" } }],
    visual: { avatar_frequency: 0.5, avatar_max_seconds: 20, recreations: false }, music: { enabled: true, mood: "auto" } });
  const ledger = new MemoryLedger(), providers = mockProviders({ tonesOnly: true }), artifacts = await diskArtifacts();
  const realStill = providers.avatar.still.bind(providers.avatar);
  let broken = true;
  providers.avatar.still = async (ref: string, dest: string) => { if (broken) throw new Error("FOTO"); return realStill(ref, dest); };
  await assert.rejects(render(P2, { ledger, providers, artifacts, episode: "0de4b445" }), /FOTO/);
  assert.equal(providers.calls.tts.length, 8, "8 voces pagadas antes del fallo (como en producción)");
  const clipsBefore = providers.calls.avatar.length; assert.ok(clipsBefore >= 1, "al menos un clip de avatar pagado antes del fallo");
  const before = new Map([...ledger.rows].map(([k, r]) => [k, JSON.stringify(r)]));
  const settledBefore = [...ledger.rows.values()].filter((r) => r.state === "settled");
  assert.ok(settledBefore.length >= 9 && [...ledger.rows.values()].every((r) => r.state === "settled"), "todo lo pagado quedó asentado; nada incierto ni reservado");

  broken = false; // la foto fija se lee del bucket correcto
  const retry = await render(P2, { ledger, providers, artifacts, episode: "0de4b445" });
  assert.equal(providers.calls.tts.length, 8, "reintento: cero voces nuevas (las 8 se reutilizan)");
  for (const [k, r] of before) assert.equal(JSON.stringify(ledger.rows.get(k)), r, `operación pagada ${k} reutilizada sin cambios`);
  const newKeys = [...ledger.rows.keys()].filter((k) => !before.has(k));
  assert.equal(providers.calls.avatar.length - clipsBefore, newKeys.length, "solo se piden los clips que aún no existían; ninguno pagado se repite");
  assert.ok(newKeys.every((k) => ledger.rows.get(k)!.provider !== providers.tts.name), "ninguna operación de voz nueva");
  assert.equal(retry.r.paidOps, newKeys.length);
  console.log("P2_SIM", JSON.stringify({ voicesFirstRun: 8, clipsFirstRun: clipsBefore, settledReusedOps: before.size, voicesOnRetry: providers.calls.tts.length - 8, newClipsOnRetry: newKeys.length }));

  // «ready»: el pipeline entrega MP4 y audio decodificables (lo que el worker sube y la app firma).
  assert.ok(retry.r.ok && retry.r.mp4 && retry.r.audio);
  const probe = (f: string) => JSON.parse(spawnSync("ffprobe", ["-v", "error", "-show_entries", "stream=codec_type,codec_name:format=duration", "-of", "json", f], { encoding: "utf8" }).stdout);
  const v = probe(retry.r.mp4!), a = probe(retry.r.audio);
  assert.ok(v.streams.some((x: { codec_type: string }) => x.codec_type === "video") && v.streams.some((x: { codec_type: string }) => x.codec_type === "audio"), "MP4 con video y audio");
  assert.ok(Number(v.format.duration) > 10 && Number(a.format.duration) > 10, "MP4 y MP3 con duración real");
  const dec = spawnSync("ffmpeg", ["-v", "error", "-i", retry.r.mp4!, "-f", "null", "-"], { encoding: "utf8" });
  assert.equal(dec.status, 0, `el MP4 se decodifica completo (reproducible): ${dec.stderr.slice(0, 200)}`);

  // Descarga desde la cuenta: la ruta de la app firma MP4 y MP3 del episodio «ready» del dueño.
  const { episodeAction } = await import("./api");
  const id = "11111111-1111-4111-8111-0de4b4450000";
  const signed: string[] = [];
  const out = await episodeAction("u1", { id, user_id: "u1", title: "Prueba real P2", mode: "dialogo", spec: P2, status: "ready", estimate: {}, estimated_usd: 0.52, authorized_usd: 3, authorized_at: "", run_started_at: "", progress: null, result: null,
    video_path: `u1/podcast-studio/${id}/episodio.mp4`, audio_path: `u1/podcast-studio/${id}/episodio.mp3`, cost_usd: 0.3, error: null, created_at: "", updated_at: "" } as never, async (p) => { signed.push(p); return `signed:${p}`; });
  assert.equal(out.body.video_url, `signed:u1/podcast-studio/${id}/episodio.mp4`);
  assert.equal(out.body.audio_url, `signed:u1/podcast-studio/${id}/episodio.mp3`);
});

test("foto fija comprobada ANTES del primer cargo: sin foto de quien escucha → «FOTO» con cero voces, cero clips y libro vacío; con foto, el episodio sigue igual", { timeout: 900_000 }, async () => {
  const P2 = StudioSpec.parse({ ...base, mode: "dialogo", title: "Prueba real P2", script: "Ana: ¿De verdad un cometa puede venir de otra estrella?\nLuis: Sí, y lo sabemos por su velocidad: ningún objeto ligado al Sol va tan rápido.\nAna: ¿Y no podría ser un error de medición?\nLuis: Lo midieron varios observatorios durante semanas. Los datos coinciden.",
    participants: [{ id: "A", name: "Ana", voice_id: "CeFSZuaHs4SxcBxb9nCr", avatar: { kind: "existente", avatar_id: "av-hans" } }, { id: "B", name: "Luis", voice_id: "vozLuisInv", avatar: { kind: "existente", avatar_id: "av-hans" } }],
    visual: { avatar_frequency: 0.5, avatar_max_seconds: 20, recreations: false }, music: { enabled: true, mood: "auto" } });
  // Sin foto: se detiene antes de pagar nada (P2 real pagó 8 voces y un clip antes de «FOTO»).
  const missing = mockProviders({ tonesOnly: true }), checked: string[] = [];
  missing.avatar.checkStill = async (ref) => { checked.push(ref); return false; };
  const ledger = new MemoryLedger();
  await assert.rejects(render(P2, { ledger, providers: missing }), (e: Error) => e.name === "StillUnavailableError" && /FOTO/.test(e.message) && /No se hizo ningún cargo/.test(e.message));
  assert.ok(checked.length >= 1 && checked.every((r) => r === "av-hans"), "se comprueba la foto del avatar que escucha");
  assert.equal(missing.calls.tts.length, 0, "cero voces pagadas");
  assert.equal(missing.calls.avatar.length, 0, "cero clips pagados");
  assert.equal(ledger.rows.size, 0, "ninguna operación en el libro");
  // Un error al comprobar cuenta como «sin foto» (falla cerrado, sin cargo).
  const throwing = mockProviders({ tonesOnly: true });
  throwing.avatar.checkStill = async () => { throw new Error("storage caído"); };
  await assert.rejects(render(P2, { providers: throwing }), /FOTO/);
  assert.equal(throwing.calls.tts.length + throwing.calls.avatar.length, 0);
  // Con foto: mismo resultado que sin comprobación.
  const present = mockProviders({ tonesOnly: true });
  present.avatar.checkStill = async () => true;
  const ok = await render(P2, { providers: present });
  assert.ok(ok.r.ok && ok.r.mp4 && present.calls.tts.length === 4 && present.calls.avatar.length >= 1);
});

test("foto fija: un avatar que nunca escucha (sin planos de conversación) no se comprueba ni bloquea", { timeout: 900_000 }, async () => {
  const providers = mockProviders({ tonesOnly: true }), checked: string[] = [];
  providers.avatar.checkStill = async (ref) => { checked.push(ref); return false; };
  const { r } = await render(B, { providers });
  assert.ok(r.ok && r.mp4, "modo avatar sin planos de conversación sigue funcionando aunque el avatar no tenga foto fija");
  assert.equal(checked.length, 0);
});

test("foto fija: en diálogo con dos avatares se comprueban LOS DOS antes de pagar (quién escucha depende del plan definitivo)", { timeout: 900_000 }, async () => {
  const D = StudioSpec.parse({ ...base, mode: "dialogo", title: "Dos avatares", script: "Ana: El cometa viene de otra estrella, eso ya está medido por varios observatorios.\nLuis: Su velocidad lo confirma: ningún objeto ligado al Sol va tan rápido.\nAna: Y su brillo cambió de una forma que nadie esperaba.\nLuis: Por eso sigue abierto el debate sobre su forma.\nAna: Y ya se aleja para siempre de nosotros.",
    participants: [{ id: "A", name: "Ana", voice_id: "CeFSZuaHs4SxcBxb9nCr", avatar: { kind: "existente", avatar_id: "av-ana" } }, { id: "B", name: "Luis", voice_id: "vozLuisInv", avatar: { kind: "existente", avatar_id: "av-luis" } }],
    visual: { avatar_frequency: 1, avatar_max_seconds: 6, recreations: false }, music: { enabled: false, mood: "auto" } });
  const pf = await preflight(D, mockProviders({ tonesOnly: true }));
  // La comprobación previa no depende del plan preliminar: en diálogo con dos avatares cubre a A y a B.
  assert.deepEqual(stillListeners(D, pf.plan), ["A", "B"]);
  const providers = mockProviders({ tonesOnly: true }), checked: string[] = [];
  providers.avatar.checkStill = async (ref) => { checked.push(ref); return ref !== "av-luis"; };
  const ledger = new MemoryLedger();
  await assert.rejects(render(D, { ledger, providers }), /FOTO/);
  assert.deepEqual([...new Set(checked)].sort(), ["av-ana", "av-luis"], "se comprueban los dos avatares");
  assert.equal(providers.calls.tts.length + providers.calls.avatar.length, 0, "sin ningún cargo");
  assert.equal(ledger.rows.size, 0);
  // Fuera de un diálogo de dos avatares nadie escucha: no hay comprobación.
  assert.deepEqual(stillListeners(StudioSpec.parse({ ...D, participants: [D.participants[0], { ...D.participants[1], avatar: { kind: "ninguno" } }] }), pf.plan), []);
});

test("estudio compartido: los dos sentados en el MISMO estudio, cada uno en su lado; primer plano en su asiento; la cabeza entera en cuadro", { timeout: 300_000 }, async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "p30-estudio-"));
  // Dos «personas» recortadas: cuerpo gris, cara magenta (A, clip) y cian (B, foto fija), con su alfa (blanco = persona).
  const mk = async (name: string, color: string, video: boolean) => {
    const fg = path.join(dir, `${name}-fg.${video ? "mp4" : "png"}`), a = path.join(dir, `${name}-a.${video ? "mp4" : "png"}`);
    const src = (c: string) => video ? ["-f", "lavfi", "-i", `color=c=${c}:s=720x1280:r=25:d=1`] : ["-f", "lavfi", "-i", `color=c=${c}:s=720x1280`];
    const out = (f: string) => video ? ["-c:v", "libx264", "-pix_fmt", "yuv420p", f] : ["-frames:v", "1", f];
    // Fuera del alfa, el «fondo original» de la persona es verde puro: no debe verse en ningún plano.
    spawnSync("ffmpeg", ["-y", "-v", "error", ...src("lime"), "-vf", `drawbox=x=160:y=150:w=400:h=1130:c=gray:t=fill,drawbox=x=260:y=200:w=200:h=200:c=${color}:t=fill`, ...out(fg)]);
    spawnSync("ffmpeg", ["-y", "-v", "error", ...src("black"), "-vf", "drawbox=x=160:y=150:w=400:h=1130:c=white:t=fill", ...out(a)]);
    return { fg, alpha: a, w: 720, h: 1280, face: [260, 200, 200, 200] as [number, number, number, number], still: !video };
  };
  const A = await mk("a", "magenta", true), B = await mk("b", "cyan", false);
  const share = (f: string, test: (r: number, g: number, b: number) => boolean) => {
    const raw = f + ".rgb"; spawnSync("ffmpeg", ["-y", "-v", "error", "-ss", "0.5", "-i", f, "-frames:v", "1", "-vf", "format=rgb24", "-f", "rawvideo", raw]);
    const b = readFileSync(raw), w = 640, h = b.length / 3 / w; let left = 0, right = 0, top = h;
    for (let i = 0; i + 2 < b.length; i += 3) if (test(b[i], b[i + 1], b[i + 2])) { const px = i / 3; const x = px % w, y = Math.floor(px / w); if (x < w / 2) left++; else right++; top = Math.min(top, y); }
    return { left, right, top };
  };
  // Colores que el estudio no tiene (magenta y cian), para no confundir la cara con la madera o las luces.
  const isRed = (r: number, g: number, b: number) => r > 170 && b > 170 && g < 90, isGreen = (r: number, g: number, b: number) => g > 170 && b > 170 && r < 90;
  const { renderShot, frameFor } = await import("./compose");
  const o = { set: "calido" as const, frame: frameFor("16:9", true), swap: false, small: true, fade: false };
  const general = await renderShot(dir, 1, { turn_id: "T001", speaker: "A", kind: "two_shot", start: 0, end: 1, reason: "" }, 25, { speakerMatte: A, listenerMatte: B }, o);
  const red = share(general, isRed), green = share(general, isGreen);
  assert.ok(red.left > 50 && red.right === 0, `A (magenta) a la izquierda: ${JSON.stringify(red)}`);
  assert.ok(green.right > 50 && green.left === 0, `B (cian) a la derecha: ${JSON.stringify(green)}`);
  const isLime = (r: number, g: number, b: number) => g > 200 && r < 80 && b < 80;
  const lime = (f: string) => { const s = share(f, isLime); return s.left + s.right; };
  assert.ok(lime(general) < 20, `el fondo original (verde) no entra en el plano general: ${lime(general)} px`);
  // El fondo original de cada persona NO entra: fuera de su alfa solo se ve el estudio (gris del cuerpo limitado al alfa).
  const primer = await renderShot(dir, 2, { turn_id: "T002", speaker: "A", kind: "avatar_a", start: 0, end: 1, reason: "" }, 25, { speakerMatte: A }, o);
  const pr = share(primer, isRed);
  // El plano general ya es un plano de conjunto (caras grandes) y el primer plano un plano medio: ~1,7× (antes 3×,
  // con el estudio entero y un primerísimo plano).
  assert.ok(pr.left > red.left * 1.5, `primer plano de A: cara mayor y en su lado (${JSON.stringify(pr)} vs ${red.left})`);
  assert.ok(pr.top > 2, "la cabeza no queda cortada por arriba");
  assert.ok(lime(primer) < 20, `el fondo original (verde) no entra en el primer plano: ${lime(primer)} px`);
  const swapped = await renderShot(dir, 3, { turn_id: "T003", speaker: "A", kind: "two_shot", start: 0, end: 1, reason: "" }, 25, { speakerMatte: A, listenerMatte: B }, { ...o, swap: true });
  assert.ok(share(swapped, isRed).right > 50, "invertir posiciones: A pasa a la derecha");
  // 9:16, plano general: pantalla dividida (A arriba, B abajo), cada cara grande en su mitad (no dos figuras diminutas).
  const vf = frameFor("9:16", true);
  const vg = await renderShot(dir, 4, { turn_id: "T004", speaker: "B", kind: "two_shot", start: 0, end: 1, reason: "" }, 25, { speakerMatte: B, listenerMatte: A }, { ...o, frame: vf });
  const halves = (f: string, test: (r: number, g: number, b: number) => boolean) => {
    const raw = f + ".v.rgb"; spawnSync("ffmpeg", ["-y", "-v", "error", "-ss", "0.5", "-i", f, "-frames:v", "1", "-vf", "format=rgb24", "-f", "rawvideo", raw]);
    const b = readFileSync(raw), rows = b.length / 3 / vf.w; let up = 0, down = 0;
    for (let i = 0; i + 2 < b.length; i += 3) if (test(b[i], b[i + 1], b[i + 2])) { if (Math.floor(i / 3 / vf.w) < rows / 2) up++; else down++; }
    return { up, down };
  };
  const vr = halves(vg, isRed), vgr = halves(vg, isGreen);
  assert.ok(vr.up > red.left && vr.down === 0, `9:16: A arriba y grande ${JSON.stringify(vr)}`);
  assert.ok(vgr.down > 50 && vgr.up === 0, `9:16: B abajo ${JSON.stringify(vgr)}`);
  await rm(dir, { recursive: true, force: true });
});

test("Recraft: una ilustración por turno, verificada mirando la imagen; la rechazada se regenera UNA vez y, si sigue mal, queda una tarjeta explícita (nunca una foto de banco); avance por etapas reales", { timeout: 600_000 }, async () => {
  // El director simulado rechaza las imágenes del turno sobre «Ehman» (también al regenerarlas): debe quedar la tarjeta.
  const providers = mockProviders({ tonesOnly: true, rejectImagesWith: ["Ehman"] });
  const ledger = new MemoryLedger(), seen: { stage: string; pct: number }[] = [];
  const dir = await mkdtemp(path.join(tmpdir(), "p30-recraft-"));
  const r = await runEpisode(A, { owner: "u1", episode: "ep-rc", dir, providers, ledger, guard: new MemoryRunGuard(), authorizedUsd: 5, authorizationRef: "2026-10-28T18:00:00Z", small: true, musicDir: MUSIC, onProgress: (p) => seen.push({ stage: p.stage, pct: p.pct }) });
  const imageShots = r.plan.shots.filter((s) => s.asset_id);
  assert.ok(imageShots.length >= 2 && imageShots.every((s) => s.asset_id!.startsWith("rc-")), "cada imagen es la ilustración de SU turno");
  assert.equal(providers.calls.briefs, 1, "un solo guion visual por episodio");
  assert.deepEqual(providers.calls.verified, [imageShots.length, 1], "un lote con todas y otro con la regenerada");
  // «Señal Wow» (1977) es de actualidad: sin lista negativa de documental histórico y con las referencias de estilo solo
  // como luz y color (episodio real 51883d1c: todo salía en ruinas y arcos).
  assert.ok(providers.calls.imageReqs.length > 0 && providers.calls.imageReqs.every((q) => q.styleMatch === "flexible" && /ancient ruins/.test(q.negative) && !/airplanes/.test(q.negative)), JSON.stringify(providers.calls.imageReqs[0]));
  const card = imageShots.filter((s) => s.card);
  assert.equal(card.length, 1, "la imagen que no pasa ni regenerada queda como tarjeta");
  assert.match(card[0].reason, /rechazada por la verificación/);
  assert.equal(providers.calls.images.length, imageShots.length + 1, "solo una regeneración");
  assert.equal([...ledger.rows.values()].filter((x) => x.op === "ilustracion").length, imageShots.length + 1);
  // Cada ilustración llegó al proveedor con su comprobante: este episodio, este dueño, la autorización duradera y la
  // clave de SU reserva en el libro (que queda liquidada).
  const rows = [...ledger.rows.values()].filter((x) => x.op === "ilustracion");
  assert.equal(providers.calls.tickets.length, rows.length);
  for (const t of providers.calls.tickets) {
    assert.ok(t && t.projectId === "ep-rc" && t.ownerId === "u1" && t.authorizationRef === "2026-10-28T18:00:00Z" && t.provider === providers.images.name, JSON.stringify(t));
    const row = rows.find((x) => x.key === t!.transactionId);
    assert.ok(row && row.state === "settled", `la transacción ${t!.transactionId.slice(0, 8)} es una reserva del libro`);
  }
  assert.equal(new Set(providers.calls.tickets.map((t) => t!.transactionId)).size, rows.length, "una transacción por llamada");
  // Avance: etapas en orden, porcentaje que nunca retrocede y nunca llega a 100 antes de «ready».
  const order = ["preparacion", "voces", "imagenes", "montaje", "guardado"];
  assert.deepEqual([...new Set(seen.map((x) => x.stage))], order);
  for (let i = 1; i < seen.length; i++) assert.ok(seen[i].pct >= seen[i - 1].pct, `retroceso ${seen[i - 1].pct}→${seen[i].pct}`);
  assert.ok(seen.every((x) => x.pct < 100));
  // Un reintento del episodio reutiliza guion visual, imágenes y veredictos: cero llamadas nuevas.
  const before = { b: providers.calls.briefs, v: providers.calls.verified.length, i: providers.calls.images.length };
  await runEpisode(A, { owner: "u1", episode: "ep-rc", dir, providers, ledger, guard: new MemoryRunGuard(), authorizedUsd: 5, small: true, musicDir: MUSIC });
  assert.deepEqual({ b: providers.calls.briefs, v: providers.calls.verified.length, i: providers.calls.images.length }, before);
  await rm(dir, { recursive: true, force: true });
});

test("anfitriones del catálogo: Valeria y Víctor con SU voz y SU rostro de principio a fin (validación, preparación, voces, planos, sin doble cobro al reanudar)", { timeout: 600_000 }, async () => {
  const { HOST_CATALOG } = await import("./catalog");
  const { validateSpec } = await import("./spec");
  const [val, vic] = [HOST_CATALOG.find((h) => h.id === "valeria")!, HOST_CATALOG.find((h) => h.id === "victor")!];
  const spec = StudioSpec.parse({ ...base, mode: "dialogo", title: "Sumerios y tablillas", topic: "los sumerios y la escritura cuneiforme", target_minutes: 1,
    script: [
      `${val.name}: Bienvenidos. Hoy hablamos de los sumerios y de la escritura cuneiforme.`,
      `${vic.name}: Gracias, Valeria. Son de los textos escritos más antiguos que conocemos.`,
      `${val.name}: ¿Qué contaban exactamente esas tablillas?`,
      `${vic.name}: Sobre todo cuentas, contratos y leyes; los mitos son una parte pequeña.`,
      `${val.name}: Gracias, Víctor. Nos escuchamos pronto.`,
    ].join("\n"),
    participants: [
      { id: "A", name: val.name, voice_id: val.voiceId, avatar: { kind: "catalogo", host_id: "valeria" } },
      { id: "B", name: vic.name, role: vic.role, voice_id: vic.voiceId, avatar: { kind: "catalogo", host_id: "victor" } },
    ],
    visual: { set: "calido", provider: "recraft", subtitles: true, avatar_frequency: 1, avatar_max_seconds: 10, recreations: false, swap_sides: false }, music: { enabled: false, mood: "auto", volume_db: -22, stings: false, ambient: "ninguno" } });
  // Validación: cada anfitrión habla con su propia voz; cambiarla se rechaza (no se sustituye en silencio).
  const voices = [val, vic].map((h) => ({ voiceId: h.voiceId, name: h.voiceName, category: "premade" }));
  const viewer = { id: "u1", email: "dueno@example.com", emailConfirmed: true };
  assert.deepEqual(validateSpec(spec, voices as never, viewer as never, {}), [], "Valeria y Víctor del catálogo son válidos");
  const swapped = { ...spec, participants: [{ ...spec.participants[0], voice_id: vic.voiceId }, spec.participants[1]] } as StudioSpec;
  assert.ok(validateSpec(swapped, voices as never, viewer as never, {}).some((i) => /propia voz/.test(i.message)), "otra voz para Valeria se rechaza");

  const providers = mockProviders({ tonesOnly: true }), ledger = new MemoryLedger();
  const dir = await mkdtemp(path.join(tmpdir(), "p30-catalogo-"));
  const r = await runEpisode(spec, { owner: "u1", episode: "ep-cat", dir, providers, ledger, guard: new MemoryRunGuard(), authorizedUsd: 10, authorizationRef: "2026-10-28T18:00:00Z", small: true, musicDir: MUSIC });
  assert.deepEqual([...providers.calls.prepare].sort(), ["catalogo:valeria", "catalogo:victor"], "el rostro de cada anfitrión sale del catálogo (una preparación por anfitrión)");
  const byVoice = (v: string) => providers.calls.tts.filter((c) => c.startsWith(`${v}:`)).length;
  assert.equal(byVoice(val.voiceId), 3, "Valeria: sus 3 turnos con Callie"); assert.equal(byVoice(vic.voiceId), 2, "Víctor: sus 2 turnos con su voz");
  const kinds = new Set(r.plan.shots.map((s) => s.kind));
  assert.ok(kinds.has("two_shot") && (kinds.has("avatar_a") || kinds.has("avatar_b")), `plano general y primeros planos: ${[...kinds]}`);
  assert.ok(r.plan.shots.filter((s) => s.kind === "avatar_a").every((s) => s.speaker === "A") && r.plan.shots.filter((s) => s.kind === "avatar_b").every((s) => s.speaker === "B"), "cada primer plano es de quien habla");
  assert.ok(r.mp4 && (await stat(r.mp4)).size > 0 && (await stat(r.audio)).size > 0, "MP4 y audio generados");
  // Reanudar el mismo episodio: todo se reutiliza del libro, ninguna llamada de pago nueva.
  const again = mockProviders({ tonesOnly: true });
  await runEpisode(spec, { owner: "u1", episode: "ep-cat", dir, providers: again, ledger, guard: new MemoryRunGuard(), authorizedUsd: 10, authorizationRef: "2026-10-28T18:00:00Z", small: true, musicDir: MUSIC });
  assert.equal(again.calls.tts.length + again.calls.avatar.length + again.calls.prepare.length + again.calls.images.length, 0, "reanudación sin cobros duplicados");
  await rm(dir, { recursive: true, force: true });
});
