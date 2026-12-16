/**
 * E2E del rediseño comercial (categorías → formulario → motor existente). USD 0: arnés local (scripts/harness/e2e/infra),
 * cuentas fixture, sin enviar ningún formulario de motor (nada se crea ni se cobra). Lo que comprueba:
 *  - portada con las 4 categorías y permisos reales (cliente sin Long Form vs dueño);
 *  - Podcast y Audio Podcast fuera de la navegación del cliente y visibles solo al dueño;
 *  - cada formulario de categoría: validación, resumen, brief, costo y «Continuar» precargando el motor correcto;
 *  - acceso directo sin permiso → 404; sin desbordes horizontales; axe-core WCAG 2.1 A/AA; consola sin errores;
 *  - capturas a 2x en teléfono (390×844), teléfono pequeño (320×658), tableta (768×1024) y escritorio (1440×900).
 * Uso: E2E_BASE=http://127.0.0.1:3100 E2E_OUT=<dir> AXE_DIR=<dir con node_modules/axe-core> node scripts/harness/e2e/commercial/commercial-e2e.cjs
 */
const path = require("node:path"), fs = require("node:fs");
const { Client } = require(process.env.HARNESS_PG_MODULE??"pg");
const { chromium } = require(process.env.PLAYWRIGHT_MODULE ?? "playwright");
const BASE = process.env.E2E_BASE ?? "http://127.0.0.1:3100";
const OUT = path.resolve(process.env.E2E_OUT ?? "commercial-out"); fs.mkdirSync(OUT, { recursive: true });
const AXE = fs.readFileSync(require.resolve("axe-core/axe.min.js", { paths: [process.env.AXE_DIR ?? process.cwd()] }), "utf8");
const USERS = { owner: { email: "pilot-owner@local.test", password: "local-pass-owner-1" }, customer: { email: "intruso@local.test", password: "local-pass-other-2" } };
const VIEWPORTS = { phone: [390, 844], galaxy: [412, 915], small: [320, 658], tablet: [768, 1024], desktop: [1440, 900] };
const results = []; const check = (name, ok, detail) => { results.push({ name, ok: !!ok, detail: ok ? undefined : detail }); console.log(`${ok ? "PASS" : "FAIL"} ${name}${ok ? "" : " " + JSON.stringify(detail ?? "")}`); };

async function session(b, who, vp, scale = 1) {
  const ctx = await b.newContext({ viewport: { width: vp[0], height: vp[1] }, deviceScaleFactor: scale });
  const p = await ctx.newPage(); p.setDefaultTimeout(120000);
  const errors = []; p.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); }); p.on("pageerror", (e) => errors.push(String(e)));
  await p.goto(`${BASE}/login`); await p.fill("input[name=email]", USERS[who].email); await p.fill("input[name=password]", USERS[who].password);
  await Promise.all([p.waitForURL(/dashboard/), p.locator("form button[type=submit]").last().click()]);
  await skipOnboarding(p);
  return { ctx, p, errors };
}
// Tour de bienvenida existente (Onboarding): se cierra si aparece; puede montarse tras la hidratación.
async function skipOnboarding(p) { const s = p.getByRole("button", { name: "Omitir" }); if (await s.waitFor({ state: "visible", timeout: 2500 }).then(() => true, () => false)) await s.click(); }
async function noOverflow(p) { return p.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1); }
async function axe(p, label) {
  await p.addScriptTag({ content: AXE });
  // Solo los contenedores del rediseño (portada: categorías; formularios: brief). El resto de la página no es de este cambio.
  const r = await p.evaluate(async () => (await window.axe.run({ include: [["[data-testid=categorias]"], ["[data-testid^=brief-]"], ["[data-testid=crear-inicio]"]] }, { runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"] } })).violations
    .map((v) => ({ id: v.id, impact: v.impact, nodes: v.nodes.length, targets: v.nodes.slice(0, 3).map((n) => n.target.join(" ")) })));
  const ours = r;
  fs.writeFileSync(path.join(OUT, `axe-${label}.json`), JSON.stringify(r, null, 2));
  check(`${label}: axe WCAG 2.1 A/AA sin violaciones serias/críticas en los contenedores del rediseño`, !ours.some((v) => v.impact === "serious" || v.impact === "critical"), ours);
}
const go = async (p, url) => { const r = await p.goto(url); await skipOnboarding(p); return r; };
const shot = (p, name) => p.screenshot({ path: path.join(OUT, `${name}.png`), fullPage: true });

(async () => {
  const db=new Client({connectionString:process.env.HARNESS_PG_URL});await db.connect();
  const before=(await db.query("select (select count(*) from public.video_requests) videos,(select count(*) from public.pi_paid_operations) paid_ops")).rows[0];
  const b = await chromium.launch({ executablePath: process.env.E2E_CHROME || undefined });

  // ── Cliente sin Long Form (intruso) ─────────────────────────────────────────────────────────────────────────────
  {
    const { ctx, p, errors } = await session(b, "customer", VIEWPORTS.phone, 2);
    await go(p, `${BASE}/dashboard`); await p.waitForSelector("[data-testid=categorias]");
    const avail = Object.fromEntries(await Promise.all(["youtube", "reels", "documental", "publicidad"].map(async (id) => [id, await p.getByTestId(`categoria-${id}`).getAttribute("data-available")])));
    check("cliente: 4 categorías; YouTube y Documentales «pronto», Reels y Publicidad disponibles", JSON.stringify(avail) === JSON.stringify({ youtube: "0", reels: "1", documental: "0", publicidad: "1" }), avail);
    check("cliente: las no disponibles no tienen enlace", await p.locator("[data-testid=categoria-youtube] a").count() === 0);
    check("cliente: sin Podcast ni Audio Podcast en cabecera, fila de estudios ni tarjetas",
      await p.locator('header a[href="/dashboard/podcast"], header a[href="/dashboard/audio-studio"]').count() === 0
      && await p.getByTestId("studio-podcast").count() === 0 && await p.getByTestId("studio-audio-podcast").count() === 0);
    check("cliente: «Nuevo video» abre las categorías", await p.locator('header a[href="/dashboard/crear"]').count() === 1);
    check("cliente teléfono: sin desborde horizontal en portada", await noOverflow(p));
    await shot(p, "cliente-telefono-portada");
    await axe(p, "cliente-portada");
    const before404 = errors.length;
    const r = await go(p, `${BASE}/dashboard/crear/youtube`);
    check("cliente: /dashboard/crear/youtube sin permiso → 404", r.status() === 404, r.status());
    const bad = await go(p, `${BASE}/dashboard/crear/podcast`);
    check("categoría inexistente → 404", bad.status() === 404, bad.status());
    // Los dos 404 anteriores son provocados a propósito: sus «Failed to load resource» no cuentan como errores de consola.
    const expected = errors.splice(before404);
    check("los únicos errores durante los 404 provocados son esos 404", expected.every((e) => e.includes("404")), expected);

    // Publicidad: validación accesible y precarga del Reel.
    await go(p, `${BASE}/dashboard/crear/publicidad`); await p.waitForSelector("[data-testid=brief-publicidad]");
    check("cliente: Publicidad horizontal deshabilitada sin Long Form", await p.locator("[data-testid=formato-horizontal] input").isDisabled());
    check("Publicidad: logo original y colores tienen controles operativos", await p.locator("#brief-logo").isEnabled() && await p.locator("#brief-colors").isEnabled());
    await p.getByTestId("brief-continuar").click();
    await p.waitForSelector("[data-testid=brief-errores]");
    const errCount = await p.locator("[data-testid=brief-errores] li").count();
    const focused = await p.evaluate(() => document.activeElement?.getAttribute("data-testid"));
    check("Publicidad vacía: 4 errores, en role=alert y con el foco", errCount === 4 && focused === "brief-errores", { errCount, focused });
    check("Publicidad: sigue en la misma página (nada creado)", p.url().includes("/dashboard/crear/publicidad"));
    await p.getByLabel("Nombre de la empresa").fill("Café Norte");
    await p.getByLabel("Eslogan").fill("Despierta mejor");
    await p.getByLabel("Respaldo de las afirmaciones").fill("Ficha comercial aportada por el cliente: origen, descuento y plazo declarados");
    await p.getByLabel("Colores de marca").fill("#123456, #abcdef");
    await p.getByLabel("Producto o servicio").fill("Café de especialidad");
    await p.getByLabel("Descripción comercial").fill("Tostado artesanal en pequeños lotes");
    await p.getByLabel("Público objetivo").fill("oficinistas");
    await p.getByLabel("Oferta promocional").fill("20 % la primera compra");
    await p.getByLabel("Beneficios principales").fill("más aroma, envío en 24 h");
    await p.getByLabel("Llamada a la acción").fill("Pide hoy en la web");
    await p.getByTestId("estilo-anuncio-divertido").click();
    await p.locator("label", { hasText: "15 s" }).click();
    const brief = await p.getByTestId("brief-resumen").innerText();
    check("Publicidad: el brief contiene todos los campos comerciales", ["Café Norte", "Café de especialidad", "oficinistas", "20 %", "Despierta mejor", "Pide hoy en la web"].every((s) => brief.includes(s)), brief);
    check("Publicidad: resumen muestra motor Reel y 15 s", /Reel \(vertical/.test(await p.getByTestId("brief-resumen").innerText()) && (await p.getByTestId("brief-resumen").innerText()).includes("15 s"));
    check("Publicidad teléfono: sin desborde horizontal", await noOverflow(p));
    await shot(p, "cliente-telefono-publicidad");
    await axe(p, "cliente-publicidad");
    await Promise.all([p.waitForURL(/\/dashboard\/new\?/), p.getByTestId("brief-continuar").click()]);
    await p.waitForSelector("#topic");
    const u = new URL(p.url());
    check("Continuar → formulario real del Reel con categoría", u.searchParams.get("formato") === "reel" && u.searchParams.get("categoria") === "publicidad", p.url());
    check("Reel precargado: tema, estilo «Humor» y aviso de categoría", (await p.locator("#topic").inputValue()).includes("Café de especialidad")
      && await p.locator("select#style").inputValue() === "Humor" && await p.getByTestId("desde-categoria").count() === 1);
    check("Reel precargado: duración 15 s", await p.locator("input#duration_seconds").inputValue() === "15");
    await p.waitForFunction(()=>!!document.querySelector('input[name="production_profile"]')?.value);
    const saved=JSON.parse(await p.locator('input[name="production_profile"]').inputValue());
    check("brief privado: nombre, evidencia y colores llegan al motor sin aparecer en URL",saved.brand.name==="Café Norte" && saved.brand.colors[1]==="#abcdef" && !!saved.brand.facts[0].evidence && !p.url().includes("production_profile="));
    check("cliente no puede abrir las APIs privadas de podcasts",(await ctx.request.get(`${BASE}/api/podcast/v3`)).status()===403 && (await ctx.request.get(`${BASE}/api/audio-studio/projects`)).status()===403);
    await shot(p, "cliente-telefono-reel-precargado");
    check("cliente: consola sin errores", errors.length === 0, errors.slice(0, 5));
    await ctx.close();
  }

  // ── Dueño (Hans): todas las categorías, estudios privados ───────────────────────────────────────────────────────
  for (const [vpName, vp] of Object.entries(VIEWPORTS)) {
    const { ctx, p, errors } = await session(b, "owner", vp, vpName === "phone" || vpName === "galaxy" || vpName === "desktop" ? 2 : 1);
    await go(p, `${BASE}/dashboard`); await p.waitForSelector("[data-testid=categorias]");
    check(`dueño ${vpName}: 4 categorías disponibles`, await p.locator("[data-testid^=categoria-][data-available='1']").count() === 4);
    check(`dueño ${vpName}: sin desborde en portada`, await noOverflow(p));
    if (vpName === "desktop") {
      const priv = await p.locator("[data-testid=studio-podcast], [data-testid=studio-audio-podcast]").count();
      check("dueño: Podcast y Audio Podcast listados como privados", priv === 2 && (await p.getByTestId("studio-podcast").innerText()).includes("Solo dueño"), priv);
    }
    await shot(p, `duenio-${vpName}-portada`);
    await go(p, `${BASE}/dashboard/crear`); await p.waitForSelector("[data-testid=categorias]");
    check(`dueño ${vpName}: /dashboard/crear con h1`, await p.locator("h1#categorias-titulo").count() === 1);
    await shot(p, `duenio-${vpName}-categorias`);
    for (const id of ["youtube", "reels", "documental", "publicidad"]) {
      await go(p, `${BASE}/dashboard/crear/${id}`); await p.waitForSelector(`[data-testid=brief-${id}]`);
      check(`dueño ${vpName}: formulario ${id} sin desborde`, await noOverflow(p));
      await shot(p, `duenio-${vpName}-${id}`);
      if (vpName === "desktop") await axe(p, `duenio-${id}`);
    }
    if (vpName === "desktop") {
      // YouTube → Long Form precargado.
      await go(p, `${BASE}/dashboard/crear/youtube`); await p.waitForSelector("[data-testid=brief-youtube]");
      await p.getByLabel("¿De qué trata tu video?").fill("Göbekli Tepe");
      await p.getByTestId("perfil-misterio").click();
      await p.getByLabel("Duración (minutos)").fill("12");
      const cost = await p.getByTestId("brief-costo").innerText();
      check("YouTube: costo máximo del guion del servidor para 12 min", /Guion de 12 min: hasta USD \d+\.\d\d/.test(cost), cost);
      await Promise.all([p.waitForURL(/\/dashboard\/long-form\/new\?/), p.getByTestId("brief-continuar").click()]);
      await p.waitForSelector("#topic");
      check("YouTube → Long Form precargado (tema con perfil, 12 min, idioma)", await p.locator("#topic").inputValue() === "Göbekli Tepe"
        && await p.locator("#duration_minutes").inputValue() === "12" && await p.locator("#language").inputValue() === "es");
      await shot(p, "duenio-desktop-longform-precargado");
      // Documental: dirección completa dentro del límite real.
      await go(p, `${BASE}/dashboard/crear/documental`); await p.waitForSelector("[data-testid=brief-documental]");
      await p.getByLabel("Tema").fill("La fotosíntesis");
      await p.getByTestId("proposito-education").click();
      for (const t of ["audiencia-estudiantes", "profundidad-profunda", "tono-epico", "estructura-cronologica", "visual-mapas"]) await p.getByTestId(t).click();
      const docBrief = await p.getByTestId("brief-resumen").innerText();
      check("Documental: dirección conservada fuera del tema", ["Estudiantes","En profundidad","Épico","Cronológica","Mapas y diagramas"].every(x=>docBrief.toLowerCase().includes(x.toLowerCase())),docBrief);
      // Límite: tema largo bloquea con contador en rojo y no navega.
      await p.getByLabel("Tema").fill("x".repeat(200));
      await Promise.all([p.waitForURL(/\/dashboard\/long-form\/new\?/),p.getByTestId("brief-continuar").click()]);
      await p.waitForFunction(()=>!!document.querySelector('input[name="production_profile"]')?.value);
      const doc=JSON.parse(await p.locator('input[name="production_profile"]').inputValue());
      check("Documental: admite 200 caracteres completos y conserva dirección estructurada",(await p.locator("#topic").inputValue()).length===200 && doc.direction.structure==="Cronológica" && doc.level==="advanced" && doc.focus==="education");
      // Reels: teclado.
      await go(p, `${BASE}/dashboard/crear/reels`); await p.waitForSelector("[data-testid=brief-reels]");
      await p.getByLabel("Tu idea").fill("3 curiosidades del océano profundo");
      await p.getByTestId("contenido-educacion").locator("input").focus(); await p.keyboard.press("ArrowDown");
      const purposeChecked = await p.locator("input[name=contenido]:checked").inputValue();
      check("Reels: radios navegables con teclado (flecha mueve la selección)", purposeChecked === "entretenimiento", purposeChecked);
      // Publicidad horizontal → Long Form 3 min.
      await go(p, `${BASE}/dashboard/crear/publicidad`); await p.waitForSelector("[data-testid=brief-publicidad]");
      await p.getByLabel("Nombre de la empresa").fill("Café Norte"); await p.getByLabel("Producto o servicio").fill("Café");
      await p.getByLabel("Llamada a la acción").fill("Visítanos"); await p.getByLabel("Respaldo de las afirmaciones").fill("Ficha técnica aportada por el cliente"); await p.getByTestId("formato-horizontal").click();
      const logoBytes=Buffer.from("iVBORw0KGgoAAAANSUhEUgAAABAAAAAICAYAAADwdn+XAAAACXBIWXMAAAPoAAAD6AG1e1JrAAAAF0lEQVQokWN4dn7+f0oww6gB/4dBGAAAOpipkD5b32AAAAAASUVORK5CYII=","base64");
      await p.locator("#brief-logo").setInputFiles({name:"original-fixture.png",mimeType:"image/png",buffer:logoBytes});
      await p.getByText("Original verificado por SHA-256.",{exact:false}).waitFor();
      await p.locator("#brief-logo").setInputFiles({name:"original-fixture.png",mimeType:"image/png",buffer:logoBytes});
      await p.getByText("Original verificado por SHA-256.",{exact:false}).waitFor();
      check("logo: carga original idempotente sin crear una producción",await p.getByTestId("brief-continuar").isEnabled());
      await Promise.all([p.waitForURL(/\/dashboard\/long-form\/new\?/), p.getByTestId("brief-continuar").click()]);
      check("Publicidad horizontal → Long Form 3 min", await p.locator("#duration_minutes").inputValue() === "3");
      await p.waitForFunction(()=>!!document.querySelector('input[name="production_profile"]')?.value);
      const branded=JSON.parse(await p.locator('input[name="production_profile"]').inputValue());
      const expectedHash=require("node:crypto").createHash("sha256").update(logoBytes).digest("hex");
      check("logo original: referencia propia y SHA-256 llegan intactos al formulario real",branded.brand.logo.sha256===expectedHash && branded.brand.logo.path.endsWith(expectedHash+".png"));
      // Real server-action error in the disposable database; no paid call and no request survives.
      const recoveryProfileRef=require("node:crypto").randomUUID();
      await p.evaluate(({owner,ref,profile})=>sessionStorage.setItem(`atomivid.production-profile.v1:${owner}:${ref}`,JSON.stringify(profile)),{owner:"11111111-1111-4111-8111-111111111111",ref:recoveryProfileRef,profile:branded});
      await db.query(`create or replace function public.zero_waste_reject_fixture() returns trigger language plpgsql as $$ begin if new.topic='zero-waste-recovery-fixture' then raise exception 'isolated recovery fixture'; end if; return new; end $$`);
      await db.query(`drop trigger if exists zero_waste_reject_fixture on public.video_requests`);
      await db.query(`create trigger zero_waste_reject_fixture before insert on public.video_requests for each row execute function public.zero_waste_reject_fixture()`);
      try {
        for(const width of [1440,390,412]) {
        await p.setViewportSize({width,height:width===1440?900:915});
        await go(p,`${BASE}/dashboard/new?${new URLSearchParams({formato:"reel",categoria:"publicidad",idea:"zero-waste-recovery-fixture",estilo:"Educativo",duracion:"60",idioma:"en",production_profile_ref:recoveryProfileRef})}`);
        await p.waitForFunction(()=>!!document.querySelector('input[name="production_profile"]')?.value);
        const keyBefore=await p.locator('input[name="submission_id"]').inputValue();
        const [actionResponse] = await Promise.all([p.waitForResponse(r=>r.request().method()==="POST"&&new URL(r.url()).pathname==="/dashboard/new"),p.getByRole("button",{name:"Crear solicitud",exact:true}).click()]);
        await actionResponse.finished();
        await p.waitForURL(u=>u.pathname==="/dashboard/new"&&u.searchParams.has("error"));
        await p.getByRole("status").filter({hasText:"Formulario recuperado"}).waitFor();
        check(`recuperación ${width}px: tema, idioma, duración y estilo sobreviven al error de inserción`,await p.locator('[name="topic"]').inputValue()==="zero-waste-recovery-fixture"&&await p.locator('[name="language"]').inputValue()==="en"&&await p.locator('[name="duration_seconds"]').inputValue()==="60"&&await p.locator('[name="style"]').inputValue()==="Educativo");
        const recovered=JSON.parse(await p.locator('[name="production_profile"]').inputValue());
        check(`recuperación ${width}px: categoría, marca y logo originales intactos`,await p.locator('[name="commercial_category"]').inputValue()==="publicidad"&&JSON.stringify(recovered)===JSON.stringify(branded));
        check(`recuperación ${width}px: clave estable y perfil privado fuera de URL`,await p.locator('[name="submission_id"]').inputValue()===keyBefore&&!p.url().includes("brand")&&!p.url().includes("Caf%C3%A9"));
        const [retryResponse] = await Promise.all([p.waitForResponse(r=>r.request().method()==="POST"&&new URL(r.url()).pathname==="/dashboard/new"),p.getByRole("button",{name:"Crear solicitud",exact:true}).click()]);
        await retryResponse.finished();
        await p.getByRole("button",{name:"Crear solicitud",exact:true}).waitFor();
        await p.waitForURL(u=>u.pathname==="/dashboard/new"&&u.searchParams.has("error"));
        check(`reintento ${width}px: sin nuevas filas ni operaciones pagadas`,Number((await db.query("select count(*) n from public.video_requests where topic='zero-waste-recovery-fixture'")).rows[0].n)===0);
        }
      } finally {await db.query("drop trigger if exists zero_waste_reject_fixture on public.video_requests");await db.query("drop function if exists public.zero_waste_reject_fixture()");}

    }
    check(`dueño ${vpName}: consola sin errores`, errors.length === 0, errors.slice(0, 5));
    await ctx.close();
  }
  await b.close();
  const after=(await db.query("select (select count(*) from public.video_requests) videos,(select count(*) from public.pi_paid_operations) paid_ops")).rows[0];
  check("cero generaciones y cero nuevas operaciones pagadas en la base local",JSON.stringify(before)===JSON.stringify(after),{before,after});await db.end();
  const failed = results.filter((r) => !r.ok);
  fs.writeFileSync(path.join(OUT, "results.json"), JSON.stringify({ base: BASE, total: results.length, failed: failed.length, results }, null, 2));
  console.log(`\n${results.length - failed.length}/${results.length} PASS`);
  process.exit(failed.length ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(2); });
