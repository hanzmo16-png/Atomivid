/**
 * Identidad de CONTENIDO de los recursos visuales de un documental (calidad
 * visual M1).
 *
 * Causa raíz confirmada: `dedupKey` era "<beat>:<tipo>:<posición>" —
 * identificaba la RANURA, no el contenido—, y el ejecutor tomaba
 * `candidates[0]` de cada búsqueda sin memoria de lo ya usado. La misma
 * consulta (la misma descripción reciclada) devolvía el mismo clip de
 * Pexels para varias escenas: p. ej. el mismo hombre en una puerta cuatro
 * veces en dos minutos.
 *
 * Un recurso se considera YA USADO en el documental si coincide en
 * cualquiera de estas claves:
 * 1. Identificador estable del proveedor (p. ej. "pexels-video-123") — el
 *    mismo clip en otra resolución/URL.
 * 2. URL canónica (host en minúsculas, sin query ni fragmento: firmas,
 *    tamaños y parámetros de compresión no crean un recurso nuevo).
 * 3. SHA-256 del contenido descargado — el mismo archivo bajo otro id/URL.
 * 4. Hash perceptual (dHash 64 bits, distancia de Hamming ≤ umbral) de la
 *    imagen o de UN fotograma del video — la misma imagen recomprimida o
 *    redimensionada.
 *
 * La identidad es la del RECURSO, no la del tratamiento: la misma imagen
 * con otro zoom/Ken Burns sigue siendo el mismo recurso.
 *
 * Límites (documentados, no ocultos): el dHash es de imagen completa —
 * NO detecta recortes fuertes, espejados ni el mismo sujeto fotografiado
 * desde otro ángulo; en video solo compara un fotograma (≈1 s), así que
 * dos clips distintos de la misma toma larga pueden no coincidir. Al
 * reducir a 9×8 la textura fina desaparece: dos imágenes DISTINTAS pero
 * casi planas (cielo, pared lisa) pueden quedar a distancia ≤ umbral y
 * tratarse como duplicado (falso positivo del lado seguro: se descarta un
 * candidato válido, nunca se repite uno).
 */
import { createHash } from "node:crypto";
import { spawn } from "node:child_process";
import ffmpegInstaller from "@ffmpeg-installer/ffmpeg";

export type AssetIdentity = {
  provider?: string;
  /** Id estable del proveedor (nunca la URL firmada). */
  sourceId?: string;
  canonicalUrl?: string;
  sha256?: string;
  /** dHash 64 bits en hex (16 caracteres). */
  dhash?: string;
  /** dHash 256 bits (17×16, 64 caracteres hex): evita falsos positivos entre escenas distintas que comparten encuadre/viñeta. */
  dhash256?: string;
  /** Por qué no hay dHash, si falta (p. ej. "sharp_unavailable"). */
  dhashUnavailable?: string;
};

export const PERCEPTUAL_DUPLICATE_MAX_DISTANCE = 6;
/** 256 bits (17×16): ≤20 bits (~7.8%) atrapa redimensionado/recompresión sin confundir escenas distintas del mismo estilo. */
export const PERCEPTUAL_256_DUPLICATE_MAX_DISTANCE = 20;

export function canonicalizeUrl(url: string | undefined): string | undefined {
  if (!url) return undefined;
  try {
    const u = new URL(url);
    return `${u.protocol}//${u.host.toLowerCase()}${u.pathname.replace(/\/+$/, "")}`;
  } catch {
    return url.split(/[?#]/)[0];
  }
}

export function sha256Hex(buffer: Buffer): string {
  return createHash("sha256").update(buffer).digest("hex");
}

export function hammingHex(a: string, b: string): number {
  let d = 0;
  for (let i = 0; i < Math.min(a.length, b.length); i++) {
    let x = parseInt(a[i], 16) ^ parseInt(b[i], 16);
    while (x) {
      d += x & 1;
      x >>= 1;
    }
  }
  return d + Math.abs(a.length - b.length) * 4;
}

export type PerceptualMatchInfo = {
  algorithm: "dhash256" | "dhash64_legacy";
  distance: number;
  threshold: number;
  isDuplicate: boolean;
  lowEntropy: boolean;
};

/**
 * Detects sparse/low-gradient hashes (e.g. heavily letterboxed, black-framed,
 * or dark deep-space backgrounds where most horizontal pixel differences are zero).
 */
export function isLowEntropyHash(hex: string | undefined): boolean {
  if (!hex || hex.length === 0) return false;
  let ones = 0;
  const totalBits = hex.length * 4;
  for (let i = 0; i < hex.length; i++) {
    let v = parseInt(hex[i], 16);
    if (!Number.isFinite(v)) return false;
    while (v) {
      ones += v & 1;
      v >>= 1;
    }
  }
  const ratio = ones / totalBits;
  return ratio < 0.12 || ratio > 0.88;
}

/** Detailed perceptual comparison returning algorithm, Hamming distance, threshold, and low-entropy flag. */
export function perceptualDistance(
  a: Pick<AssetIdentity, "dhash" | "dhash256">,
  b: Pick<AssetIdentity, "dhash" | "dhash256">,
): PerceptualMatchInfo | null {
  if (a.dhash256 && b.dhash256) {
    const distance = hammingHex(a.dhash256, b.dhash256);
    return {
      algorithm: "dhash256",
      distance,
      threshold: PERCEPTUAL_256_DUPLICATE_MAX_DISTANCE,
      isDuplicate: distance <= PERCEPTUAL_256_DUPLICATE_MAX_DISTANCE,
      lowEntropy: isLowEntropyHash(a.dhash256) || isLowEntropyHash(b.dhash256),
    };
  }
  if (a.dhash && b.dhash) {
    const distance = hammingHex(a.dhash, b.dhash);
    return {
      algorithm: "dhash64_legacy",
      distance,
      threshold: PERCEPTUAL_DUPLICATE_MAX_DISTANCE,
      isDuplicate: distance <= PERCEPTUAL_DUPLICATE_MAX_DISTANCE,
      lowEntropy: isLowEntropyHash(a.dhash) || isLowEntropyHash(b.dhash),
    };
  }
  return null;
}

/** Decide si dos identidades son duplicado perceptual: prefiere dHash-256 si ambas lo tienen; si no, usa dHash-64 heredado. */
export function perceptualDuplicate(a: Pick<AssetIdentity, "dhash" | "dhash256">, b: Pick<AssetIdentity, "dhash" | "dhash256">): boolean {
  return perceptualDistance(a, b)?.isDuplicate ?? false;
}

async function computeDhash(buffer: Buffer, width: number, height: number): Promise<string> {
  const sharp = (await import("sharp")).default;
  const raw = await sharp(buffer).grayscale().resize(width, height, { fit: "fill" }).raw().toBuffer();
  let bits = "";
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width - 1; x++) bits += raw[y * width + x] > raw[y * width + x + 1] ? "1" : "0";
  }
  let hex = "";
  for (let i = 0; i < bits.length; i += 4) hex += parseInt(bits.slice(i, i + 4), 2).toString(16);
  return hex;
}

/** dHash de una imagen (9×8 en escala de grises, gradiente horizontal). */
export async function dhashImage(buffer: Buffer): Promise<string> {
  return computeDhash(buffer, 9, 8);
}

/** dHash de mayor detalle (17×16 = 256 bits) para distinguir escenas diferentes con el mismo estilo/viñeta. */
export async function dhash256Image(buffer: Buffer): Promise<string> {
  return computeDhash(buffer, 17, 16);
}

/**
 * Un fotograma PNG del video (≈1 s) vía ffmpeg. Desde ARCHIVO temporal, no
 * desde stdin: los MP4 de Pexels traen el índice (moov) al final y ffmpeg no
 * puede buscarlo en un pipe (la auditoría de Panamá lo demostró: 19/19
 * videos sin hash perceptual con la versión por pipe).
 */
/**
 * Binarios de ffmpeg a probar, en orden (T-20261126-0322): FFMPEG_BIN (misma convención que subtitle-track.ts), el
 * binario versionado que declara el repositorio (@ffmpeg-installer/ffmpeg) y, por último, «ffmpeg» del PATH. Antes se
 * invocaba solo por nombre: en un ejecutor sin ffmpeg en PATH el dHash de video se perdía en silencio.
 */
export function ffmpegCandidates(env: Record<string, string | undefined> = process.env): string[] {
  const out = [env.FFMPEG_BIN?.trim(), ffmpegInstaller.path, "ffmpeg"].filter((x): x is string => !!x);
  return [...new Set(out)];
}

/** Un fotograma con UN binario. Si el binario no arranca (ENOENT/EACCES) el error lo dice, para probar el siguiente. */
function frameWith(bin: string, input: string): Promise<Buffer> {
  return new Promise<Buffer>((resolve, reject) => {
    const proc = spawn(bin, ["-v", "error", "-ss", "1", "-i", input, "-frames:v", "1", "-f", "image2pipe", "-vcodec", "png", "pipe:1"]);
    const chunks: Buffer[] = [];
    const timer = setTimeout(() => proc.kill("SIGKILL"), 30_000);
    proc.stdout.on("data", (c: Buffer) => chunks.push(c));
    proc.on("error", (err: NodeJS.ErrnoException) => { clearTimeout(timer); reject(Object.assign(new Error(`ffmpeg_spawn_${err.code ?? "error"}`), { notStarted: true })); });
    proc.on("close", (code) => { clearTimeout(timer); return code === 0 && chunks.length > 0 ? resolve(Buffer.concat(chunks)) : reject(new Error(`ffmpeg_frame_${code}`)); });
  });
}

async function videoFrame(buffer: Buffer): Promise<Buffer> {
  const { mkdtemp, writeFile, rm } = await import("node:fs/promises");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const dir = await mkdtemp(join(tmpdir(), "atomivid-frame-"));
  const input = join(dir, "clip.mp4");
  try {
    await writeFile(input, buffer);
    // Solo se pasa al siguiente binario si este NO arrancó; un fallo de extracción (archivo inválido) es definitivo:
    // nunca se reintenta hasta «conseguir» un hash, y queda como dhashUnavailable con su motivo.
    let last: Error = new Error("ffmpeg_unavailable");
    for (const bin of ffmpegCandidates()) {
      try { return await frameWith(bin, input); } catch (err) {
        last = err as Error;
        if (!(err as { notStarted?: boolean }).notStarted) throw err;
      }
    }
    throw last;
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}

/** Identidad de contenido de un buffer descargado (el dHash es best-effort y se reporta si falta). */
export async function contentIdentity(buffer: Buffer, mediaType: "image" | "video"): Promise<Pick<AssetIdentity, "sha256" | "dhash" | "dhash256" | "dhashUnavailable">> {
  const sha256 = sha256Hex(buffer);
  try {
    const frame = mediaType === "video" ? await videoFrame(buffer) : buffer;
    const [dhash, dhash256] = await Promise.all([dhashImage(frame), dhash256Image(frame)]);
    return { sha256, dhash, dhash256 };
  } catch (err) {
    return { sha256, dhashUnavailable: err instanceof Error ? err.message.slice(0, 80) : "unknown" };
  }
}

export type DuplicateMatch = { key: "sourceId" | "canonicalUrl" | "sha256" | "dhash"; shotId: string; distance?: number };

/**
 * Registro de todo el documental: qué recurso usa cada escena. Se siembra
 * con los registros durables YA completados (reintentos: la continuidad no
 * depende del orden de ejecución) antes de elegir ningún candidato nuevo.
 */
export class DocumentAssetRegistry {
  private readonly bySourceId = new Map<string, string>();
  private readonly byUrl = new Map<string, string>();
  private readonly bySha = new Map<string, string>();
  private readonly hashes: { dhash?: string; dhash256?: string; shotId: string }[] = [];
  private readonly byShot = new Map<string, AssetIdentity>();

  register(shotId: string, identity: AssetIdentity): void {
    this.byShot.set(shotId, identity);
    if (identity.sourceId) this.bySourceId.set(`${identity.provider ?? ""}:${identity.sourceId}`, shotId);
    if (identity.canonicalUrl) this.byUrl.set(identity.canonicalUrl, shotId);
    if (identity.sha256) this.bySha.set(identity.sha256, shotId);
    if (identity.dhash || identity.dhash256) this.hashes.push({ dhash: identity.dhash, dhash256: identity.dhash256, shotId });
  }

  /** Antes de descargar: id del proveedor o URL canónica ya usados por OTRA escena. */
  findByReference(identity: Pick<AssetIdentity, "provider" | "sourceId" | "canonicalUrl">, exceptShotId?: string): DuplicateMatch | null {
    const bySource = identity.sourceId ? this.bySourceId.get(`${identity.provider ?? ""}:${identity.sourceId}`) : undefined;
    if (bySource && bySource !== exceptShotId) return { key: "sourceId", shotId: bySource };
    const byUrl = identity.canonicalUrl ? this.byUrl.get(identity.canonicalUrl) : undefined;
    if (byUrl && byUrl !== exceptShotId) return { key: "canonicalUrl", shotId: byUrl };
    return null;
  }

  /** Después de descargar: mismo contenido exacto o perceptualmente casi idéntico. */
  findByContent(identity: Pick<AssetIdentity, "sha256" | "dhash" | "dhash256">, exceptShotId?: string): DuplicateMatch | null {
    const bySha = identity.sha256 ? this.bySha.get(identity.sha256) : undefined;
    if (bySha && bySha !== exceptShotId) return { key: "sha256", shotId: bySha };
    if (identity.dhash || identity.dhash256) {
      for (const h of this.hashes) {
        if (h.shotId === exceptShotId) continue;
        if (perceptualDuplicate(identity, h)) {
          const distance = identity.dhash256 && h.dhash256
            ? hammingHex(identity.dhash256, h.dhash256)
            : identity.dhash && h.dhash
              ? hammingHex(identity.dhash, h.dhash)
              : undefined;
          return { key: "dhash", shotId: h.shotId, distance };
        }
      }
    }
    return null;
  }

  identityOf(shotId: string): AssetIdentity | undefined {
    return this.byShot.get(shotId);
  }

  get size(): number {
    return this.byShot.size;
  }
}
