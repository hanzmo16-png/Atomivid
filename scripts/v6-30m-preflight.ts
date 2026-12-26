/**
 * Zero-spend preflight check for a 30-minute commercial Tier B Cinematic V6 documentary (Gemini-first).
 *
 * Strictly read-only & zero-cost:
 * - Never prints secret values (checks presence by name only).
 * - Never calls paid providers (Anthropic, Gemini, ElevenLabs, Runway, fal.ai).
 * - Explicitly verifies Anthropic is NOT required under Gemini-first routing.
 * - Computes verified Tier B budget against a hard USD cap (default USD 15.00).
 * - Checks Supabase 900 MiB working ceiling (output-policy.ts), runner disk headroom,
 *   and ephemeral loopback asset server bind readiness (`127.0.0.1:0`).
 *
 * Usage:
 *   npx tsx scripts/v6-30m-preflight.ts --dry-run --cap-usd=15 --model=gemini-3.5-flash-lite --elevenlabs-rate=0.2
 */
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { GEMINI_SCRIPT_KNOWN_RATES, resolveScriptProvider } from "../src/lib/providers/script/gemini-script";
import { LONG_FORM_OUTPUT_POLICY, renderMaxVideoKbps } from "../src/lib/video/long-form/output-policy";
import { startLocalAssetServer } from "../src/lib/video/long-form/local-asset-server";

export type PreflightInput = {
  durationMinutes: number;
  capUsd: number;
  geminiModel: "gemini-3.5-flash-lite" | "gemini-3.8-flash";
  elevenLabsUsdPer1kChars: number;
  recraftHeroImages: number;
  runwayClips5s: number;
  contingencyPct: number;
  env?: Record<string, string | undefined>;
  freeDiskBytes?: number;
};

export type PreflightReport = {
  verdict: "GO_READY" | "NO_GO";
  mode: "dry-run-usd-0";
  scriptProvider: "gemini" | "anthropic";
  anthropicRequired: boolean;
  secretsPresent: Record<string, boolean>;
  missingRequiredSecrets: string[];
  budget: {
    capUsd: number;
    geminiScriptUsd: number;
    brianVoiceUsd: number;
    recraftHeroUsd: number;
    runwayVideoUsd: number;
    pexelsStockUsd: number;
    musicAndSfxUsd: number;
    providerSubtotalUsd: number;
    contingencyPct: number;
    contingencyUsd: number;
    totalExpectedUsd: number;
    githubActionsPublicUsd: number;
    githubActionsConservativeUsd: number;
    totalWithConservativeComputeUsd: number;
    withinCap: boolean;
  };
  storage: {
    durationSeconds: number;
    supabaseWorkingCeilingMiB: number;
    autoVideoMaxKbps: number;
    estimatedFinalMp4MiB: number;
    fitsWithoutReencode: boolean;
    freeDiskGiB: number | null;
    diskOk: boolean;
  };
  loopbackServerOk: boolean;
  blockers: string[];
  warnings: string[];
};

const round2 = (n: number) => Math.round(n * 100) / 100;

export function buildTierB30MinBudget(input: Pick<PreflightInput, "durationMinutes" | "capUsd" | "geminiModel" | "elevenLabsUsdPer1kChars" | "recraftHeroImages" | "runwayClips5s" | "contingencyPct">) {
  const rates = GEMINI_SCRIPT_KNOWN_RATES[input.geminiModel] ?? GEMINI_SCRIPT_KNOWN_RATES["gemini-3.5-flash-lite"];
  // ~20k input / ~14k output tokens for a 30-min commercial script + review round.
  const scale = input.durationMinutes / 30;
  const geminiScriptUsd = round2(((20_000 * rates.inputUsdPer1MTokens + 14_000 * rates.outputUsdPer1MTokens) / 1e6) * scale);
  // Measured V1 Brian rate: ~14.3 chars/s => ~26,000 chars for 30 min.
  const voiceChars = Math.round(input.durationMinutes * 60 * 14.44);
  const brianVoiceUsd = round2((voiceChars / 1000) * input.elevenLabsUsdPer1kChars);
  // Verified fal.ai Recraft V4 Styles: $0.035/image.
  const recraftHeroUsd = round2(input.recraftHeroImages * 0.035);
  // Verified Runway gen4_turbo: $0.05/s * 5 s = $0.25/clip.
  const runwayVideoUsd = round2(input.runwayClips5s * 0.25);
  const providerSubtotalUsd = round2(geminiScriptUsd + brianVoiceUsd + recraftHeroUsd + runwayVideoUsd);
  const contingencyUsd = round2(providerSubtotalUsd * (input.contingencyPct / 100));
  const totalExpectedUsd = round2(providerSubtotalUsd + contingencyUsd);
  // Measured V2/V1 render ratio: 4.67x–6.10x realtime => conservative 185 min for 30 min.
  const conservativeJobMin = Math.ceil(input.durationMinutes * 6.17);
  const githubActionsConservativeUsd = round2(conservativeJobMin * 0.006);
  const totalWithConservativeComputeUsd = round2(totalExpectedUsd + githubActionsConservativeUsd);
  return {
    capUsd: input.capUsd,
    geminiScriptUsd,
    brianVoiceUsd,
    recraftHeroUsd,
    runwayVideoUsd,
    pexelsStockUsd: 0,
    musicAndSfxUsd: 0,
    providerSubtotalUsd,
    contingencyPct: input.contingencyPct,
    contingencyUsd,
    totalExpectedUsd,
    githubActionsPublicUsd: 0,
    githubActionsConservativeUsd,
    totalWithConservativeComputeUsd,
    withinCap: totalExpectedUsd <= input.capUsd && totalWithConservativeComputeUsd <= input.capUsd,
  };
}

export async function runV630MinPreflight(input: PreflightInput): Promise<PreflightReport> {
  const env = input.env ?? process.env;
  const scriptProvider = resolveScriptProvider({ styleMode: "entertainment", env });
  const anthropicRequired = scriptProvider === "anthropic";

  const requiredSecrets = [
    ...(scriptProvider === "gemini" ? ["GEMINI_API_KEY"] : ["ANTHROPIC_API_KEY"]),
    "ELEVENLABS_API_KEY",
    "FAL_KEY",
    "RUNWAY_API_KEY",
    "PEXELS_API_KEY",
    "SUPABASE_URL",
    "SUPABASE_SERVICE_ROLE_KEY",
  ];
  const secretsPresent: Record<string, boolean> = {};
  for (const name of [...requiredSecrets, "ANTHROPIC_API_KEY"]) {
    secretsPresent[name] = Boolean(env[name]?.trim());
  }
  const missingRequiredSecrets = requiredSecrets.filter((name) => !secretsPresent[name]);

  const budget = buildTierB30MinBudget(input);

  const durationSeconds = input.durationMinutes * 60;
  const ceilingBytes = LONG_FORM_OUTPUT_POLICY.demonstratedStorageMaxBytes;
  const autoVideoMaxKbps = renderMaxVideoKbps(durationSeconds, ceilingBytes);
  const estimatedFinalMp4MiB = round2((((autoVideoMaxKbps + 192) * 1000 * durationSeconds) / 8) / (1024 * 1024));
  const fitsWithoutReencode = estimatedFinalMp4MiB <= ceilingBytes / (1024 * 1024);

  let freeDiskGiB: number | null = null;
  if (input.freeDiskBytes !== undefined) {
    freeDiskGiB = round2(input.freeDiskBytes / (1024 ** 3));
  } else {
    try {
      const stat = await fs.statfs(os.tmpdir());
      freeDiskGiB = round2((stat.bavail * stat.bsize) / (1024 ** 3));
    } catch {
      freeDiskGiB = null;
    }
  }
  const diskOk = freeDiskGiB === null ? true : freeDiskGiB >= 6.0;

  let loopbackServerOk = false;
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "atomivid-preflight-"));
  try {
    const srv = await startLocalAssetServer(tmpDir);
    try {
      loopbackServerOk = srv.baseUrl.startsWith("http://127.0.0.1:");
    } finally {
      await srv.close();
    }
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
  }

  const blockers: string[] = [];
  const warnings: string[] = [];

  if (missingRequiredSecrets.length > 0) {
    blockers.push(`Faltan credenciales requeridas: ${missingRequiredSecrets.join(", ")}`);
  }
  if (!budget.withinCap) {
    blockers.push(
      `Presupuesto excede techo USD ${budget.capUsd.toFixed(2)} (esperado $${budget.totalExpectedUsd.toFixed(2)}, con cota cómputo $${budget.totalWithConservativeComputeUsd.toFixed(2)})`,
    );
  }
  if (!fitsWithoutReencode) {
    blockers.push(`MP4 estimado (${estimatedFinalMp4MiB} MiB) excede techo Supabase (${Math.round(ceilingBytes / (1024 * 1024))} MiB)`);
  }
  if (!diskOk) {
    blockers.push(`Espacio libre en disco insuficiente (${freeDiskGiB} GiB < 6.0 GiB)`);
  }
  if (!loopbackServerOk) {
    blockers.push("No se pudo iniciar el servidor local 127.0.0.1:0 para Remotion");
  }
  warnings.push("Confirmar saldos vivos en paneles/sondas (ElevenLabs, fal.ai, Runway, Google AI Studio) y cuota total libre de Supabase antes de gastar.");
  if (!anthropicRequired) {
    warnings.push("Gemini-first activo: ANTHROPIC_API_KEY NO se requiere y nunca recibirá fallback automático.");
  }

  return {
    verdict: blockers.length === 0 ? "GO_READY" : "NO_GO",
    mode: "dry-run-usd-0",
    scriptProvider,
    anthropicRequired,
    secretsPresent,
    missingRequiredSecrets,
    budget,
    storage: {
      durationSeconds,
      supabaseWorkingCeilingMiB: Math.round(ceilingBytes / (1024 * 1024)),
      autoVideoMaxKbps,
      estimatedFinalMp4MiB,
      fitsWithoutReencode,
      freeDiskGiB,
      diskOk,
    },
    loopbackServerOk,
    blockers,
    warnings,
  };
}

function parseFlag(name: string, fallback: string): string {
  const hit = process.argv.find((a) => a.startsWith(`--${name}=`));
  return hit ? hit.slice(name.length + 3) : fallback;
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(new URL(import.meta.url).pathname);
if (isMain) {
  const report = await runV630MinPreflight({
    durationMinutes: Number(parseFlag("minutes", "30")),
    capUsd: Number(parseFlag("cap-usd", "15")),
    geminiModel: parseFlag("model", "gemini-3.5-flash-lite") === "gemini-3.8-flash" ? "gemini-3.8-flash" : "gemini-3.5-flash-lite",
    elevenLabsUsdPer1kChars: Number(parseFlag("elevenlabs-rate", "0.2")),
    recraftHeroImages: Number(parseFlag("recraft", "20")),
    runwayClips5s: Number(parseFlag("runway", "12")),
    contingencyPct: Number(parseFlag("contingency", "20")),
  });
  console.log(JSON.stringify(report, null, 2));
  process.exit(report.verdict === "GO_READY" ? 0 : 1);
}
