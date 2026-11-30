/** Starts the actual Next app against local GoTrue. No production credentials or services. */
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { createServer, request } from "node:http";
import { once } from "node:events";
import { join } from "node:path";
import { anonKey, signLocalJwt } from "./gotrue";

// NextURL normalizes numeric loopback hosts to localhost; use one host throughout so cookies survive redirects.
export const RECOVERY_SITE = "http://localhost:3100";

export async function startRecoveryApp(auth: { url: string; secret: string; mailpit: string }) {
  for (const url of [auth.url, auth.mailpit]) {
    if (new URL(url).hostname !== "127.0.0.1") throw new Error("RECOVERY_APP_REQUIRES_LOOPBACK");
  }
  // Next loads dotenv automatically. Refuse workspaces containing credentials, even with a sanitized child env.
  for (const name of [".env", ".env.local", ".env.development", ".env.development.local"]) {
    if (existsSync(name)) throw new Error("RECOVERY_APP_REQUIRES_CLEAN_ENV_FILES");
  }
  const probe = createServer();
  probe.listen(3100, "127.0.0.1");
  await once(probe, "listening");
  await new Promise<void>(resolve => probe.close(() => resolve()));

  const calls: string[] = [];
  let failGlobalLogout = false;
  // Supabase's client uses /auth/v1; the standalone GoTrue binary exposes the same routes at /.
  const gateway = createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    calls.push(`${req.method} ${url.pathname}${url.search}`);
    if (!url.pathname.startsWith("/auth/v1/")) { res.writeHead(404).end(); return; }
    if (failGlobalLogout && url.pathname === "/auth/v1/logout" && url.searchParams.get("scope") === "global") {
      res.writeHead(400, { "content-type": "application/json" }).end(JSON.stringify({ code: 400, msg: "isolated global logout failure" }));
      return;
    }
    const upstream = request(`${auth.url}${url.pathname.slice("/auth/v1".length)}${url.search}`, {
      method: req.method, headers: { ...req.headers, host: new URL(auth.url).host },
    }, response => { res.writeHead(response.statusCode ?? 502, response.headers); response.pipe(res); });
    upstream.on("error", () => { res.writeHead(502).end(); });
    req.pipe(upstream);
  });
  gateway.listen(0, "127.0.0.1");
  await once(gateway, "listening");
  const address = gateway.address();
  if (!address || typeof address === "string") throw new Error("GATEWAY_NOT_LISTENING");
  const supabase = `http://127.0.0.1:${address.port}`;
  const env: NodeJS.ProcessEnv = { NODE_ENV: "development" };
  for (const key of ["PATH", "HOME", "TMPDIR", "LD_LIBRARY_PATH"]) if (process.env[key]) env[key] = process.env[key];
  Object.assign(env, {
    NODE_ENV: "development", NEXT_TELEMETRY_DISABLED: "1",
    NEXT_PUBLIC_SUPABASE_URL: supabase, NEXT_PUBLIC_SUPABASE_ANON_KEY: anonKey(auth.secret),
    SUPABASE_SERVICE_ROLE_KEY: signLocalJwt(auth.secret, { role: "service_role" }),
    NEXT_PUBLIC_SITE_URL: RECOVERY_SITE,
  });
  const app = spawn(process.execPath, [join(process.cwd(), "node_modules/next/dist/bin/next"), "dev", "--webpack", "--hostname", "127.0.0.1", "--port", "3100"], {
    env, stdio: "ignore", detached: true,
  });
  let spawnError = false;
  app.on("error", () => { spawnError = true; });
  const stop = async () => {
    if (app.pid && app.exitCode === null) {
      const exited = once(app, "exit");
      try { process.kill(-app.pid, "SIGTERM"); } catch { /* already exited */ }
      const timer = setTimeout(() => { try { process.kill(-app.pid!, "SIGKILL"); } catch { /* already exited */ } }, 5000);
      await exited;
      clearTimeout(timer);
    }
    gateway.closeAllConnections();
    await new Promise<void>(resolve => gateway.close(() => resolve()));
  };
  try {
    const deadline = Date.now() + 150_000;
    while (Date.now() < deadline) {
      if (spawnError || app.exitCode !== null) throw new Error("RECOVERY_NEXT_EXITED_BEFORE_READY");
      const response = await fetch(`${RECOVERY_SITE}/forgot-password`, { signal: AbortSignal.timeout(3000) }).catch(() => null);
      if (response?.ok) return { calls, supabase, stop, failGlobalLogout: () => { failGlobalLogout = true; } };
      await new Promise(resolve => setTimeout(resolve, 500));
    }
    throw new Error("RECOVERY_NEXT_NOT_READY");
  } catch (error) { await stop(); throw error; }
}
