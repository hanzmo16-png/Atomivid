/**
 * Portada (T-20261030-1313-chatgpt-01, actualizada con el rediseño comercial: docs/commercial-redesign). USD 0, todo en
 * 127.0.0.1 (mismo arnés que qa-aceptacion). Samsung 390x844 y escritorio 1440x900: cuatro categorías, formulario de la
 * categoría, «Continuar» a los formularios reales de los motores, cero desbordamiento horizontal, sin herramientas
 * internas y sin envíos (POST) desde la portada.
 * Solo abre páginas y formularios: no crea solicitudes ni autoriza nada.
 *
 *   E2E_OUT=<dir> node home.cjs     (lanzado por infra/run-e2e.sh con E2E_SCRIPT=simple-ux/home.cjs)
 */
const path = require("node:path"), fs = require("node:fs");
const { chromium } = require(process.env.PLAYWRIGHT_MODULE ?? "playwright");
const { Client } = require(process.env.HARNESS_PG_MODULE ?? "pg");
const BASE = process.env.E2E_BASE ?? "http://127.0.0.1:3100";
const OUT = path.resolve(process.env.E2E_OUT ?? "simple-ux-out"); fs.mkdirSync(OUT, { recursive: true });
const OWNER = { id: "11111111-1111-4111-8111-111111111111", email: "pilot-owner@local.test", password: "local-pass-owner-1" };
// Preparaciones de guion (PR #258): en curso aunque antigua, fallida vieja, fallida reciente y fallida vieja abierta con ?script_job=.
const JOBS = { R: ["c258a000-0000-4000-8000-000000000001", "running", 30, "c258 guion en curso antiguo"], O: ["c258a000-0000-4000-8000-000000000002", "failed", 20, "c258 guion fallido viejo"],
  N: ["c258a000-0000-4000-8000-000000000003", "failed", 1, "c258 guion fallido reciente"], S: ["c258a000-0000-4000-8000-000000000004", "failed", 25, "c258 guion fallido abierto"] };
const ANDROID_UA = "Mozilla/5.0 (Linux; Android 14; SM-A155M) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Mobile Safari/537.36";
const DEVICES = {
  "samsung-390": { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2.75, userAgent: ANDROID_UA },
  "desktop-1440": { viewport: { width: 1440, height: 900 } },
};
const IDEA = "La leyenda urbana del fantasma del metro de la Ciudad de México";
let fails = 0, passes = 0;
const check = (name, ok, detail) => { ok ? passes++ : fails++; console.log(`${ok ? "PASS" : "FAIL"}  ${name}${ok ? "" : "  " + JSON.stringify(detail ?? null).slice(0, 400)}`); return !!ok; };
const overflow = (p) => p.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);

(async () => {
  const db = new Client({ connectionString: process.env.HARNESS_PG_URL }); await db.connect();
  for (const [id, status, days, topic] of Object.values(JOBS)) {
    await db.query("insert into public.documentary_script_jobs(id,user_id,input_hash,topic,status,stage,error_message,failure_kind,created_at,updated_at) values ($1,$2,$3,$4,$5,'Investigación',$6,$7,now() - ($8 || ' days')::interval, case when $5 = 'running' then now() else now() - ($8 || ' days')::interval end) on conflict (id) do nothing",
      [id, OWNER.id, `c258-${id}`, topic, status, status === "failed" ? "Fallo técnico de prueba" : null, status === "failed" ? "technical" : null, String(days)]);
  }
  const snapshot = async () => JSON.stringify((await db.query("select id,status,updated_at,error_message from public.documentary_script_jobs where id = any($1) order by id", [Object.values(JOBS).map((j) => j[0])])).rows);
  const before = await snapshot();
  const browser = await chromium.launch({ executablePath: process.env.E2E_CHROME || undefined });
  try {
    for (const [dev, opts] of Object.entries(DEVICES)) {
      const ctx = await browser.newContext({ ...opts, locale: "es-MX" });
      await ctx.addInitScript(() => { try { localStorage.setItem("atomivid_onboarding_completed_v1", "1"); } catch {} });
      const p = await ctx.newPage(); p.setDefaultTimeout(60000);
      await p.goto(`${BASE}/login`); await p.fill("input[name=email]", OWNER.email); await p.fill("input[name=password]", OWNER.password);
      await p.locator("form button[type=submit]").last().click(); await p.waitForURL(/\/dashboard/);
      const home = async () => { await p.goto(`${BASE}/dashboard`); await p.getByTestId("crear-inicio").waitFor(); };
      // Envíos hechos MIENTRAS se está en la portada (/dashboard); lo que hagan otras pantallas no cuenta aquí.
      const posts = []; p.on("request", (r) => { if (r.method() !== "GET" && new URL(p.url()).pathname === "/dashboard" && !/_next|__nextjs|webpack|hmr/.test(r.url())) posts.push(`${r.method()} ${r.url()}`); });

      await home();
      await p.screenshot({ path: path.join(OUT, `${dev}-01-portada.png`), fullPage: true });
      // Rediseño comercial (docs/commercial-redesign): la portada empieza por «¿Qué clase de video quieres producir?» con
      // cuatro categorías sobre los motores Long Form y Reel. Podcast ya no es una opción pública de la portada.
      const root = p.getByTestId("crear-inicio");
      check(`[${dev}] pregunta «¿Qué clase de video quieres producir?»`, (await root.getByRole("heading", { level: 2 }).first().innerText()).includes("¿Qué clase de video quieres producir?"));
      const cats = await root.locator("[data-testid^=categoria-]").evaluateAll((li) => li.map((x) => x.getAttribute("data-testid")));
      check(`[${dev}] cuatro categorías comerciales`, cats.join("|") === "categoria-youtube|categoria-reels|categoria-documental|categoria-publicidad", cats);
      check(`[${dev}] Podcast no es una opción de la portada`, await root.locator("[data-testid=crear-podcast], [data-testid=categoria-podcast]").count() === 0);
      const ov = await overflow(p); check(`[${dev}] sin desplazamiento horizontal en la portada`, ov <= 1, `${ov}px`);
      const hrefs = await root.locator("a[href]").evaluateAll((a) => a.map((x) => x.getAttribute("href")));
      check(`[${dev}] la portada solo enlaza a categorías existentes y al plan`, hrefs.every((h) => /^\/dashboard\/crear\/(youtube|reels|documental|publicidad)$/.test(h) || h === "/dashboard/billing"), hrefs);
      const text = await root.innerText();
      check(`[${dev}] sin lenguaje técnico en la portada`, !/dry run|command center|log|github|visual-test|webhook|worker/i.test(text), text.slice(0, 200));
      check(`[${dev}] «Mis proyectos» sigue en la misma pantalla`, await p.locator("#proyectos").count() === 1);

      // Reels: la tarjeta abre su formulario y «Continuar» abre el formulario real del Reel con la idea y el estilo.
      await p.getByTestId("categoria-reels").locator("a").click(); await p.waitForURL(/\/dashboard\/crear\/reels/);
      await p.getByTestId("brief-reels").waitFor();
      await p.getByLabel("Tu idea").fill(IDEA); await p.getByTestId("contenido-terror").click();
      await p.screenshot({ path: path.join(OUT, `${dev}-02-reel-elegido.png`), fullPage: true });
      await p.getByTestId("brief-continuar").click(); await p.waitForURL(/\/dashboard\/new\?formato=reel/);
      await p.locator("textarea#topic, input#topic").first().waitFor();
      check(`[${dev}] Reel abre /dashboard/new con la idea escrita`, (await p.locator("#topic").inputValue()) === IDEA);
      check(`[${dev}] Reel: el tipo de contenido elegido llega como estilo`, (await p.locator("select#style").inputValue()) === "Historias de terror", await p.locator("select#style").inputValue());
      const ov2 = await overflow(p); check(`[${dev}] formulario del Reel sin desplazamiento horizontal`, ov2 <= 1, `${ov2}px`);
      await p.screenshot({ path: path.join(OUT, `${dev}-03-reel-formulario.png`), fullPage: true });
      await p.goBack(); await p.getByTestId("brief-reels").waitFor();
      check(`[${dev}] volver atrás regresa al formulario de la categoría`, /\/dashboard\/crear\/reels/.test(p.url()), p.url());

      // Entrada directa a /dashboard/new: igual que antes (sin estilo automático).
      await p.goto(`${BASE}/dashboard/new`);
      check(`[${dev}] /dashboard/new directo sin cambios`, await p.getByTestId("crear-inicio").count() === 0 && await p.getByTestId("desde-categoria").count() === 0);

      // YouTube: ruta real o «Disponible pronto» (sin enlace).
      await home();
      const yt = p.getByTestId("categoria-youtube");
      if ((await yt.getAttribute("data-available")) !== "1") {
        check(`[${dev}] youtube: sin acceso se explica y no tiene enlace`, await yt.locator("a").count() === 0 && /Disponible pronto/.test(await yt.innerText()));
      } else {
        await yt.locator("a").click(); await p.getByTestId("brief-youtube").waitFor();
        await p.getByLabel("¿De qué trata tu video?").fill(IDEA.slice(0, 150));
        await p.getByTestId("brief-continuar").click(); await p.waitForURL(/\/dashboard\/long-form\/new/);
        await p.waitForFunction(() => !!document.querySelector('input[name="production_profile"]')?.value);
        const profile = JSON.parse(await p.locator('input[name="production_profile"]').inputValue());
        check(`[${dev}] youtube: idea íntegra y dirección estructurada fuera de la URL`, (await p.locator("input[name=topic]").inputValue()) === IDEA.slice(0, 150) && profile.category === "youtube" && profile.direction?.narrative === "documental cinematográfico" && !new URL(p.url()).searchParams.has("production_profile"));
        await p.screenshot({ path: path.join(OUT, `${dev}-04-youtube.png`), fullPage: true });
      }

      // Podcast Personalizado: con un borrador en el paso 9, la entrada nueva abre Participantes y no lo borra.
      // La entrada directa (sin modo ni entrada) sigue reanudando ese borrador. No se archiva ni se borra ningún episodio.
      const PRIOR_TITLE = "Borrador previo E2E paso 9";
      const PRIOR = JSON.stringify({ step: 9, title: PRIOR_TITLE, topic: "tema que no se debe perder", episodeId: null });
      await p.evaluate((raw) => localStorage.setItem("atomivid.podcast.asistente.v2", raw), PRIOR);
      await p.goto(`${BASE}/dashboard/podcast`);
      await p.locator('[data-testid="podcast-wizard"][data-hydrated="1"]').waitFor();
      await p.waitForFunction((title) => {
        try {
          const d = JSON.parse(localStorage.getItem("atomivid.podcast.asistente.v2") || "null");
          return d && d.step === 9 && d.title === title && Array.isArray(d.participants);
        } catch { return false; }
      }, PRIOR_TITLE);
      const priorSaved = await p.evaluate(() => localStorage.getItem("atomivid.podcast.asistente.v2"));
      const resumed = await p.getByTestId("wizard-step-title").innerText();
      const resumedBody = await p.getByTestId("podcast-wizard").innerText();
      check(`[${dev}] /dashboard/podcast directo reanuda el borrador del paso 9`, /Paso 4 de 4: Revisar y generar/.test(resumed) && resumedBody.includes(PRIOR_TITLE), resumed);
      check(`[${dev}] la entrada directa no aparca el borrador`, await p.getByTestId("podcast-recuperar-borrador").count() === 0);

      // Podcast es un estudio privado del dueño (rediseño comercial): la entrada «Personalizado» se abre con su URL.
      await p.goto(`${BASE}/dashboard/podcast?${new URLSearchParams({ modo: "personalizado", entrada: `nueva-${require("node:crypto").randomUUID()}`, idea: IDEA })}`);
      await p.waitForURL(/\/dashboard\/podcast\?/);
      await p.locator('[data-testid="podcast-wizard"][data-hydrated="1"]').waitFor();
      await p.getByTestId("wizard-step-title").filter({ hasText: "Contenido" }).waitFor();
      const freshUrl = new URL(p.url());
      check(`[${dev}] Podcast Personalizado: URL con modo, entrada nueva e idea`, freshUrl.searchParams.get("modo") === "personalizado" && /^nueva-/.test(freshUrl.searchParams.get("entrada") || "") && freshUrl.searchParams.get("idea") === IDEA, p.url());
      check(`[${dev}] Podcast Personalizado abre la pantalla 1 (Participantes)`, /Paso 1 de 4: Contenido/.test(await p.getByTestId("wizard-step-title").innerText()));
      check(`[${dev}] la idea de la portada sigue a la vista`, (await p.getByTestId("podcast-idea-conservada").innerText()).includes(IDEA));
      const bag = await p.evaluate(() => ({ main: localStorage.getItem("atomivid.podcast.asistente.v2"), recovery: localStorage.getItem("atomivid.podcast.asistente.v2.recuperable") }));
      const parked = bag.recovery ? JSON.parse(bag.recovery).items : [];
      const mainDraft = bag.main ? JSON.parse(bag.main) : {};
      check(`[${dev}] el borrador del paso 9 queda recuperable, byte a byte`, parked.some((x) => x.raw === priorSaved), { steps: parked.map((x) => x.step) });
      check(`[${dev}] la configuración nueva está en el paso 1 y conserva la idea`, mainDraft.step === 0 && mainDraft.topic === IDEA, mainDraft);
      await p.screenshot({ path: path.join(OUT, `${dev}-06-podcast-personalizado.png`), fullPage: true });

      await p.getByTestId("podcast-recuperar-borrador").click();
      await p.getByTestId("wizard-step-title").filter({ hasText: "Revisar y generar" }).waitFor();
      await p.locator('[data-testid="podcast-wizard"][data-hydrated="1"]').waitFor();
      const recovered = await p.getByTestId("podcast-wizard").innerText();
      check(`[${dev}] recuperar devuelve el paso 9`, /Paso 4 de 4: Revisar y generar/.test(await p.getByTestId("wizard-step-title").innerText()) && recovered.includes(PRIOR_TITLE));
      const after = await p.evaluate(() => ({ main: localStorage.getItem("atomivid.podcast.asistente.v2"), recovery: localStorage.getItem("atomivid.podcast.asistente.v2.recuperable") }));
      const restoredMain = after.main ? JSON.parse(after.main) : {};
      check(`[${dev}] al recuperar, el paso 9 vuelve a ser el borrador activo`, restoredMain.step === 9 && restoredMain.title === PRIOR_TITLE && restoredMain.topic === "tema que no se debe perder", restoredMain);
      const still = after.recovery ? JSON.parse(after.recovery).items : [];
      check(`[${dev}] la configuración nueva no se borra al recuperar la anterior`, still.some((x) => { try { return JSON.parse(x.raw).topic === IDEA; } catch { return false; } }));
      await p.goto(`${BASE}/dashboard/podcast`);
      await p.locator('[data-testid="podcast-wizard"][data-hydrated="1"]').waitFor();
      check(`[${dev}] otra entrada directa sigue en el borrador recuperado`, /Paso 4 de 4: Revisar y generar/.test(await p.getByTestId("wizard-step-title").innerText()) && (await p.getByTestId("podcast-wizard").innerText()).includes(PRIOR_TITLE));

      check(`[${dev}] la portada no envía nada (cero POST/PUT/PATCH/DELETE)`, posts.length === 0, posts.slice(0, 5));

      // PR #258: preparaciones de guion en «Mis proyectos».
      await home();
      const jobCard = (t) => p.locator("li", { hasText: t }).filter({ has: p.locator(`a[href^="/dashboard/long-form/jobs/"]`) });
      const folded = p.getByTestId("guiones-antiguos");
      check(`[${dev}] guiones: en curso (aunque antiguo) y fallido reciente siguen a la vista`, await jobCard(JOBS.R[3]).first().isVisible() && await jobCard(JOBS.N[3]).first().isVisible());
      check(`[${dev}] guiones: el fallido de hace más de 7 días está plegado («Guiones antiguos sin terminar»)`, await folded.count() === 1 && await folded.locator("li", { hasText: JOBS.O[3] }).count() === 1 && !(await jobCard(JOBS.O[3]).first().isVisible()));
      await folded.locator("summary").click();
      const oBtn = await jobCard(JOBS.O[3]).first().locator("button").count(), nBtn = await jobCard(JOBS.N[3]).first().locator("button").count();
      check(`[${dev}] guiones: al desplegar, el plegado se ve y conserva su acción`, await jobCard(JOBS.O[3]).first().isVisible() && oBtn >= 1 && oBtn === nBtn, { oBtn, nBtn });
      await p.goto(`${BASE}/dashboard?script_job=${JOBS.S[0]}`); await p.locator("#proyectos").waitFor();
      check(`[${dev}] guiones: el abierto con ?script_job= queda a la vista aunque sea viejo`, await jobCard(JOBS.S[3]).first().isVisible() && await p.getByTestId("guiones-antiguos").locator("li", { hasText: JOBS.S[3] }).count() === 0);
      await p.screenshot({ path: path.join(OUT, `${dev}-05-guiones.png`), fullPage: true });
      await ctx.close();
    }
  } catch (e) { check("sin errores inesperados", false, String(e?.stack ?? e).slice(0, 600)); }
  finally {
    await browser.close();
    check("guiones: plegar no escribe nada (estado y fechas de las 4 preparaciones intactos)", (await snapshot()) === before);
    await db.query("delete from public.documentary_script_jobs where id = any($1)", [Object.values(JOBS).map((j) => j[0])]); await db.end();
  }
  console.log(`RESULTADO ${fails === 0 ? "OK" : "FALLA"} pass=${passes} fail=${fails}`);
  process.exit(fails === 0 ? 0 : 1);
})();
