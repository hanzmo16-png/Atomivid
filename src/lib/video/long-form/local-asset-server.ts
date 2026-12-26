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
