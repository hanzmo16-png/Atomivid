import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  AD_TONES, REEL_PURPOSES, REEL_STYLES, LONG_FORM_TOPIC_MAX, REEL_TOPIC_MAX, categoriesFor, composeBrief, initialInput, isCategoryId,
  parseReelPrefill, type AdInput, type DocInput,
} from "./categories";
import { isPlatformOwner } from "./owner";
import { ALLOWED_DURATIONS, MAX_TOPIC_LENGTH } from "@/app/dashboard/new/validation";

const ROOT = join(__dirname, "..", "..", "..");
const read = (p: string) => readFileSync(join(ROOT, p), "utf8");

test("cuatro categorías sobre exactamente dos motores existentes (sin motores nuevos)", () => {
  const cats = categoriesFor({ longForm: true });
  assert.deepEqual(cats.map((c) => c.id), ["youtube", "reels", "documental", "publicidad"]);
  const engines = new Set(cats.flatMap((c) => c.engines));
  assert.deepEqual([...engines].sort(), ["long_form", "reel"]);
});

test("sin acceso a Long Form: YouTube y Documentales quedan «Disponible pronto» y Publicidad solo vertical", () => {
  const cats = categoriesFor({ longForm: false });
  const by = Object.fromEntries(cats.map((c) => [c.id, c]));
  assert.equal(by.youtube.available, false);
  assert.equal(by.documental.available, false);
  assert.ok(by.youtube.unavailableReason);
  assert.equal(by.reels.available, true);
  assert.equal(by.publicidad.available, true);
  assert.deepEqual(by.publicidad.engines, ["reel"]);
});

test("los límites del contrato son los del servidor de cada motor", () => {
  assert.equal(REEL_TOPIC_MAX, MAX_TOPIC_LENGTH);
  // Long Form: actions.ts (Codex) valida tema 3..200 y duración 3..30.
  const lf = read("src/app/dashboard/long-form/new/actions.ts");
  assert.match(lf, /topic\.length < 3 \|\| topic\.length > 200/);
  assert.match(lf, /MIN_DURATION_MINUTES = 3/);
  assert.match(lf, /MAX_DURATION_MINUTES = 30/);
  assert.equal(LONG_FORM_TOPIC_MAX, 200);
  // Los estilos del Reel son exactamente las opciones del formulario real.
  const form = read("src/app/dashboard/new/NewVideoForm.tsx");
  for (const s of REEL_STYLES) assert.ok(form.includes(`"${s}"`), s);
  for (const p of [...REEL_PURPOSES, ...AD_TONES]) assert.ok((REEL_STYLES as readonly string[]).includes(p.style));
});

test("YouTube: el perfil entra en el brief y la ruta abre el formulario Long Form precargado", () => {
  const plan = composeBrief({ category: "youtube", topic: "  Göbekli   Tepe ", profile: "misterio", language: "en", minutes: 12 });
  assert.equal(plan.engine, "long_form");
  assert.equal(plan.topic, "Göbekli Tepe (historia y misterio)");
  assert.deepEqual(plan.errors, []);
  const url = new URL(plan.href, "https://x.test");
  assert.equal(url.pathname, "/dashboard/long-form/new");
  assert.equal(url.searchParams.get("topic"), "Göbekli Tepe (historia y misterio)");
  assert.equal(url.searchParams.get("language"), "en");
  assert.equal(url.searchParams.get("duration_minutes"), "12");
});

test("YouTube: valida duración y tema con los mismos límites del motor", () => {
  assert.ok(composeBrief({ category: "youtube", topic: "ab", profile: "ciencia", language: "es", minutes: 10 }).errors.length > 0);
  assert.ok(composeBrief({ category: "youtube", topic: "Marte", profile: "ciencia", language: "es", minutes: 2 }).errors.some((e) => e.includes("3 y 30")));
  assert.ok(composeBrief({ category: "youtube", topic: "Marte", profile: "ciencia", language: "es", minutes: 31 }).errors.length > 0);
  const long = composeBrief({ category: "youtube", topic: "x".repeat(190), profile: "documental", language: "es", minutes: 10 });
  assert.ok(long.topic.length > LONG_FORM_TOPIC_MAX);
  assert.ok(long.errors.some((e) => e.includes("máximo del motor es 200")));
  assert.ok(composeBrief({ category: "youtube", topic: "Marte", profile: "inventado", language: "es", minutes: 10 }).errors.length > 0);
});

test("Reels: el tipo de contenido se traduce a un estilo real y la ruta precarga el formulario del Reel", () => {
  const plan = composeBrief({ category: "reels", topic: "Curiosidades del océano", purpose: "educacion", language: "es", seconds: 60 });
  assert.equal(plan.engine, "reel");
  assert.equal(plan.style, "Educativo");
  assert.deepEqual(plan.errors, []);
  const url = new URL(plan.href, "https://x.test");
  assert.equal(url.pathname, "/dashboard/new");
  assert.equal(url.searchParams.get("formato"), "reel");
  assert.equal(url.searchParams.get("idea"), "Curiosidades del océano");
  assert.equal(url.searchParams.get("estilo"), "Educativo");
  assert.equal(url.searchParams.get("duracion"), "60");
  assert.equal(url.searchParams.get("modo"), "personalizado");
  assert.equal(url.searchParams.get("categoria"), "reels");
  for (const s of ALLOWED_DURATIONS) assert.deepEqual(composeBrief({ category: "reels", topic: "Tema", purpose: "narrado", language: "es", seconds: s }).errors, []);
  assert.ok(composeBrief({ category: "reels", topic: "Tema", purpose: "narrado", language: "es", seconds: 45 }).errors.length > 0);
});

test("Documentales: audiencia, profundidad, tono, estructura y estilo visual entran en el brief; los neutros no añaden ruido", () => {
  const base = initialInput("documental", "La fotosíntesis") as DocInput;
  assert.equal(composeBrief(base).topic, "La fotosíntesis");
  const plan = composeBrief({ ...base, audience: "estudiantes", depth: "profunda", tone: "epico", structure: "cronologica", visual: "mapas" });
  assert.equal(plan.topic, "La fotosíntesis (para estudiantes; análisis en profundidad; tono épico; estructura cronológica; apoyo de mapas y diagramas)");
  assert.ok(plan.topic.length <= LONG_FORM_TOPIC_MAX);
  assert.deepEqual(plan.errors, []);
  assert.ok(plan.summary.some((r) => r.label === "Estilo visual" && r.value.includes("revisas antes de confirmar")));
});

test("Publicidad vertical: todos los campos comerciales llegan al brief del Reel con el estilo elegido", () => {
  const ad: AdInput = { ...(initialInput("publicidad") as AdInput), company: "Café Norte", slogan: "Despierta mejor", product: "Café de especialidad",
    description: "Tostado artesanal en pequeños lotes.", audience: "oficinistas", benefits: "más aroma, envío en 24 h", offer: "20 % la primera compra",
    cta: "Pide en cafenorte.example", tone: "divertido" };
  const plan = composeBrief(ad);
  assert.equal(plan.engine, "reel");
  assert.equal(plan.style, "Humor");
  for (const piece of ["Café Norte", "Café de especialidad", "Tostado artesanal", "oficinistas", "más aroma", "20 %", "«Despierta mejor»", "Pide en cafenorte.example"]) assert.ok(plan.topic.includes(piece), piece);
  assert.ok(plan.topic.length <= REEL_TOPIC_MAX);
  assert.deepEqual(plan.errors, []);
  // Logotipo y colores: se dicen como NO disponibles, nunca como aplicados.
  assert.ok(plan.summary.some((r) => r.label.startsWith("Logotipo") && r.value.startsWith("No disponible")));
  assert.ok(plan.summary.some((r) => r.label.startsWith("Colores") && r.value.startsWith("No disponible")));
});

test("Publicidad horizontal: usa Long Form con su mínimo real de 3 minutos y su límite de 200 caracteres", () => {
  const ad: AdInput = { ...(initialInput("publicidad") as AdInput), company: "Café Norte", product: "Café", cta: "Visítanos", orientation: "horizontal", minutes: 3 };
  const plan = composeBrief(ad);
  assert.equal(plan.engine, "long_form");
  assert.equal(new URL(plan.href, "https://x.test").pathname, "/dashboard/long-form/new");
  assert.deepEqual(plan.errors, []);
  const big = composeBrief({ ...ad, description: "d".repeat(240) });
  assert.ok(big.errors.some((e) => e.includes("200")));
  assert.ok(composeBrief({ ...ad, minutes: 1 }).errors.length > 0);
});

test("Publicidad: empresa, producto y llamada a la acción son obligatorios", () => {
  const plan = composeBrief(initialInput("publicidad") as AdInput);
  assert.equal(plan.errors.length, 3);
});

test("el precargado del Reel solo acepta valores que el formulario ofrece", () => {
  assert.deepEqual(parseReelPrefill({ estilo: "Humor", duracion: "15", idioma: "en" }), { style: "Humor", seconds: 15, language: "en" });
  assert.deepEqual(parseReelPrefill({ estilo: "<script>", duracion: "999", idioma: "fr" }), { style: null, seconds: null, language: null });
  assert.equal(isCategoryId("publicidad"), true);
  assert.equal(isCategoryId("podcast"), false);
});

test("las categorías y los formularios no llaman a proveedores, APIs ni crean nada", () => {
  for (const f of ["src/lib/commercial/categories.ts", "src/components/commercial/BriefBuilder.tsx", "src/components/commercial/CategoryGrid.tsx", "src/app/dashboard/crear/page.tsx", "src/app/dashboard/crear/[categoria]/page.tsx"]) {
    const src = read(f);
    assert.equal(/fetch\s*\(|\.insert\(|\.update\(|\.rpc\(|"use server"|process\.env/.test(src), false, f);
  }
});

test("dueño de la plataforma: solo el gate de un único dueño (ni admins extra ni cuentas QA)", () => {
  const env = { INTERNAL_PRODUCTION_OWNER_USER_ID: "22222222-2222-4222-8222-222222222222", AVATAR_PREPARATION_OWNER_EMAIL: "owner@example.com", COMMAND_CENTER_ADMIN_EMAILS: "admin@example.com", BETA_QA_USER_IDS: "11111111-1111-1111-1111-111111111111" };
  assert.equal(isPlatformOwner({ id:"22222222-2222-4222-8222-222222222222", email: "owner@example.com", email_confirmed_at: "x" }, env), true);
  assert.equal(isPlatformOwner({ email: "owner@example.com" }, env), false);
  assert.equal(isPlatformOwner({ email: "admin@example.com", email_confirmed_at: "x" }, env), false);
  assert.equal(isPlatformOwner({ id: "11111111-1111-1111-1111-111111111111", email: "qa@example.com", email_confirmed_at: "x" }, env), false);
  assert.equal(isPlatformOwner(null, env), false);
});

test("Podcast y Audio Podcast: fuera de la navegación pública, código y rutas conservados", () => {
  const layout = read("src/app/dashboard/layout.tsx");
  assert.match(layout, /showPodcast = owner && /);
  assert.match(layout, /showAudioStudio = owner && /);
  assert.match(layout, /href="\/dashboard\/crear"/);
  for (const kept of ["src/app/dashboard/podcast/page.tsx", "src/app/dashboard/audio-studio/page.tsx"]) assert.ok(read(kept).length > 0, kept);
});

test("structured profiles preserve direction outside the topic limit and reject unsupported advertising",()=>{
 const doc=composeBrief({...initialInput("documental"),category:"documental",topic:"x".repeat(190),focus:"education"} as DocInput,true);
 assert.equal(doc.topic.length,190);assert.deepEqual(doc.errors,[]);
 assert.ok(composeBrief({...initialInput("documental"),category:"documental",topic:"x".repeat(201)} as DocInput,true).errors.some(e=>e.includes("200")));
 const p=doc.productionProfile!;
 assert.equal(p.category,"documentary_education");assert.equal(p.focus,"education");assert.ok(p.direction);
 const ad={...initialInput("publicidad"),category:"publicidad",company:"Café",product:"Café de altura",cta:"Consulta condiciones",benefits:"Origen declarado"} as AdInput;
 assert.ok(composeBrief(ad,true).errors.some(x=>x.includes("respaldo")));
 const ready=composeBrief({...ad,evidence:"Ficha técnica aportada por el cliente"},true);assert.deepEqual(ready.errors,[]);
 const brand=ready.productionProfile!.brand!;
 assert.ok(!ready.href.includes("production_profile="),"los datos privados no viajan en la URL");
 assert.equal(brand.name,"Café");assert.equal(brand.facts[0].evidence,"Ficha técnica aportada por el cliente");
});
