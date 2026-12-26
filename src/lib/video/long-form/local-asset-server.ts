/**
 * Ephemeral loopback asset server (`127.0.0.1:0`) for Remotion renders.
 *
 * Eliminates signed Supabase URLs from Remotion `inputProps` entirely:
 * - Binds strictly to `127.0.0.1` on an OS-assigned ephemeral port.
 * - Serves only explicitly registered files via opaque paths (`/a/<nonce>/<id>-<name>`) with zero query strings or tokens.
 * - Supports `GET`, `HEAD`, and single-range `Range: bytes=...` (`206 Partial Content` / `416 Range Not Satisfiable`)
 *   required for Chromium `<video>`/`<audio>` seeking.
 * - Enforces path confinement (including symlink `realpath` check) inside `assetsDir`.
 */
import { randomBytes } from "node:crypto";
import fs from "node:fs";
import fsp from "node:fs/promises";
import http from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";

const MIME_BY_EXT: Record<string, string> = {
  ".mp4": "video/mp4",
  ".webm": "video/webm",
  ".mov": "video/quicktime",
  ".mp3": "audio/mpeg",
  ".wav": "audio/wav",
  ".m4a": "audio/mp4",
  ".ogg": "audio/ogg",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".svg": "image/svg+xml",
  ".json": "application/json; charset=utf-8",
  ".srt": "text/plain; charset=utf-8",
};

const SAFE_NAME_RE = /[^a-zA-Z0-9._-]+/g;

export type LocalAssetServer = {
  readonly baseUrl: string;
  readonly port: number;
  registerFile: (localPath: string, alias?: string) => Promise<string>;
  close: () => Promise<void>;
};

function sanitizeSegment(raw: string): string {
  const cleaned = path.basename(raw).replace(SAFE_NAME_RE, "-").replace(/^\.+/, "");
  return cleaned.slice(0, 80) || "asset";
}

function parseSingleRange(header: string | undefined, total: number): { start: number; end: number } | "invalid" | null {
  if (!header) return null;
  const m = header.trim().match(/^bytes=(\d*)-(\d*)$/);
  if (!m) return "invalid";
  const [, startRaw, endRaw] = m;
  if (!startRaw && !endRaw) return "invalid";
  if (total <= 0) return "invalid";

  if (!startRaw) {
    const suffix = Number(endRaw);
    if (!Number.isFinite(suffix) || suffix <= 0) return "invalid";
    const start = Math.max(0, total - suffix);
    return { start, end: total - 1 };
  }

  const start = Number(startRaw);
  const end = endRaw ? Number(endRaw) : total - 1;
  if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || start >= total || end < start) {
    return "invalid";
  }
  return { start, end: Math.min(end, total - 1) };
}

export async function startLocalAssetServer(assetsDir: string): Promise<LocalAssetServer> {
  const rootReal = await fsp.realpath(path.resolve(assetsDir));
  const prefix = `/a/${randomBytes(8).toString("hex")}/`;
  const files = new Map<string, { realPath: string; size: number; contentType: string }>();
  let seq = 0;

  const isInsideRoot = (candidateReal: string) =>
    candidateReal === rootReal || candidateReal.startsWith(`${rootReal}${path.sep}`);

  const server = http.createServer((req, res) => {
    const method = (req.method ?? "GET").toUpperCase();
    if (method !== "GET" && method !== "HEAD") {
      res.writeHead(405, { Allow: "GET, HEAD" }).end();
      return;
    }

    const rawUrl = req.url ?? "";
    // Reject query strings, null bytes, or encoded traversal attempts explicitly.
    if (rawUrl.includes("?") || rawUrl.includes("\0") || /%(?:2e|2f|5c)/i.test(rawUrl)) {
      res.writeHead(400).end();
      return;
    }

    if (!rawUrl.startsWith(prefix)) {
      res.writeHead(404).end();
      return;
    }

    const entry = files.get(rawUrl);
    if (!entry) {
      res.writeHead(404).end();
      return;
    }

    const range = parseSingleRange(req.headers.range, entry.size);
    if (range === "invalid") {
      res.writeHead(416, { "Content-Range": `bytes */${entry.size}` }).end();
      return;
    }

    const baseHeaders: http.OutgoingHttpHeaders = {
      "Content-Type": entry.contentType,
      "Accept-Ranges": "bytes",
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
    };

    if (range) {
      const len = range.end - range.start + 1;
      res.writeHead(206, {
        ...baseHeaders,
        "Content-Range": `bytes ${range.start}-${range.end}/${entry.size}`,
        "Content-Length": String(len),
      });
      if (method === "HEAD") {
        res.end();
        return;
      }
      fs.createReadStream(entry.realPath, { start: range.start, end: range.end }).on("error", () => res.destroy()).pipe(res);
      return;
    }

    res.writeHead(200, { ...baseHeaders, "Content-Length": String(entry.size) });
    if (method === "HEAD") {
      res.end();
      return;
    }
    fs.createReadStream(entry.realPath).on("error", () => res.destroy()).pipe(res);
  });

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      server.removeListener("error", reject);
      resolve();
    });
  });

  const port = (server.address() as AddressInfo).port;
  const baseUrl = `http://127.0.0.1:${port}`;
  let closed = false;

  return {
    baseUrl,
    port,
    async registerFile(localPath: string, alias?: string): Promise<string> {
      if (localPath.includes("\0")) throw new Error("local-asset-server: invalid path");
      const realPath = await fsp.realpath(path.resolve(localPath));
      if (!isInsideRoot(realPath)) {
        throw new Error("local-asset-server: path escapes assetsDir");
      }
      const stat = await fsp.stat(realPath);
      if (!stat.isFile()) throw new Error("local-asset-server: not a regular file");
      const ext = path.extname(alias ?? realPath).toLowerCase();
      const contentType = MIME_BY_EXT[ext] ?? "application/octet-stream";
      const safeName = sanitizeSegment(alias ?? path.basename(realPath));
      seq += 1;
      const route = `${prefix}${seq}-${safeName}`;
      files.set(route, { realPath, size: stat.size, contentType });
      return `${baseUrl}${route}`;
    },
    async close(): Promise<void> {
      if (closed) return;
      closed = true;
      files.clear();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

import os from "node:os";
import { fileURLToPath } from "node:url";
import { redactSignedUrl } from "@/lib/delivery/review-stream";

export type StageableRenderMedia = {
  audioUrl: string;
  musicUrl?: string;
  soundCues?: Array<{ src: string; [key: string]: unknown }>;
  scenes: Array<{ asset: { kind: string; url?: string; [key: string]: unknown }; [key: string]: unknown }>;
};

export type StagedRenderAssetsResult<T extends StageableRenderMedia> = {
  input: T;
  close: () => Promise<void>;
  stats: {
    downloadedCount: number;
    localFileCount: number;
    reusedCount: number;
    skippedLoopbackCount: number;
    totalBytes: number;
  };
};

const EXT_BY_MIME: Record<string, string> = {
  "video/mp4": ".mp4",
  "video/webm": ".webm",
  "video/quicktime": ".mov",
  "audio/mpeg": ".mp3",
  "audio/mp3": ".mp3",
  "audio/wav": ".wav",
  "audio/x-wav": ".wav",
  "audio/mp4": ".m4a",
  "audio/ogg": ".ogg",
  "image/png": ".png",
  "image/jpeg": ".jpg",
  "image/webp": ".webp",
  "image/svg+xml": ".svg",
};

const DEFAULT_FETCH_TIMEOUT_MS = 60_000;
const DEFAULT_MAX_ASSET_BYTES = 250 * 1024 * 1024; // 250 MiB safety guard per clip

function isAlreadyLoopbackOrData(rawUrl: string): boolean {
  if (rawUrl.startsWith("data:")) return true;
  try {
    const u = new URL(rawUrl);
    return u.protocol === "http:" && (u.hostname === "127.0.0.1" || u.hostname === "localhost" || u.hostname === "::1");
  } catch {
    return false;
  }
}

function inferExtension(rawUrl: string, contentType: string | null): string {
  const mime = (contentType ?? "").split(";")[0].trim().toLowerCase();
  if (EXT_BY_MIME[mime]) return EXT_BY_MIME[mime];
  try {
    const ext = path.extname(new URL(rawUrl).pathname).toLowerCase();
    if (ext && MIME_BY_EXT[ext]) return ext;
  } catch {
    // ignore invalid URL
  }
  return ".bin";
}

/**
 * Stages every remote (`http(s)://`) and `file://` media URL used by a Remotion render into an ephemeral
 * local directory and serves them via `startLocalAssetServer` (`127.0.0.1:0`).
 *
 * Guarantees:
 * - Zero signed URLs, query strings, or Supabase domains remain inside Remotion `inputProps`.
 * - Deduplicates repeated assets (e.g. music tracks reused across chapters).
 * - Sanitizes all download errors with `redactSignedUrl`.
 * - `close()` shuts down the loopback server and deletes the ephemeral temp directory.
 */
export async function stageRenderAssets<T extends StageableRenderMedia>(
  input: T,
  opts: {
    fetchImpl?: typeof fetch;
    timeoutMs?: number;
    maxAssetBytes?: number;
    tempDirPrefix?: string;
  } = {},
): Promise<StagedRenderAssetsResult<T>> {
  const fetchImpl = opts.fetchImpl ?? fetch;
  const timeoutMs = opts.timeoutMs ?? DEFAULT_FETCH_TIMEOUT_MS;
  const maxAssetBytes = opts.maxAssetBytes ?? DEFAULT_MAX_ASSET_BYTES;
  const tempDir = await fsp.mkdtemp(path.join(os.tmpdir(), opts.tempDirPrefix ?? "atomivid-render-stage-"));
  const server = await startLocalAssetServer(tempDir);
  const urlMap = new Map<string, string>();
  const inFlight = new Map<string, Promise<string>>();
  const stats = {
    downloadedCount: 0,
    localFileCount: 0,
    reusedCount: 0,
    skippedLoopbackCount: 0,
    totalBytes: 0,
  };
  let seq = 0;
  let cleaned = false;

  const close = async () => {
    if (cleaned) return;
    cleaned = true;
    await server.close().catch(() => {});
    await fsp.rm(tempDir, { recursive: true, force: true }).catch(() => {});
  };

  const stageOne = (rawUrl: string | undefined, hint: string): Promise<string | undefined> => {
    if (!rawUrl || !rawUrl.trim()) return Promise.resolve(rawUrl);
    if (isAlreadyLoopbackOrData(rawUrl)) {
      stats.skippedLoopbackCount += 1;
      return Promise.resolve(rawUrl);
    }
    const cached = urlMap.get(rawUrl);
    if (cached) {
      stats.reusedCount += 1;
      return Promise.resolve(cached);
    }
    const existing = inFlight.get(rawUrl);
    if (existing) {
      stats.reusedCount += 1;
      return existing;
    }

    const work = (async () => {
      seq += 1;
      const mySeq = seq;
      let localDest: string;
      if (rawUrl.startsWith("file://")) {
        const srcPath = fileURLToPath(rawUrl);
        const stat = await fsp.stat(srcPath);
        if (!stat.isFile()) throw new Error(`stage-render-assets: local path is not a file (${hint})`);
        if (stat.size > maxAssetBytes) throw new Error(`stage-render-assets: local asset exceeds ${maxAssetBytes} bytes (${hint})`);
        const ext = inferExtension(rawUrl, null);
        localDest = path.join(tempDir, `${String(mySeq).padStart(4, "0")}-${sanitizeSegment(hint)}${ext}`);
        await fsp.copyFile(srcPath, localDest);
        stats.localFileCount += 1;
        stats.totalBytes += stat.size;
      } else if (/^https?:\/\//i.test(rawUrl)) {
        let res: Response;
        try {
          res = await fetchImpl(rawUrl, { signal: AbortSignal.timeout(timeoutMs) });
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          throw new Error(`stage-render-assets: download failed for ${hint}: ${redactSignedUrl(msg)}`);
        }
        if (!res.ok) {
          throw new Error(`stage-render-assets: HTTP ${res.status} downloading ${hint} (${redactSignedUrl(rawUrl)})`);
        }
        const cl = Number(res.headers.get("content-length") ?? "0");
        if (Number.isFinite(cl) && cl > maxAssetBytes) {
          throw new Error(`stage-render-assets: asset exceeds ${maxAssetBytes} bytes (${hint})`);
        }
        const buf = Buffer.from(await res.arrayBuffer());
        if (buf.byteLength > maxAssetBytes) {
          throw new Error(`stage-render-assets: downloaded asset exceeds ${maxAssetBytes} bytes (${hint})`);
        }
        const ext = inferExtension(rawUrl, res.headers.get("content-type"));
        localDest = path.join(tempDir, `${String(mySeq).padStart(4, "0")}-${sanitizeSegment(hint)}${ext}`);
        await fsp.writeFile(localDest, buf);
        stats.downloadedCount += 1;
        stats.totalBytes += buf.byteLength;
      } else {
        throw new Error(`stage-render-assets: unsupported URL scheme for ${hint}`);
      }

      const opaqueUrl = await server.registerFile(localDest);
      urlMap.set(rawUrl, opaqueUrl);
      inFlight.delete(rawUrl);
      return opaqueUrl;
    })();
    inFlight.set(rawUrl, work);
    return work;
  };

  try {
    const audioUrl = (await stageOne(input.audioUrl, "voice")) ?? input.audioUrl;
    const musicUrl = input.musicUrl ? await stageOne(input.musicUrl, "music") : undefined;
    const soundCues = input.soundCues
      ? await Promise.all(
          input.soundCues.map(async (c, i) => ({
            ...c,
            src: (await stageOne(c.src, `cue-${i + 1}`)) ?? c.src,
          })),
        )
      : undefined;
    const scenes = await Promise.all(
      input.scenes.map(async (s, i) => {
        if (s.asset?.kind === "media" && typeof s.asset.url === "string") {
          return {
            ...s,
            asset: { ...s.asset, url: (await stageOne(s.asset.url, `scene-${i + 1}`)) ?? s.asset.url },
          };
        }
        return s;
      }),
    );

    return {
      input: {
        ...input,
        audioUrl,
        ...(musicUrl !== undefined ? { musicUrl } : {}),
        ...(soundCues !== undefined ? { soundCues } : {}),
        scenes,
      },
      close,
      stats,
    };
  } catch (err) {
    await close();
    throw err;
  }
}
