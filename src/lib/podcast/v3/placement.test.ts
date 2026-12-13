/**
 * Colocación del busto en la mesa (episodio 5b616e40, 2026-12-13): el retrato cerrado de Víctor (1,8 alturas de cara de
 * cuerpo bajo el centro de la cara) terminaba ~54 px POR ENCIMA de la mesa del estudio Moderno y se veía como un recorte
 * flotante sin brazos. La mesa queda a 2,3 alturas de cara bajo el centro de la cara en los tres estudios.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import sharp from "sharp";
import { fileURLToPath } from "node:url";
import { DESK_MARGIN, DESK_MAX_DROP, DESK_MAX_SCALE, MATTE_EXTEND, MIN_BELOW_FACE_RATIO, STUDIOS, belowFaceRatio, cameraFor, deskReachRatio, placeInSeat, solidHeight, studioDef } from "./studios";
import { HOST_CATALOG, hostBelowFaceRatio, hostReachesDesk, hostSolidHeight } from "./catalog";
import { validateSpec, StudioSpec } from "./spec";
import type { AccountVoice } from "../voices";

const frame = { w: 1920, h: 1080 };
const front = (id: string) => fileURLToPath(new URL(`../../../../public/podcast/estudios/${id}-frente.png`, import.meta.url));

test("deskTop de cada estudio coincide con la mesa real del PNG de primer término (y la mesa queda a 2,3 alturas de cara)", async () => {
  for (const st of STUDIOS) {
    const { data, info } = await sharp(front(st.id)).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
    const alpha = (x: number, y: number) => data[(y * info.width + x) * info.channels + 3];
    for (const seat of [st.seats.A, st.seats.B]) {
      const med = (y: number) => { const v: number[] = []; for (let x = seat.x - 200; x <= seat.x + 200; x += 4) v.push(alpha(x, y)); v.sort((a, b) => a - b); return v[v.length >> 1]; };
      assert.ok(med(st.deskTop + 6) > 200, `${st.id}: la mesa ya es opaca 6 px bajo deskTop`);
      assert.ok(med(st.deskTop - 30) < 10, `${st.id}: sobre deskTop no hay primer término`);
      assert.ok(Math.abs(deskReachRatio(st, seat) - MIN_BELOW_FACE_RATIO) < 0.03, `${st.id}: mesa a ${deskReachRatio(st, seat).toFixed(3)} alturas de cara`);
    }
  }
});

test("catálogo: todo anfitrión tiene al menos ~2,3 alturas de cara de cuerpo bajo la cara, y su recorte llega detrás de la mesa en los 3 estudios", () => {
  assert.ok(HOST_CATALOG.length >= 3);
  for (const h of HOST_CATALOG) {
    const ratio = hostBelowFaceRatio(h);
    assert.ok(ratio >= MIN_BELOW_FACE_RATIO, `${h.id}: ${ratio.toFixed(2)} < ${MIN_BELOW_FACE_RATIO}`);
    assert.equal(hostReachesDesk(h), true);
    for (const st of STUDIOS) for (const seat of [st.seats.A, st.seats.B]) {
      const cam = cameraFor("general", seat, "izquierda", frame);
      const m = { w: h.cutoutSize[0], h: h.cutoutSize[1], face: h.face };
      // sin corrección: el busto sólido ya pasa del borde de la mesa
      const L = placeInSeat(m, seat, cam);
      const solidBottom = (L.y + hostSolidHeight(h) * (L.h / m.h) + cam.oy) / cam.zoom;
      assert.ok(solidBottom >= st.deskTop, `${h.id}/${st.id}: el busto sólido termina en y=${solidBottom.toFixed(0)}, mesa en ${st.deskTop}`);
      const guarded = placeInSeat(m, seat, cam, { top: st.deskTop, solid: hostSolidHeight(h) });
      assert.deepEqual(guarded, L, `${h.id}/${st.id}: un recorte que ya llega no se mueve`);
    }
  }
  // Los dos retratos nuevos (cintura para arriba) estan claramente por encima del mínimo; los v1 estaban por debajo.
  for (const id of ["victor", "ximena"]) assert.ok(hostBelowFaceRatio(HOST_CATALOG.find((h) => h.id === id)!) > 2.8, id);
  assert.ok(Math.abs(hostBelowFaceRatio({ photoSize: [1024, 1365], face: [449, 207, 591, 591] }) - 1.8) < 0.03, "Víctor v1 = 1,80");
  assert.ok(hostBelowFaceRatio({ photoSize: [1024, 1365], face: [605, 238, 510, 510] }) < MIN_BELOW_FACE_RATIO, "Ximena v1 = 2,11");
});

test("las rutas del catálogo apuntan a los retratos v2 de Víctor y Ximena (los v1 se conservan, sin uso)", () => {
  for (const id of ["victor", "ximena"]) {
    const h = HOST_CATALOG.find((x) => x.id === id)!;
    assert.match(h.photo, /\/foto-v2\.jpg$/); assert.match(h.cutout, /\/recorte-v2\.png$/);
    assert.deepEqual(h.cutoutSize, [1636, 1330]); assert.deepEqual(h.photoSize, [1024, 1024]);
  }
  const v = HOST_CATALOG.find((x) => x.id === "valeria")!;
  assert.match(v.photo, /valeria\/foto\.jpg$/); assert.deepEqual(v.photoSize, [1218, 1326]);
});

test("placeInSeat con la mesa: un retrato cerrado (Víctor v1) se baja/agranda hasta quedar detrás de la mesa; uno que llega no se toca", () => {
  const st = studioDef("moderno"), seat = st.seats.B;
  const cam = cameraFor("general", seat, "derecha", frame);
  // Matte de producción de la foto v1 de Víctor: 1636×1772, cara 449,207,591,591 (medido con matte.py --extend 0.3).
  const m = { w: 1636, h: 1772, face: [449, 207, 591, 591] as [number, number, number, number] };
  assert.ok(Math.abs(belowFaceRatio(m) - 1.8) < 0.03);
  const raw = placeInSeat(m, seat, cam);
  const fixed = placeInSeat(m, seat, cam, { top: st.deskTop });
  const bottomOf = (L: { y: number; h: number }) => (L.y + (L.h * solidHeight(m)) / m.h + cam.oy) / cam.zoom;
  assert.ok(bottomOf(raw) < st.deskTop - 40, `antes: el busto termina en y=${bottomOf(raw).toFixed(0)}, sobre la mesa (${st.deskTop})`);
  assert.ok(bottomOf(fixed) >= st.deskTop, `después: y=${bottomOf(fixed).toFixed(0)} llega a la mesa`);
  assert.ok(fixed.w <= raw.w * DESK_MAX_SCALE + 2, "no se agranda más de ×1,12");
  assert.ok((fixed.y - raw.y) / cam.zoom <= DESK_MAX_DROP * seat.faceH + 0.5 + (raw.h * 0.12) / cam.zoom, "no baja más de lo permitido");
  assert.equal(DESK_MARGIN, 0.15);
  // misma cara en el asiento (x): solo cambia el tamaño/altura
  assert.ok(Math.abs((fixed.x + 449 * 0 + (449 + 295.5) * (fixed.w / m.w)) - seat.x * cam.zoom + cam.ox) < 2);
  // un recorte que ya llega (Valeria: 2,67) no cambia en absoluto
  const v = { w: 1946, h: 1724, face: [758, 182, 423, 423] as [number, number, number, number] };
  assert.deepEqual(placeInSeat(v, seat, cam, { top: st.deskTop }), placeInSeat(v, seat, cam));
  // la extensión de producción es la de matte.py
  assert.equal(MATTE_EXTEND, 0.3);
});

test("validateSpec falla ANTES de cobrar si un anfitrión del catálogo no llega a la mesa", () => {
  const voices: AccountVoice[] = HOST_CATALOG.map((h) => ({ voiceId: h.voiceId, name: h.voiceName, previewUrl: null } as unknown as AccountVoice));
  const part = (h: (typeof HOST_CATALOG)[number], id: "A" | "B") => ({ id, name: h.name, role: h.role, style: h.style, personality: h.personality, gender: h.gender, voice_id: h.voiceId, voice_kind: "sintetica" as const, avatar: { kind: "catalogo" as const, host_id: h.id } });
  const [valeria, , victor] = [HOST_CATALOG.find((x) => x.id === "valeria")!, 0, HOST_CATALOG.find((x) => x.id === "victor")!];
  const spec = StudioSpec.parse({ version: "podcast-studio/3", mode: "dialogo", title: "t", topic: "tema largo", language: "es", target_minutes: 5, script: "Valeria Montclair: Hola.\nVíctor Albarrán: Hola.", participants: [part(valeria, "A"), part(victor, "B")], visual: { set: "moderno", provider: "recraft" }, music: { enabled: false }, format: "16:9", audio_export: "mp3", output: "video", budget_usd: 10 });
  const viewer = { id: "u", email: "u@example.com" } as never;
  const bad = (spec: ReturnType<typeof StudioSpec.parse>) => validateSpec(spec, voices, viewer, {}).filter((i) => i.field.startsWith("avatar_"));
  assert.deepEqual(bad(spec), [], "con el retrato v2 pasa");
  const saved = { photoSize: victor.photoSize, face: victor.face };
  try {
    victor.photoSize = [1024, 1365]; victor.face = [449, 207, 591, 591]; // retrato cerrado v1
    const issues = bad(spec);
    assert.equal(issues.length, 1);
    assert.equal(issues[0].field, "avatar_B");
    assert.match(issues[0].message, /no llega hasta la mesa/);
  } finally { victor.photoSize = saved.photoSize; victor.face = saved.face; }
});
