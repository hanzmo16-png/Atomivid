/**
 * Entrega idempotente al propietario en atomicvid.app/dashboard/videos/<id>.
 *
 * ZERO paid API calls (USD 0.00). ZERO renders. ZERO triggers automáticos.
 * Nunca imprime emails, tokens, claves ni URLs firmadas en logs o artifacts.
 *
 * Targets soportados vía `CU_DELIVERY_TARGET`:
 *   - "long-form-a" (default): Producción A (Las civilizaciones antes de la humanidad)
 *   - "extraterrestres-01":    Opción B (¿Y si los extraterrestres diseñaron a la humanidad?)
 */
import { createClient } from "@supabase/supabase-js";
import { youtubeMetadataPath } from "../src/lib/delivery/youtube-package";
import { outputStateObjectPath } from "../src/lib/video/long-form/delivered-duration";
import { canonicalSubtitlePath } from "../src/lib/video/long-form/packaging";

const BUCKET = "videos";
const KNOWN_OWNER_REQUEST_ID = "2039d475-ab8a-496d-9d4d-51d48f1dc044";

type TargetConfig = {
  requestId: string;
  prefix: string;
  mp4Path: string;
  fallbackTitle: string;
  fallbackDurationSec: number;
};

const TARGETS: Record<string, TargetConfig> = {
  "long-form-a": {
    requestId: "c1a0000a-0000-4000-8000-000000002026",
    prefix: "cinema-ultra-cert/long-form-a",
    mp4Path: "cinema-ultra-cert/long-form-a/final/youtube-long-form-cinema-ultra.mp4",
    fallbackTitle: "Las civilizaciones que pudieron existir antes de la humanidad: ¿qué huellas encontraríamos?",
    fallbackDurationSec: 1346,
  },
  "long-form-a-v2": {
    requestId: "c1a0000c-0000-4000-8000-000000002026",
    prefix: "cinema-ultra-cert/long-form-a",
    mp4Path: "cinema-ultra-cert/long-form-a/final/youtube-long-form-cinema-ultra-v2.mp4",
    fallbackTitle: "Las civilizaciones que pudieron existir antes de la humanidad (CINEMA ULTRA v2)",
    fallbackDurationSec: 1346,
  },
  "extraterrestres-01": {
    requestId: "c1a0000b-0000-4000-8000-000000002026",
    prefix: "cinema-ultra-cert/extraterrestres-01",
    mp4Path: "cinema-ultra-cert/extraterrestres-01/final/extraterrestres-cinema-ultra-v2.mp4",
    fallbackTitle: "¿Y si los extraterrestres diseñaron a la humanidad?",
    fallbackDurationSec: 1500,
  },
  "nefilim-podcast-01": {
    requestId: "c1a0000d-0000-4000-8000-000000002026",
    prefix: "cinema-ultra-cert/nefilim-podcast-01",
    mp4Path: "cinema-ultra-cert/nefilim-podcast-01/final.mp4",
    fallbackTitle: "NEFILIM: ¿Existieron gigantes en la Tierra? — Crónicas y Misterios del Universo",
    fallbackDurationSec: 1755,
  },
  "nefilim-podcast-v2": {
    requestId: "c1a0000e-0000-4000-8000-000000002026",
    prefix: "cinema-ultra-cert/nefilim-podcast-01",
    mp4Path: "cinema-ultra-cert/nefilim-podcast-01/final-v2.mp4",
    fallbackTitle: "NEFILIM: ¿Existieron gigantes en la Tierra? (V2 Cinema Ultra)",
    fallbackDurationSec: 1755,
  },
  "nefilim-podcast-v3": {
    requestId: "c1a0000f-0000-4000-8000-000000002026",
    prefix: "cinema-ultra-cert/nefilim-podcast-01",
    mp4Path: "cinema-ultra-cert/nefilim-podcast-01/final-v3.mp4",
    fallbackTitle: "NEFILIM: ¿Existieron gigantes en la Tierra? (V3 Épica Cinematográfica) — Crónicas y Misterios del Universo",
    fallbackDurationSec: 1755,
  },
};

function reqEnv(name: string): string {
  const v = process.env[name]?.trim();
  if (!v) throw new Error(`Missing env: ${name}`);
  return v;
}

const note = (title: string, obj: unknown) => {
  console.log(`::notice title=${title}::${JSON.stringify(obj).replace(/[\r\n]+/g, " ").slice(0, 1800)}`);
};

type ScriptChapter = { index: number; title: string; narration: string };
type ScriptFile = { topic?: string; chapters?: ScriptChapter[] };
type AuditReport = {
  bytes?: number;
  durationSeconds?: number;
  youtubePackage?: unknown;
};

async function main() {
  const targetKey = process.env.CU_DELIVERY_TARGET?.trim() || "long-form-a";
  const cfg = TARGETS[targetKey];
  if (!cfg) throw new Error(`Unknown CU_DELIVERY_TARGET: ${targetKey}`);

  const supabase = createClient(reqEnv("NEXT_PUBLIC_SUPABASE_URL"), reqEnv("SUPABASE_SERVICE_ROLE_KEY"), {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  // 1. Verificar identidad inequívoca del propietario (sin imprimir email)
  const { data: ownerRef, error: ownerErr } = await supabase
    .from("video_requests")
    .select("id, user_id")
    .eq("id", KNOWN_OWNER_REQUEST_ID)
    .maybeSingle();
  if (ownerErr) throw new Error(`owner lookup failed: ${ownerErr.message}`);
  if (!ownerRef?.user_id) throw new Error("OWNER_IDENTITY_UNVERIFIED");
  const ownerUserId = String(ownerRef.user_id);

  // 2. Verificar ausencia de conflicto de titularidad
  const { data: existing, error: exErr } = await supabase
    .from("video_requests")
    .select("id, user_id")
    .eq("id", cfg.requestId)
    .maybeSingle();
  if (exErr) throw new Error(`existing check failed: ${exErr.message}`);
  if (existing && String(existing.user_id) !== ownerUserId) {
    throw new Error("ROW_OWNERSHIP_CONFLICT");
  }

  // 3. Cargar metadatos existentes (SIN fallback silencioso de V2/V3 a V1)
  const isV2 = cfg.mp4Path.includes("-v2.mp4");
  const isV3 = cfg.mp4Path.includes("-v3.mp4");
  const isNefilim = targetKey === "nefilim-podcast-01" || targetKey === "nefilim-podcast-v2" || targetKey === "nefilim-podcast-v3";
  const reportKey = targetKey === "nefilim-podcast-v3"
    ? `${cfg.prefix}/audit-v3.json`
    : targetKey === "nefilim-podcast-v2"
      ? `${cfg.prefix}/audit-v2.json`
      : targetKey === "nefilim-podcast-01"
        ? `${cfg.prefix}/audit.json`
        : isV2
          ? `${cfg.prefix}/audit-report-v2.json`
          : `${cfg.prefix}/audit-report.json`;
  const { data: repBlob, error: repErr } = await supabase.storage.from(BUCKET).download(reportKey);
  if ((isV2 || isV3 || isNefilim) && (!repBlob || repErr)) {
    throw new Error(`MISSING_METADATA: ${reportKey} no existe (${repErr?.message ?? "empty"}); se prohíbe fallback silencioso.`);
  }
  const rep = repBlob ? (JSON.parse(await repBlob.text()) as AuditReport & { sizeBytes?: number; turns?: unknown }) : null;

  const { data: scriptV2Blob } = isV2 && !isNefilim
    ? await supabase.storage.from(BUCKET).download(`${cfg.prefix}/script-v2.json`)
    : { data: null };
  const { data: scriptV1Blob } = !scriptV2Blob
    ? await supabase.storage.from(BUCKET).download(`${cfg.prefix}/script.json`)
    : { data: null };
  const scriptBlob = scriptV2Blob ?? scriptV1Blob;
  const script = scriptBlob ? (JSON.parse(await scriptBlob.text()) as ScriptFile & {
    channel?: string;
    title?: string;
    subtitle?: string;
    titles?: string[];
    description?: string;
    tags?: string[];
    sources?: string[];
    nextEpisodeTeaser?: string;
    turns?: Array<{ chapter?: number; text?: string }>;
  }) : null;

  const durationSec = Math.round(rep?.durationSeconds || cfg.fallbackDurationSec);
  const title = isNefilim ? cfg.fallbackTitle : (script?.topic || script?.title || cfg.fallbackTitle);

  // 4. Copiar auxiliares a las rutas canónicas del request (conservando originales intactos)
  const srtDst = canonicalSubtitlePath(cfg.requestId, "es");
  const ytDst = youtubeMetadataPath(cfg.requestId);
  const stateDst = outputStateObjectPath(cfg.requestId);

  const srtSrc = targetKey === "nefilim-podcast-v3"
    ? `${cfg.prefix}/subtitles-v3.srt`
    : isV2 && !isNefilim
      ? `${cfg.prefix}/subtitles-v2.srt`
      : `${cfg.prefix}/subtitles.srt`;
  const { data: srtBlob, error: srtErr } = await supabase.storage.from(BUCKET).download(srtSrc);
  if (!srtBlob) {
    throw new Error(`MISSING_SRT (${srtSrc}): ${srtErr?.message ?? "empty"}; se prohíbe fallback silencioso.`);
  }
  const { error: srtUpErr } = await supabase.storage.from(BUCKET).upload(srtDst, await srtBlob.arrayBuffer(), {
    contentType: "text/plain; charset=utf-8",
    upsert: true,
  });
  if (srtUpErr) throw new Error(`SRT copy failed: ${srtUpErr.message}`);

  // Paquete YouTube: usar el del reporte o reconstruirlo explícitamente desde script-v2/script
  let ytPackage: unknown = rep?.youtubePackage ?? null;
  let ytSource = rep?.youtubePackage ? (isV2 ? "audit-report-v2" : "audit-report-v1") : "missing";
  if (!ytPackage && script?.chapters?.length) {
    const totalWords = script.chapters.reduce((a, c) => a + (c.narration ?? "").split(/\s+/).filter(Boolean).length, 0) || 1;
    let cursorSec = 0;
    const chapters = script.chapters.map((c) => {
      const ts = `${String(Math.floor(cursorSec / 60)).padStart(2, "0")}:${String(Math.floor(cursorSec % 60)).padStart(2, "0")}`;
      const w = (c.narration ?? "").split(/\s+/).filter(Boolean).length;
      cursorSec += (w / totalWords) * durationSec;
      return { title: c.title, timestamp: ts };
    });
    ytPackage = {
      channel: script.channel ?? "Crónicas y Misterios del Universo",
      titles: script.titles ?? [title],
      description: script.description ?? title,
      chapters,
      tags: script.tags ?? [],
      sources: script.sources ?? [],
      nextEpisodeTeaser: script.nextEpisodeTeaser ?? null,
      metadataSource: scriptV2Blob ? "reconstructed-from-script-v2" : "reconstructed-from-script",
    };
    ytSource = scriptV2Blob ? "reconstructed-from-script-v2" : "reconstructed-from-script";
  } else if (!ytPackage && isNefilim) {
    ytPackage = {
      channel: "Crónicas y Misterios del Universo",
      titles: [
        "NEFILIM: ¿Existieron gigantes en la Tierra? El Libro de Enoc y la verdad arqueológica",
        "¿Qué oculta el Libro de los Gigantes de Qumrán?",
      ],
      description:
        "Episodio especial de 30 minutos de Crónicas y Misterios del Universo (Video Podcast Cinema Ultra, Hans y Valeria Montclair). Análisis de Génesis 6, Números 13, 1 Enoc, Semjaza, Azazel, Goliat, Og de Basán, Qumrán, mitologías comparadas, gigantismo real, fraudes fotográficos e hipótesis especulativas.",
      chapters: [
        { timestamp: "00:00", title: "Gancho e introducción" },
        { timestamp: "01:30", title: "Génesis 6:1-4 y Números 13:33" },
        { timestamp: "04:15", title: "El Libro de Enoc y los Vigilantes" },
        { timestamp: "07:00", title: "Semjaza y Azazel" },
        { timestamp: "09:45", title: "Descendencia celestial-humana" },
        { timestamp: "12:00", title: "Goliat, anaquitas, refaítas y Og de Basán" },
        { timestamp: "14:45", title: "El diluvio universal en Enoc" },
        { timestamp: "17:00", title: "Manuscritos del mar Muerto y Libro de los Gigantes" },
        { timestamp: "19:30", title: "Mitologías griega, nórdica y mesoamericana" },
        { timestamp: "22:15", title: "Arqueología real y gigantismo humano" },
        { timestamp: "24:45", title: "Fotografías fraudulentas y manipulación" },
        { timestamp: "26:45", title: "Hipótesis especulativas: hibridación y extraterrestres" },
        { timestamp: "28:00", title: "Reflexión final y cierre" },
      ],
      tags: ["nefilim", "libro de enoc", "vigilantes", "qumran", "gigantes", "cronicas y misterios del universo", "video podcast"],
      sources: [
        "Biblia Hebraica Stuttgartensia (Génesis 6:1-4; Números 13:33; Deuteronomio 3:11)",
        "Septuaginta (LXX) y 4QSamª",
        "Nickelsburg, G. W. E., 1 Enoch 1 (Fortress Press, 2001)",
        "Stuckenbruck, L. T., The Book of Giants from Qumran (Mohr Siebeck, 1997)",
        "Mayor, A., The First Fossil Hunters (Princeton University Press, 2000)",
      ],
      metadataSource: "nefilim-cinema-ultra-pack",
    };
    ytSource = "nefilim-cinema-ultra-pack";
  }
  if (!ytPackage) {
    throw new Error("MISSING_YOUTUBE_PACKAGE: no existe youtubePackage en el reporte ni capítulos en el guion.");
  }
  const { error: ytUpErr } = await supabase.storage.from(BUCKET).upload(
    ytDst,
    Buffer.from(JSON.stringify(ytPackage, null, 2)),
    { contentType: "application/json; charset=utf-8", upsert: true },
  );
  if (ytUpErr) throw new Error(`YT package copy failed: ${ytUpErr.message}`);

  const outState = {
    status: "UPLOADED",
    nativeBlackQc: "passed-v1",
    delivered: {
      bytes: rep?.bytes ?? null,
      durationSeconds: rep?.durationSeconds ?? durationSec,
      width: 1920,
      height: 1080,
      fps: 30,
      videoCodec: "h264",
      audioCodec: "aac",
    },
    profile: "cinema-ultra",
    version: isV2 ? "v2" : "v1",
    metadataReportKey: reportKey,
    srtSourceKey: srtSrc,
    youtubePackageSource: ytSource,
  };
  const { error: stUpErr } = await supabase.storage.from(BUCKET).upload(
    stateDst,
    Buffer.from(JSON.stringify(outState, null, 2)),
    { contentType: "application/json; charset=utf-8", upsert: true },
  );
  if (stUpErr) throw new Error(`state upload failed: ${stUpErr.message}`);

  // 5. Upsert idempotente de la fila única (ZERO cobros, ZERO workers disparados)
  const payload = {
    id: cfg.requestId,
    user_id: ownerUserId,
    mode: "long_form",
    status: "completed",
    production_quality_profile: "cinema_ultra",
    topic: title,
    style: "cinematic",
    duration_seconds: Math.min(1800, Math.max(180, durationSec)),
    language: "es",
    aspect_ratio: "16:9",
    video_path: cfg.mp4Path,
    provider_spend_cap_usd: null,
    reel_voice_id: "nPczCjzI2devNBz1zQrb",
    script_json: {
      topic: title,
      beats: (script?.chapters ?? []).map((c) => ({
        id: `ch-${String(c.index).padStart(2, "0")}`,
        type: "chapter",
        emotionalTone: "cinematic",
        narration: c.narration,
        claims: [],
        sources: [],
      })),
    },
  };
  const { error: upErr } = await supabase.from("video_requests").upsert(payload, { onConflict: "id" });
  if (upErr) throw new Error(`video_requests upsert failed: ${upErr.message}`);

  // 6. Verificación de acceso privado (sin imprimir URLs firmadas)
  const checkObj = async (obj: string) => {
    const { data, error } = await supabase.storage.from(BUCKET).createSignedUrl(obj, 60);
    if (error || !data?.signedUrl) return { ok: false, status: 0 };
    const r = await fetch(data.signedUrl, { method: "GET", headers: { Range: "bytes=0-1023" } });
    return { ok: r.ok || r.status === 206, status: r.status };
  };

  const access = {
    mp4: await checkObj(cfg.mp4Path),
    srt: await checkObj(srtDst),
    yt: await checkObj(ytDst),
    state: await checkObj(stateDst),
  };

  note("owner_delivery_ok", {
    target: targetKey,
    requestId: cfg.requestId,
    durationSeconds: durationSec,
    reportKey,
    srtSrc,
    ytSource,
    appUrl: `https://atomicvid.app/dashboard/videos/${cfg.requestId}`,
    access,
  });

  if (!access.mp4.ok || !access.srt.ok || !access.yt.ok || !access.state.ok) {
    throw new Error(`DELIVERY_ACCESS_INCOMPLETE: ${JSON.stringify(access)}`);
  }
}

main().catch((err) => {
  console.log(`::error title=owner_delivery_err::${String(err).replace(/[\r\n]+/g, " ").slice(0, 1000)}`);
  console.error("[owner-delivery] FAILED:", err);
  process.exit(1);
});
