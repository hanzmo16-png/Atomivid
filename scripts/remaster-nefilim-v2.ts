/**
 * ATOMIVID — Remasterización CINEMA ULTRA V2 de NEFILIM (USD 0.00 — CERO llamadas pagadas).
 *
 * Reutiliza 100% de los activos ya pagados y cacheados en Supabase Storage:
 *   - script.json + script-expansion.json (89 turnos, 4,054 palabras)
 *   - tts/*.mp3 (89 turnos Brian + Callie)
 *   - broll/*.mp4 (7 clips Runway/Veo, 60 s)
 *   - avatar/*.mp4 (13 clips HeyGen, 307 s)
 *   - img/*.png (16 escenas Recraft V4 standard)
 *
 * Correcciones aplicadas (trasladadas desde src/lib/podcast/v3/cinema-ultra-direction.ts):
 *   - P0: Encuadre face-safe 16:9 (fondo desenfocado + presentador completo sin recorte de rostro).
 *   - P1: Planos dinámicos 5–8 s (máximo absoluto 12 s) con Ken Burns suave (no contabilizado como video IA).
 *   - P2: Selección semántica estricta por sub-frase + guardia cultural/geográfica (img-12 solo en Mesoamérica).
 *   - P3: Auditoría semántica del storyboard + diagnóstico exacto de los cruces de V1 (pirámide mexicana).
 *
 * Conserva V1 (`final.mp4`, `audit.json`) 100% intacto. Sube a `final-v2.mp4` + `audit-v2.json`.
 */
import "dotenv/config";
import { createHash } from "node:crypto";
import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import ffprobeInstaller from "@ffprobe-installer/ffprobe";
import { createServiceClient } from "../src/lib/supabase/service";
import {
  auditStoryboardSemantics,
  buildFaceSafeAvatarFilter,
  NEFILIM_STILL_CATALOG,
  normalizeText,
  planVisualShotsForTurn,
  type PlannedVisualShot,
} from "../src/lib/podcast/v3/cinema-ultra-direction";

const run = promisify(execFile);
const BUCKET = "videos";
const PREFIX = process.env.NEFILIM_PREFIX?.trim() || "cinema-ultra-cert/nefilim-podcast-01";
const OUT_DIR = process.env.NEFILIM_V2_OUT_DIR?.trim() || "nefilim-v2-artifacts";

type Turn = { id: string; speaker: "HANS" | "VALERIA"; chapter: number; text: string };
type ScriptJson = { title: string; subtitle: string; turns: Turn[] };

const BROLL_ORDER = [
  { id: "broll-01-hermon", chapter: 0 },
  { id: "broll-02-canaan", chapter: 1 },
  { id: "broll-03-oath", chapter: 2 },
  { id: "broll-04-forge", chapter: 3 },
  { id: "broll-05-pillars", chapter: 4 },
  { id: "broll-06-deluge", chapter: 6 },
  { id: "broll-07-qumran", chapter: 7 },
];

const STILL_IDS = NEFILIM_STILL_CATALOG.map((a) => a.id);

async function storageRead(sb: ReturnType<typeof createServiceClient>, key: string): Promise<Buffer> {
  const { data, error } = await sb.storage.from(BUCKET).download(key);
  if (error || !data) throw new Error(`Missing cached asset ${key}: ${error?.message ?? "empty"}`);
  return Buffer.from(await data.arrayBuffer());
}

async function ffprobeDuration(filePath: string): Promise<number> {
  const { stdout } = await run(ffprobeInstaller.path, [
    "-v", "error", "-show_entries", "format=duration",
    "-of", "default=noprint_wrappers=1:nokey=1", filePath,
  ]);
  const d = Number(stdout.trim());
  if (!Number.isFinite(d) || d <= 0) throw new Error(`Invalid duration for ${filePath}`);
  return d;
}

function kenBurnsFilter(motion: PlannedVisualShot["motion"], frames: number): string {
  const f = Math.max(30, Math.round(frames));
  const common = `scale=2160:1215:force_original_aspect_ratio=increase,crop=2160:1215`;
  if (motion === "zoom_in") {
    return `${common},zoompan=z='min(zoom+0.0005,1.08)':x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':d=${f}:s=1920x1080:fps=30,format=yuv420p`;
  }
  if (motion === "zoom_out") {
    return `${common},zoompan=z='if(eq(on,1),1.08,max(zoom-0.0005,1.0))':x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':d=${f}:s=1920x1080:fps=30,format=yuv420p`;
  }
  if (motion === "pan_right") {
    return `${common},zoompan=z='1.06':x='(iw-iw/zoom)*on/${f}':y='ih/2-(ih/zoom/2)':d=${f}:s=1920x1080:fps=30,format=yuv420p`;
  }
  return `${common},zoompan=z='1.06':x='(iw-iw/zoom)*(1-on/${f})':y='ih/2-(ih/zoom/2)':d=${f}:s=1920x1080:fps=30,format=yuv420p`;
}

async function main() {
  await fs.mkdir(OUT_DIR, { recursive: true });
  const sb = createServiceClient();
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "nefilim-v2-"));
  try {
    // 1. Cargar guion exacto de V1 + expansión
    const baseScript = JSON.parse((await storageRead(sb, `${PREFIX}/script.json`)).toString("utf8")) as ScriptJson;
    let expTurns: Turn[] = [];
    try {
      expTurns = JSON.parse((await storageRead(sb, `${PREFIX}/script-expansion.json`)).toString("utf8")) as Turn[];
    } catch { /* opcional */ }
    const allTurns = [...baseScript.turns];
    for (const et of expTurns) {
      const idx = allTurns.findIndex((t) => t.chapter > et.chapter);
      if (idx >= 0) allTurns.splice(idx, 0, et);
      else allTurns.push(et);
    }

    // 2. Descargar audio existente (ZERO ElevenLabs calls)
    const turnAudio: Array<{ turn: Turn; localMp3: string; durSec: number; hasAvatar: boolean }> = [];
    let hansAvSec = 0;
    let valeriaAvSec = 0;
    const avSet = new Set<string>();
    for (const t of allTurns) {
      const buf = await storageRead(sb, `${PREFIX}/tts/${t.id}.mp3`);
      const localMp3 = path.join(tmp, `${t.id}.mp3`);
      await fs.writeFile(localMp3, buf);
      const durSec = await ffprobeDuration(localMp3);
      let hasAvatar = false;
      if (t.speaker === "HANS" && hansAvSec < 145) {
        hasAvatar = true;
        hansAvSec += durSec;
        avSet.add(t.id);
      } else if (t.speaker === "VALERIA" && valeriaAvSec < 145) {
        hasAvatar = true;
        valeriaAvSec += durSec;
        avSet.add(t.id);
      }
      turnAudio.push({ turn: t, localMp3, durSec, hasAvatar });
    }

    // 3. Diagnóstico exacto de los cruces semánticos de V1 (pirámide mexicana img-12)
    const v1Mismatches: Array<{ turnId: string; chapter: number; snippet: string }> = [];
    let v1StillIdx = 0;
    let v1BrollIdx = 0;
    for (const a of turnAudio) {
      if (a.hasAvatar) continue;
      if (v1BrollIdx < BROLL_ORDER.length && a.turn.chapter >= BROLL_ORDER[v1BrollIdx].chapter) {
        v1BrollIdx++;
        continue;
      }
      const chosen = STILL_IDS[v1StillIdx++ % STILL_IDS.length];
      if (chosen === "img-12") {
        const norm = normalizeText(a.turn.text);
        const mesoAsset = NEFILIM_STILL_CATALOG.find((x) => x.id === "img-12")!;
        const valid = mesoAsset.keywords.some((kw) => norm.includes(normalizeText(kw)));
        if (!valid) {
          v1Mismatches.push({ turnId: a.turn.id, chapter: a.turn.chapter, snippet: a.turn.text.slice(0, 180) });
        }
      }
    }
    console.log(`[diag-v1] Cruces de pirámide mexicana (img-12) fuera de contexto en V1: ${v1Mismatches.length}`);
    for (const m of v1Mismatches) console.log(`  - ${m.turnId} (cap ${m.chapter}): ${m.snippet}`);

    // 4. Descargar 7 B-roll IA, 13 Avatares HeyGen y 16 Imágenes Recraft (ZERO API calls!)
    const brollPaths = new Map<string, { path: string; durSec: number }>();
    for (const br of BROLL_ORDER) {
      const local = path.join(tmp, `${br.id}.mp4`);
      await fs.writeFile(local, await storageRead(sb, `${PREFIX}/broll/${br.id}.mp4`));
      brollPaths.set(br.id, { path: local, durSec: await ffprobeDuration(local) });
    }
    const avatarPaths = new Map<string, string>();
    for (const tid of avSet) {
      const local = path.join(tmp, `av-${tid}.mp4`);
      await fs.writeFile(local, await storageRead(sb, `${PREFIX}/avatar/${tid}.mp4`));
      avatarPaths.set(tid, local);
    }
    const stillMap = new Map<string, string>();
    for (const id of STILL_IDS) {
      const local = path.join(tmp, `${id}.png`);
      await fs.writeFile(local, await storageRead(sb, `${PREFIX}/img/${id}.png`));
      stillMap.set(id, local);
    }

    // 5. Concatenar audio y normalizar -16 LUFS
    const aList = path.join(tmp, "audio-list.txt");
    await fs.writeFile(aList, turnAudio.map((a) => `file '${a.localMp3}'`).join("\n"));
    const voiceWav = path.join(tmp, "voice.wav");
    await run("ffmpeg", ["-y", "-f", "concat", "-safe", "0", "-i", aList, "-ar", "48000", "-ac", "2", voiceWav]);
    const masteredWav = path.join(tmp, "mastered.wav");
    await run("ffmpeg", ["-y", "-i", voiceWav, "-af", "loudnorm=I=-16:TP=-1.5:LRA=11", "-ar", "48000", "-ac", "2", masteredWav]);

    // 6. Construir storyboard V2 (face-safe + ritmo 5–8 s + semántica estricta) y auditar ANTES de renderizar
    const visualSegs: string[] = [];
    const allPlannedShots: PlannedVisualShot[] = [];
    const recentIds: string[] = [];
    let brollIdx = 0;
    const faceSafeFilter = buildFaceSafeAvatarFilter(1920, 1080, 30);

    for (let i = 0; i < turnAudio.length; i++) {
      const a = turnAudio[i];
      if (a.hasAvatar) {
        const out = path.join(tmp, `seg-${String(i).padStart(3, "0")}-av.mp4`);
        await run("ffmpeg", [
          "-y", "-i", avatarPaths.get(a.turn.id)!, "-t", a.durSec.toFixed(3),
          "-filter_complex", faceSafeFilter,
          "-an", "-c:v", "libx264", "-preset", "veryfast", "-crf", "23", out,
        ]);
        visualSegs.push(out);
        continue;
      }

      let remaining = a.durSec;
      let startText = a.turn.text;
      if (brollIdx < BROLL_ORDER.length && a.turn.chapter >= BROLL_ORDER[brollIdx].chapter) {
        const brMeta = BROLL_ORDER[brollIdx++];
        const br = brollPaths.get(brMeta.id)!;
        const useDur = Math.min(remaining, br.durSec);
        const outBr = path.join(tmp, `seg-${String(i).padStart(3, "0")}-br.mp4`);
        await run("ffmpeg", [
          "-y", "-i", br.path, "-t", useDur.toFixed(3),
          "-vf", "scale=1920:1080:force_original_aspect_ratio=increase,crop=1920:1080,fps=30,format=yuv420p",
          "-an", "-c:v", "libx264", "-preset", "veryfast", "-crf", "23", outBr,
        ]);
        visualSegs.push(outBr);
        remaining -= useDur;
        const words = a.turn.text.split(/\s+/).filter(Boolean);
        startText = words.slice(Math.floor(words.length * (useDur / a.durSec))).join(" ") || a.turn.text;
      }

      if (remaining > 0.35) {
        const shots = planVisualShotsForTurn(startText, a.turn.chapter, remaining, recentIds, 6.5);
        for (const s of shots) {
          allPlannedShots.push(s);
          const frames = Math.max(30, Math.round(s.durationSec * 30));
          const outSt = path.join(tmp, `seg-${String(i).padStart(3, "0")}-s${s.index}.mp4`);
          await run("ffmpeg", [
            "-y", "-loop", "1", "-i", stillMap.get(s.stillId)!,
            "-t", s.durationSec.toFixed(3),
            "-vf", kenBurnsFilter(s.motion, frames),
            "-an", "-c:v", "libx264", "-preset", "veryfast", "-crf", "24", outSt,
          ]);
          visualSegs.push(outSt);
        }
      }
    }

    const semanticAudit = auditStoryboardSemantics(allPlannedShots);
    if (!semanticAudit.ok) {
      throw new Error(`STORYBOARD_AUDIT_FAILED: ${JSON.stringify(semanticAudit)}`);
    }

    const vList = path.join(tmp, "video-list.txt");
    await fs.writeFile(vList, visualSegs.map((f) => `file '${f}'`).join("\n"));
    const finalMp4 = path.join(OUT_DIR, "nefilim-final-v2.mp4");
    await run("ffmpeg", [
      "-y", "-f", "concat", "-safe", "0", "-i", vList, "-i", masteredWav,
      "-c:v", "copy", "-c:a", "aac", "-b:a", "128k", "-movflags", "+faststart", "-shortest", finalMp4,
    ]);

    const stat = await fs.stat(finalMp4);
    const finalDur = await ffprobeDuration(finalMp4);
    const sha256 = createHash("sha256").update(await fs.readFile(finalMp4)).digest("hex");
    if (stat.size > 1000 * 1024 * 1024) throw new Error(`MP4 V2 exceeds 1 GiB (${stat.size})`);

    const { error: upErr } = await sb.storage.from(BUCKET).upload(`${PREFIX}/final-v2.mp4`, await fs.readFile(finalMp4), {
      contentType: "video/mp4",
      upsert: true,
    });
    if (upErr) throw new Error(`Upload final-v2.mp4 failed: ${upErr.message}`);

    const auditV2 = {
      version: "v2",
      incrementalCostUsd: 0.0,
      durationSeconds: Number(finalDur.toFixed(2)),
      durationMinutes: Number((finalDur / 60).toFixed(2)),
      within3PctTolerance: finalDur >= 1746 && finalDur <= 1854,
      bytes: stat.size,
      sizeMiB: Number((stat.size / 1024 / 1024).toFixed(2)),
      sha256,
      avatarFraming: "face-safe-16x9 (blurred backdrop + full uncropped presenter)",
      avatarClips: avSet.size,
      brollSeconds: 60,
      dynamicStillShots: allPlannedShots.length,
      semanticAudit,
      v1PyramidMismatches: v1Mismatches,
    };
    await fs.writeFile(path.join(OUT_DIR, "audit-v2.json"), JSON.stringify(auditV2, null, 2));
    await sb.storage.from(BUCKET).upload(`${PREFIX}/audit-v2.json`, JSON.stringify(auditV2, null, 2), {
      contentType: "application/json",
      upsert: true,
    });
    console.log(`::notice title=nefilim_v2_audit::${JSON.stringify(auditV2)}`);
  } finally {
    await fs.rm(tmp, { recursive: true, force: true });
  }
}

main().catch((e) => {
  console.error(`::error title=nefilim_v2_error::${(e as Error).message}`);
  process.exit(1);
});
