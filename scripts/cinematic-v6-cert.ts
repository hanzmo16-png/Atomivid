/**
 * Cinematic V6 Real 30-Minute Certification Runner (owner-authorized, max USD 26).
 *
 * Modes (CERT_MODE):
 * - preflight          : 100% read-only (USD 0). Probes live Vercel /api/internal/provider-config,
 *                        Supabase pi_provider_supply / pi_budget_policies, ElevenLabs voices (El Duro Hans),
 *                        and owner V6 / curator eligibility.
 * - start-script       : Enqueues the real 30-min science_universe script job via enqueueScriptJob().
 * - inspect-and-confirm: Inspects generated script, V6 sequences, visual curation gates, Recraft+Veo plan,
 *                        and live supply; when CERT_EXECUTE=true, confirms plan, reserves supply, and marks
 *                        processing so render.yml executes the real worker.
 * - audit-output       : Downloads finished MP4, SRT, visual-report.json, and pi_paid_operations ledger rows;
 *                        runs real ffprobe, loudnorm/ebur128, blackdetect, SRT validation, and frame extraction.
 */
import { createHash, randomUUID } from "node:crypto";
import { spawnSync } from "node:child_process";
import fs from "node:fs/promises";
import path from "node:path";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { providerConfigSignature, PROVIDER_CONFIG_PATH } from "../src/lib/ops/provider-config";
import { cinematicV6Enabled } from "../src/lib/video/long-form/cinematic-v6-access";
import { canCurateAssets, CURATION_FILE_PATH, decideLink, nextReview, parseCurationFile, proposeAsset, requestedContracts, activeApprovals } from "../src/lib/video/long-form/asset-curation";
import { assetFingerprint, assetFromProposal, contractKey } from "../src/lib/video/long-form/verified-assets";
import { imageDimensions, isValidStyleId, recraftImageProvider } from "../src/lib/providers/image/recraft";
import { persistReelStyleId } from "../src/lib/video/recraft-reel-server";
import { curationPlanShots } from "../src/lib/video/long-form/curation-plan";
import { searchCommonsProposals } from "../src/lib/providers/footage/commons";
import { enqueueScriptJob, retryScriptJob, documentaryLedgerScopeFor } from "../src/lib/video/long-form/script-jobs";
import { confirmLongFormProduction } from "../src/lib/video/long-form/confirm-production";
import { getLongFormBudget } from "../src/lib/video/long-form/cost";
import { productPlan } from "../src/lib/video/long-form/product-plan";
import { getRealLongFormProviderNames, resolveExecutablePlan, type ProductionPlan, type ProductionPlanBeatInput } from "../src/lib/video/long-form/production-plan";
import { sequencesFromScript, SHOT_DENSITY_MAX_SEC } from "../src/lib/video/long-form/script-sequences";
import { validateSequenceIntents } from "../src/lib/video/long-form/sequence-intent";
import { visualCheck } from "../src/lib/video/long-form/production-preflight";
import { loadScriptSpentUsd, workerBudgetForPlan } from "../src/lib/video/long-form/worker-budget-preview";
import { jobSupplyDemands, reserveJobSupply } from "../src/lib/supply/job";
import { ensureJobSupplyReady } from "../src/lib/supply/readiness";
import { evaluateRenderStart } from "../src/lib/video/render-guard";
import { assertCanGenerate } from "../src/lib/billing/quota";
import { askAppIsInternalOwner } from "../src/lib/podcast/v3/owner-check";
import { editorialApprovalError } from "../src/lib/video/long-form/editorial";
import { isLongFormScriptJson } from "../src/lib/video/long-form/script-json";
import { requestSpend } from "../src/lib/video/long-form/request-budget";
import { supabaseLedgerStore } from "../src/lib/paid-calls/supabase-ledger-store";
import { parseVisualPlan } from "../src/lib/video/long-form/documentary-script";
import { readDocumentaryJson } from "../src/lib/video/long-form/json-response";
import { duplicateJsonKey, repairJsonSyntax } from "../src/lib/video/long-form/response-normalizer";
import { canonicalSubtitlePath } from "../src/lib/video/long-form/packaging";

const EL_DURO_VOICE_ID = "CeFSZuaHs4SxcBxb9nCr";
const DEFAULT_TOPIC = "Los grandes misterios del universo que la ciencia todavía no puede explicar";
const DEFAULT_CHANNEL_CONTEXT =
  "Canal: Crónicas y Misterios del Universo. Enfoque documental riguroso de astrofísica y cosmología observacional: " +
  "materia oscura, energía oscura y tensión de Hubble, interior de los agujeros negros y paradoja de la información, " +
  "origen del tiempo e inflación cósmica, y frontera actual del telescopio espacial James Webb (JWST). " +
  "Priorizar fenómenos cósmicos, observatorios, física y evidencia astronómica verificada.";
const DEFAULT_OPEN_QUESTIONS =
  "¿Por qué el 95% del cosmos sigue siendo invisible? ¿Qué sucede con la información dentro de un agujero negro? " +
  "¿Por qué las mediciones del universo temprano y local discrepan sobre la velocidad de expansión?";

function reqEnv(name: string): string {
  const v = process.env[name]?.trim();
  if (!v) throw new Error(`Missing required env var: ${name}`);
  return v;
}

function makeSupabase(): SupabaseClient {
  return createClient(reqEnv("NEXT_PUBLIC_SUPABASE_URL"), reqEnv("SUPABASE_SERVICE_ROLE_KEY"), {
    auth: { persistSession: false, autoRefreshToken: false },
  });
}

async function resolveOwnerUser(supabase: SupabaseClient) {
  const explicitId = process.env.INTERNAL_PRODUCTION_OWNER_USER_ID?.trim().toLowerCase();
  const allowedEmails = (process.env.CINEMATIC_V6_ENABLED_EMAILS ?? "")
    .split(",")
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);

  if (explicitId) {
    const { data, error } = await supabase.auth.admin.getUserById(explicitId);
    if (!error && data?.user) return data.user;
  }

  let page = 1;
  while (page <= 10) {
    const { data, error } = await supabase.auth.admin.listUsers({ page, perPage: 100 });
    if (error || !data?.users?.length) break;
    const match = data.users.find(
      (u) => u.email && u.email_confirmed_at && allowedEmails.includes(u.email.trim().toLowerCase()),
    );
    if (match) return match;
    if (data.users.length < 100) break;
    page++;
  }
  throw new Error("Could not resolve confirmed owner user from INTERNAL_PRODUCTION_OWNER_USER_ID or CINEMATIC_V6_ENABLED_EMAILS.");
}

async function probeVercelProviderConfig() {
  const origin = (process.env.ATOMIVID_ORIGIN || "https://atomivid.vercel.app").replace(/\/$/, "");
  const secret = reqEnv("SUPABASE_SERVICE_ROLE_KEY");
  const nonce = randomUUID();
  const timestamp = String(Date.now());
  const sig = providerConfigSignature(secret, nonce, timestamp);
  const res = await fetch(`${origin}${PROVIDER_CONFIG_PATH}`, {
    method: "POST",
    headers: {
      "x-probe-nonce": nonce,
      "x-probe-time": timestamp,
      "x-probe-signature": sig,
    },
    signal: AbortSignal.timeout(20_000),
  });
  const body = await res.json().catch(() => null);
  return { httpStatus: res.status, ok: res.ok, body };
}

async function checkElevenLabsElDuro() {
  const key = process.env.ELEVENLABS_API_KEY?.trim();
  if (!key) return { checked: false, reason: "ELEVENLABS_API_KEY missing" };
  const [voicesRes, userRes] = await Promise.all([
    fetch("https://api.elevenlabs.io/v1/voices", {
      headers: { "xi-api-key": key },
      signal: AbortSignal.timeout(15_000),
    }),
    fetch("https://api.elevenlabs.io/v1/user/subscription", {
      headers: { "xi-api-key": key },
      signal: AbortSignal.timeout(15_000),
    }),
  ]);
  const voicesJson = voicesRes.ok ? ((await voicesRes.json().catch(() => null)) as { voices?: Array<{ voice_id: string; name: string; category?: string; high_quality_base_model_ids?: string[] }> } | null) : null;
  const subJson = userRes.ok ? ((await userRes.json().catch(() => null)) as { tier?: string; character_count?: number; character_limit?: number; status?: string } | null) : null;
  const duro = voicesJson?.voices?.find((v) => v.voice_id === EL_DURO_VOICE_ID);
  return {
    checked: true,
    voicesHttp: voicesRes.status,
    totalVoices: voicesJson?.voices?.length ?? 0,
    elDuroFound: Boolean(duro),
    elDuro: duro
      ? {
          voiceId: duro.voice_id,
          name: duro.name,
          category: duro.category ?? null,
          models: duro.high_quality_base_model_ids ?? [],
        }
      : null,
    subscription: subJson
      ? {
          tier: subJson.tier ?? null,
          status: subJson.status ?? null,
          characterCount: subJson.character_count ?? null,
          characterLimit: subJson.character_limit ?? null,
          charactersRemaining:
            typeof subJson.character_limit === "number" && typeof subJson.character_count === "number"
              ? Math.max(0, subJson.character_limit - subJson.character_count)
              : null,
        }
      : { http: userRes.status },
  };
}

async function modePreflight(supabase: SupabaseClient) {
  const [vercelProbe, elevenProbe, owner] = await Promise.all([
    probeVercelProviderConfig().catch((e) => ({ ok: false, error: e instanceof Error ? e.message : String(e) })),
    checkElevenLabsElDuro().catch((e) => ({ checked: false, error: e instanceof Error ? e.message : String(e) })),
    resolveOwnerUser(supabase).catch((e) => ({ error: e instanceof Error ? e.message : String(e) })),
  ]);

  const targetProviders = ["__global__", "anthropic", "elevenlabs", "recraft", "veo", "openai", "runway"];
  const { data: policies } = await supabase
    .from("pi_supply_policies")
    .select("provider,enabled,unit,unit_cost_usd,daily_cap_usd,monthly_cap_usd,max_daily_calls,timezone,evidence")
    .in("provider", targetProviders);

  const states: Record<string, unknown> = {};
  const now = new Date();
  for (const p of policies ?? []) {
    if (p.provider !== "__global__") {
      const { data: st } = await supabase.rpc("pi_supply_state", { p_provider: p.provider });
      states[p.provider] = st ?? null;
    }
    const tz = p.timezone || "America/Cancun";
    const { periodStart } = await import("../src/lib/supply/readiness");
    const { data: daySpend } = await supabase.rpc("pi_supply_spend", {
      p_provider: p.provider === "__global__" ? null : p.provider,
      p_start: periodStart(tz, "day", now).toISOString(),
    });
    const { data: monthSpend } = await supabase.rpc("pi_supply_spend", {
      p_provider: p.provider === "__global__" ? null : p.provider,
      p_start: periodStart(tz, "month", now).toISOString(),
    });
    states[`${p.provider}:spend`] = { dayUsd: daySpend ?? null, monthUsd: monthSpend ?? null };
  }

  let jobState: unknown = null;
  if (process.env.CERT_JOB_ID?.trim()) {
    const { data: j } = await supabase
      .from("documentary_script_jobs")
      .select("id,status,stage,request_id,error_message,retry_count,updated_at")
      .eq("id", process.env.CERT_JOB_ID.trim())
      .maybeSingle();
    jobState = j ?? null;
  }

  const ownerSummary =
    "id" in owner
      ? {
          userIdPrefix: owner.id.slice(0, 8),
          emailConfirmed: Boolean(owner.email_confirmed_at),
          cinematicV6Enabled: cinematicV6Enabled(owner),
          canCurateAssets: canCurateAssets(owner),
        }
      : owner;

  console.log(
    "CERT_PREFLIGHT",
    JSON.stringify(
      {
        checkedAt: new Date().toISOString(),
        vercelCommit: (vercelProbe as { body?: { commit?: string } }).body?.commit ?? null,
        elevenProbe,
        owner: ownerSummary,
        supplyPolicies: policies ?? [],
        supplyStates: states,
        jobState,
      },
      null,
      2,
    ),
  );
}

async function modeStartScript(supabase: SupabaseClient) {
  const owner = await resolveOwnerUser(supabase);
  const topic = process.env.CERT_TOPIC?.trim() || DEFAULT_TOPIC;
  const sources = process.env.CERT_SOURCES?.trim() || DEFAULT_CHANNEL_CONTEXT;
  const openQuestions = process.env.CERT_OPEN_QUESTIONS?.trim() || DEFAULT_OPEN_QUESTIONS;
  const job = await enqueueScriptJob(
    supabase,
    { id: owner.id, email_confirmed_at: owner.email_confirmed_at ?? undefined },
    {
      topic,
      durationMinutes: "30",
      sources,
      openQuestions,
      language: "es",
      niche: "science_universe",
    },
    supabase,
  );
  if (job.status === "failed") {
    const retried = await retryScriptJob(owner.id, job.id, supabase);
    console.log("CERT_SCRIPT_RETRY", JSON.stringify({ jobId: job.id, outcome: retried }));
  }
  const { data: fullJob } = await supabase
    .from("documentary_script_jobs")
    .select("id,status,stage,request_id,error_message,updated_at")
    .eq("id", job.id)
    .single();
  console.log("CERT_SCRIPT_JOB", JSON.stringify(fullJob, null, 2));
}

async function modeInspectAndConfirm(supabase: SupabaseClient) {
  const jobId = process.env.CERT_JOB_ID?.trim();
  const explicitRequestId = process.env.CERT_REQUEST_ID?.trim();
  let requestId = explicitRequestId || "";
  if (jobId) {
    const { data: job } = await supabase
      .from("documentary_script_jobs")
      .select("id,user_id,input,status,stage,request_id,error_code,failure_kind,retry_count,error_message,updated_at")
      .eq("id", jobId)
      .single();
    console.log("CERT_JOB_STATE", JSON.stringify({
      id: job?.id,
      status: job?.status,
      stage: job?.stage,
      request_id: job?.request_id,
      error_code: job?.error_code,
      failure_kind: job?.failure_kind,
      retry_count: job?.retry_count,
      error_message: job?.error_message,
      updated_at: job?.updated_at,
    }, null, 2));
    if (job && job.status === "failed") {
      const scope = documentaryLedgerScopeFor(job);
      if (scope) {
        const { data: ops } = await supabase
          .from("pi_paid_operations")
          .select("status,provider,method,committed_usd,reserved_usd,result_ref,created_at")
          .eq("project_id", scope)
          .order("created_at", { ascending: true });
        const totalCommitted = +(ops ?? []).reduce((s, o) => s + (o.status === "COMMITTED" ? Number(o.committed_usd ?? 0) : 0), 0).toFixed(4);
        const lastCommitted = [...(ops ?? [])].reverse().find((o) => o.status === "COMMITTED" && o.result_ref && !o.result_ref.startsWith("rejected:"));
        let lastDiag: Record<string, unknown> | null = null;
        if (lastCommitted?.result_ref) {
          const { data: blob } = await supabase.storage.from("videos").download(lastCommitted.result_ref);
          if (blob) {
            const rawResp = JSON.parse(await blob.text());
            const textLen = (rawResp.content ?? []).map((b: { text?: string }) => b.text?.length ?? 0).reduce((a: number, b: number) => a + b, 0);
            let jsonOk = false;
            let jsonErr: string | null = null;
            let visualErr: Record<string, unknown> | null = null;
            let parsedShape: unknown = null;
            try {
              const j = readDocumentaryJson(rawResp);
              jsonOk = true;
              const arr = (j as { visuals?: unknown[] })?.visuals;
              parsedShape = Array.isArray(arr)
                ? arr.map((s, idx) => ({
                    idx,
                    keys: s && typeof s === "object" ? Object.keys(s as object) : typeof s,
                    beatClass: (s as { beatClass?: unknown })?.beatClass,
                    impact: (s as { impact?: unknown })?.impact,
                    excerptId: (s as { excerptId?: unknown })?.excerptId,
                    descWords: typeof (s as { description?: unknown })?.description === "string"
                      ? (s as { description: string }).description.trim().split(/\s+/).length
                      : null,
                  }))
                : { topKeys: j && typeof j === "object" ? Object.keys(j as object) : typeof j };
              try {
                parseVisualPlan(rawResp, { cinematic: true, referenceContract: true });
              } catch (ve) {
                const e = ve as Error & { issues?: unknown; shapes?: unknown };
                visualErr = { name: e.name, message: e.message, issues: e.issues ?? null, shapes: e.shapes ?? null };
              }
            } catch (je) {
              jsonErr = je instanceof Error ? `${je.name}: ${je.message}` : String(je);
              const rawText = (rawResp.content ?? []).filter((b: { type?: string }) => b.type === "text").map((b: { text?: string }) => b.text ?? "").join("").trim();
              let rawParseErr = "";
              let errContext = "";
              try {
                JSON.parse(rawText);
              } catch (pe) {
                rawParseErr = pe instanceof Error ? pe.message : String(pe);
                const posMatch = rawParseErr.match(/position (\d+)/);
                if (posMatch) {
                  const pos = Number(posMatch[1]);
                  errContext = rawText.slice(Math.max(0, pos - 40), Math.min(rawText.length, pos + 40));
                }
              }
              const syntax = repairJsonSyntax(rawText);
              let repairedParseErr = "";
              let repairedContext = "";
              let dupKey: string | null = null;
              try {
                JSON.parse(syntax.text);
                dupKey = duplicateJsonKey(syntax.text);
              } catch (pe) {
                repairedParseErr = pe instanceof Error ? pe.message : String(pe);
                const posMatch = repairedParseErr.match(/position (\d+)/);
                if (posMatch) {
                  const pos = Number(posMatch[1]);
                  repairedContext = syntax.text.slice(Math.max(0, pos - 60), Math.min(syntax.text.length, pos + 60));
                }
              }
              parsedShape = {
                first40: rawText.slice(0, 40),
                last40: rawText.slice(-40),
                rawParseErr,
                errContext,
                repairedRules: syntax.rules,
                repairedParseErr,
                repairedContext,
                dupKey,
              };
            }
            lastDiag = {
              resultRef: lastCommitted.result_ref,
              stopReason: rawResp.stop_reason ?? null,
              outputTokens: rawResp.usage?.output_tokens ?? null,
              textLen,
              jsonOk,
              jsonErr,
              visualErr,
              parsedShape,
            };
          }
        }
        console.log("CERT_SCRIPT_FAILURE_DIAG", JSON.stringify({
          scope,
          opsCount: ops?.length ?? 0,
          totalCommittedUsd: totalCommitted,
          lastOps: (ops ?? []).slice(-6).map((o) => ({ status: o.status, committedUsd: o.committed_usd, createdAt: o.created_at })),
          lastDiag,
        }, null, 2));
      }
      return;
    }
    if (!requestId && job?.request_id) requestId = job.request_id;
  }
  if (!requestId) throw new Error("Provide CERT_REQUEST_ID or CERT_JOB_ID.");

  const { data: row, error } = await supabase
    .from("video_requests")
    .select(
      "id,mode,duration_seconds,user_id,status,topic,language,script_json,render_attempts,render_started_at,created_at,error_message,long_form_confirmed_at,long_form_progress,long_form_production_plan,recorded_audio_path,supply_wait_started_at,reel_voice_id,reel_image_source",
    )
    .eq("id", requestId)
    .single();
  if (error || !row) throw new Error(`Could not read video_requests ${requestId}: ${error?.message}`);
  if (!isLongFormScriptJson(row.script_json)) throw new Error("Row script_json is not valid long_form script JSON.");

  const { data: ownerData } = await supabase.auth.admin.getUserById(row.user_id);
  const owner = ownerData?.user;
  if (!owner) throw new Error("Owner user not found.");

  const beats = row.script_json.beats as (ProductionPlanBeatInput & { purpose?: string })[];
  const totalWords = beats.reduce((sum, b) => sum + b.narration.trim().split(/\s+/).filter(Boolean).length, 0);
  const editorialErr = editorialApprovalError(row.script_json);
  const v6Active = cinematicV6Enabled(owner);

  const providers = { ...getRealLongFormProviderNames(), image: "recraft" as const };
  const computed = productPlan({
    beats,
    topic: row.script_json.topic || row.topic || DEFAULT_TOPIC,
    strategy: "cinematic",
    providers,
    requestedDurationSeconds: row.duration_seconds ?? 1800,
    cinematicV6: v6Active,
  });

  const budget = getLongFormBudget(process.env, requestId);
  const scriptSpentUsd = await loadScriptSpentUsd(supabase, requestId);
  const authPreview = await workerBudgetForPlan(supabase, computed.plan, {
    scriptSpentUsd,
    hardMaxUsd: budget.maxTotalUsd,
  });
  const visual = await visualCheck(supabase, {
    requestId,
    plan: computed.plan,
    beats,
    topic: row.script_json.topic || row.topic || DEFAULT_TOPIC,
  });
  const demands = jobSupplyDemands(
    { mode: "long_form", script_json: row.script_json, recorded_audio_path: null, long_form_production_plan: computed.plan },
    computed.plan.providers.voice,
  );
  const readiness = await ensureJobSupplyReady(supabase, demands, { refresh: true });
  const elevenProbe = await checkElevenLabsElDuro().catch(() => ({ elDuroFound: false }));
  const chosenVoiceId = process.env.CERT_USE_EL_DURO !== "false" && elevenProbe.elDuroFound ? EL_DURO_VOICE_ID : undefined;

  console.log(
    "CERT_INSPECTION",
    JSON.stringify(
      {
        requestId,
        status: row.status,
        durationSecondsRequested: row.duration_seconds,
        beatCount: beats.length,
        totalWords,
        editorialError: editorialErr,
        cinematicV6Enabled: v6Active,
        planEngine: computed.engine,
        planReason: computed.reason,
        planVersion: computed.plan.version,
        providers: computed.plan.providers,
        shotCount: computed.plan.shotCount,
        aiImageCount: computed.plan.aiImageCount,
        aiVideoClipCount: computed.plan.aiVideoClipCount,
        voiceCharacters: computed.plan.voiceCharacters,
        budgetMaxTotalUsd: budget.maxTotalUsd,
        scriptSpentUsd,
        workerAuthorization: authPreview,
        visualCheck: visual,
        supplyReadiness: readiness,
        chosenVoiceId: chosenVoiceId ?? "(default)",
      },
      null,
      2,
    ),
  );

  const annot = (kind: "notice" | "error", title: string, data: unknown) => {
    const clean = (typeof data === "string" ? data : JSON.stringify(data))
      .replace(/[\r\n]+/g, " ")
      .replace(/https?:\/\/\S+/g, "[url-redacted]")
      .slice(0, 900);
    console.log(`::${kind} title=${title}::${clean}`);
  };
  annot("notice", "v6-cert-inspection", {
    status: row.status,
    engine: computed.engine,
    reason: computed.reason.slice(0, 260),
    version: computed.plan.version,
    aiVideo: computed.plan.providers.aiVideo,
    image: computed.plan.providers.image,
    shots: computed.plan.shotCount,
    aiImg: computed.plan.aiImageCount,
    aiVid: computed.plan.aiVideoClipCount,
    spent: scriptSpentUsd,
    max: budget.maxTotalUsd,
    admits: authPreview.admits,
    authUsd: authPreview.authorizedCeilingUsd,
    propUsd: authPreview.proposedCeilingUsd,
    subUsd: authPreview.subtotalUsd,
    vUsd: authPreview.voiceUsd,
    iUsd: authPreview.imageUsd,
    vidUsd: authPreview.videoUsd,
    rUsd: authPreview.renderUsd,
    supplyOk: readiness.ready,
    supplyFailure: readiness.failure ?? null,
    providersReadiness: readiness.providers.map((p) => ({ p: p.provider, ok: p.ok, lvl: p.level, f: p.failure ?? null, free: p.free, usd: p.usd })),
    voice: chosenVoiceId ?? "(default)",
    visualOk: visual.ready,
    visualCodes: (visual as { codes?: unknown }).codes ?? null,
  });
  if (!visual.ready) {
    annot("notice", "v6-visual-blockers", {
      codes: (visual as { codes?: unknown }).codes ?? [],
      blockers: (visual as { blockers?: unknown }).blockers ?? [],
      coverage: (visual as { coverage?: unknown }).coverage ?? null,
    });
  }

  if (v6Active && computed.engine !== "cinematic-v6") {
    const seqs = sequencesFromScript(beats, { maxShotSec: SHOT_DENSITY_MAX_SEC.cinematic, aiVideoCandidates: true });
    const seqErrs = seqs ? validateSequenceIntents(seqs, beats).errors : ["sequencesFromScript returned null"];
    const badTransitions = (seqs ?? []).flatMap((seq) =>
      seq.slots.flatMap((slot, idx) => {
        const v = slot.visual as Record<string, unknown>;
        const act = typeof v.action === "string" ? v.action.trim() : "";
        if (slot.role === "TRANSITION" && (v.identity || v.beatClass === "IDENTITY" || act.length > 0)) {
          return [{
            at: `${seq.id}#${idx}`,
            motion: v.motion === true,
            action: act.slice(0, 40),
            subject: typeof v.subject === "string" ? v.subject.slice(0, 40) : "",
            hasId: Boolean(v.identity),
            hasEv: Boolean(v.evidence),
            subShot: v.subShot ?? null,
            desc: typeof v.description === "string" ? v.description.slice(0, 90) : "",
          }];
        }
        return [];
      }),
    );
    const classCounts: Record<string, number> = {};
    let hasIdCount = 0;
    let hasEvCount = 0;
    for (const b of beats) {
      for (const vis of Array.isArray((b as { visuals?: unknown }).visuals) ? ((b as { visuals: Record<string, unknown>[] }).visuals) : []) {
        const c = String(vis.beatClass ?? "none");
        classCounts[c] = (classCounts[c] ?? 0) + 1;
        if (vis.identity) hasIdCount++;
        if (vis.evidence) hasEvCount++;
      }
    }
    console.log("CERT_TRANSITION_DIAG", JSON.stringify({ seqErrs, badTransitions, classCounts, hasIdCount, hasEvCount }, null, 2));
    annot("notice", "v6-transition-diag", { errCount: seqErrs.length, badTransitions, classCounts, hasIdCount, hasEvCount });
  }

  if (process.env.CERT_EXECUTE !== "true") return;

  if (v6Active && computed.engine !== "cinematic-v6") {
    throw new Error(`CINEMATIC_V6_REQUIRED: planEngine=${computed.engine} (${computed.reason})`);
  }

  if (!row.long_form_confirmed_at) {
    const confirmResult = await confirmLongFormProduction(supabase, {
      requestId,
      userId: row.user_id,
      strategy: "cinematic",
      cinematicV6: v6Active,
      recraft: {
        styleId: null,
        referencePaths: [],
        match: null,
        styleNote:
          "Photorealistic dark-space astronomical documentary cinematography, authentic deep-cosmos lighting, crisp telescope realism, rich depth, strictly zero text or labels",
        onMissingStyleId: "same_references",
      },
      ...(chosenVoiceId ? { voiceId: chosenVoiceId } : {}),
    });
    console.log("CERT_CONFIRM_RESULT", JSON.stringify(confirmResult, null, 2));
    if (!confirmResult.ok) throw new Error(`Confirmation refused (${confirmResult.status}): ${confirmResult.error}`);
  }

  const { data: confirmedRow } = await supabase
    .from("video_requests")
    .select("id,mode,duration_seconds,user_id,status,script_json,render_attempts,render_started_at,created_at,error_message,long_form_confirmed_at,long_form_progress,long_form_production_plan,recorded_audio_path,supply_wait_started_at")
    .eq("id", requestId)
    .single();
  if (!confirmedRow) throw new Error("Could not re-read confirmed row.");

  const confirmedPlan = confirmedRow.long_form_production_plan as ProductionPlan;
  resolveExecutablePlan({ confirmedAt: confirmedRow.long_form_confirmed_at, plan: confirmedPlan, beats });
  const renderDecision = evaluateRenderStart(confirmedRow as never);
  if (!renderDecision.allowed) throw new Error(`Render guard refused start: ${renderDecision.error}`);

  const quota = await assertCanGenerate(supabase as never, confirmedRow.user_id, confirmedRow.mode, owner as never);
  if (!quota.allowed) {
    const appConfirmsOwner =
      !process.env.INTERNAL_PRODUCTION_OWNER_USER_ID?.trim() &&
      confirmedRow.mode === "long_form" &&
      owner.id === confirmedRow.user_id &&
      Boolean(owner.email_confirmed_at) &&
      (await askAppIsInternalOwner(confirmedRow.user_id));
    if (!appConfirmsOwner) throw new Error(`Quota refused: ${quota.reason}`);
    console.log("::notice title=v6-owner-verified::app HMAC confirmed internal production owner");
  }

  const nextAttempt = (confirmedRow.render_attempts ?? 0) + 1;
  const confirmedDemands = jobSupplyDemands(confirmedRow as never, confirmedPlan.providers.voice);
  const readyNow = await ensureJobSupplyReady(supabase, confirmedDemands, { refresh: true });
  if (!readyNow.ready) {
    throw new Error(`Supply not ready for confirmed plan: ${JSON.stringify(readyNow.providers.filter((p) => !p.ok))}`);
  }
  await reserveJobSupply(supabase, requestId, nextAttempt, confirmedDemands);

  const { data: started, error: startErr } = await supabase
    .from("video_requests")
    .update({
      supply_wait_started_at: null,
      supply_not_before: null,
      status: "processing",
      error_message: null,
      progress_stage: "queued",
      render_started_at: new Date().toISOString(),
      render_attempts: nextAttempt,
      render_worker: "github-actions",
    })
    .eq("id", requestId)
    .eq("status", confirmedRow.status)
    .eq("render_attempts", confirmedRow.render_attempts)
    .select("id");
  if (startErr || started?.length !== 1) throw new Error(`Failed CAS transition to processing: ${startErr?.message ?? "state changed"}`);

  console.log("CERT_RENDER_READY", JSON.stringify({ requestId, renderAttempt: nextAttempt, status: "processing" }));
  console.log(`::notice title=v6-render-ready::${JSON.stringify({ requestId, renderAttempt: nextAttempt, status: "processing" })}`);
}

function runBin(bin: string, args: string[]) {
  const res = spawnSync(bin, args, { encoding: "utf8", maxBuffer: 25 * 1024 * 1024 });
  return { status: res.status, stdout: res.stdout ?? "", stderr: res.stderr ?? "" };
}

async function modeAuditOutput(supabase: SupabaseClient) {
  const requestId = reqEnv("CERT_REQUEST_ID");
  const outDir = path.resolve(process.env.CERT_OUT_DIR || "cert-audit-artifacts");
  await fs.mkdir(outDir, { recursive: true });

  const { data: row, error } = await supabase
    .from("video_requests")
    .select("id,status,mode,topic,language,duration_seconds,video_path,error_message,render_attempts,long_form_stage,long_form_progress,long_form_production_plan,reel_voice_id,reel_image_source,script_json")
    .eq("id", requestId)
    .single();
  if (error || !row) throw new Error(`Could not read video_requests ${requestId}: ${error?.message}`);

  const { data: scriptJob } = await supabase
    .from("documentary_script_jobs")
    .select("id,user_id,input,status")
    .eq("request_id", requestId)
    .maybeSingle();
  const scriptScope = scriptJob ? documentaryLedgerScopeFor(scriptJob) : null;
  const ledger = supabaseLedgerStore(supabase);
  const scopes = [requestId, ...(scriptScope ? [scriptScope] : [])];
  const ops = ledger.listByProjects ? await ledger.listByProjects(scopes) : [];
  const spendSummary = requestSpend(ops);

  const byProvider: Record<string, { calls: number; committedUsd: number; pendingUsd: number; refunded: number }> = {};
  for (const op of ops) {
    const key = `${op.provider}:${op.method}`;
    byProvider[key] ??= { calls: 0, committedUsd: 0, pendingUsd: 0, refunded: 0 };
    byProvider[key].calls++;
    if (op.status === "COMMITTED") byProvider[key].committedUsd = +(byProvider[key].committedUsd + (op.committedUsd ?? 0)).toFixed(4);
    else if (op.status === "REFUNDED") byProvider[key].refunded++;
    else byProvider[key].pendingUsd = +(byProvider[key].pendingUsd + (op.reservedUsd ?? 0)).toFixed(4);
  }

  let visualReport: unknown = null;
  const vrDownload = await supabase.storage.from("videos").download(`${requestId}/state/visual-report.json`);
  if (!vrDownload.error && vrDownload.data) {
    const txt = await vrDownload.data.text();
    await fs.writeFile(path.join(outDir, "visual-report.json"), txt);
    visualReport = JSON.parse(txt);
  }

  let requestBudgetAuth: unknown = null;
  const rbDownload = await supabase.storage.from("videos").download(`${requestId}/state/request-budget.json`);
  if (!rbDownload.error && rbDownload.data) {
    requestBudgetAuth = JSON.parse(await rbDownload.data.text());
  }

  let srtInfo: Record<string, unknown> | null = null;
  const srtPathStorage = canonicalSubtitlePath(requestId, row.language === "en" ? "en" : "es");
  const srtDownload = await supabase.storage.from("videos").download(srtPathStorage);
  if (!srtDownload.error && srtDownload.data) {
    const srtText = await srtDownload.data.text();
    await fs.writeFile(path.join(outDir, `subtitles-${requestId}.srt`), srtText);
    const cueTimestamps = [...srtText.matchAll(/(\d{2}:\d{2}:\d{2},\d{3})\s*-->\s*(\d{2}:\d{2}:\d{2},\d{3})/g)];
    srtInfo = {
      storagePath: srtPathStorage,
      bytes: Buffer.byteLength(srtText),
      cueCount: cueTimestamps.length,
      firstCue: cueTimestamps[0]?.[0] ?? null,
      lastCue: cueTimestamps[cueTimestamps.length - 1]?.[0] ?? null,
    };
  }

  let mediaProbe: unknown = null;
  let mediaSummary: Record<string, unknown> | null = null;
  let loudnessSummary: unknown = null;
  let blackSegments: string[] = [];
  const extractedFrames: string[] = [];
  let mp4Sha256: string | null = null;
  let mp4Bytes: number | null = null;

  if (row.video_path) {
    const mp4Download = await supabase.storage.from("videos").download(row.video_path);
    if (!mp4Download.error && mp4Download.data) {
      const mp4File = path.join(outDir, `final-${requestId}.mp4`);
      const buf = Buffer.from(await mp4Download.data.arrayBuffer());
      mp4Bytes = buf.byteLength;
      mp4Sha256 = createHash("sha256").update(buf).digest("hex");
      await fs.writeFile(mp4File, buf);

      const probe = runBin(process.env.FFPROBE_BIN || "ffprobe", [
        "-v",
        "quiet",
        "-print_format",
        "json",
        "-show_format",
        "-show_streams",
        mp4File,
      ]);
      if (probe.status === 0) {
        mediaProbe = JSON.parse(probe.stdout);
        const mp = mediaProbe as { format?: { duration?: string; bit_rate?: string; format_name?: string }; streams?: Array<Record<string, unknown>> };
        const vs = mp.streams?.find((s) => s.codec_type === "video");
        const as = mp.streams?.find((s) => s.codec_type === "audio");
        mediaSummary = {
          bytes: mp4Bytes,
          sha256: mp4Sha256,
          durationSec: mp.format?.duration ? Number(Number(mp.format.duration).toFixed(2)) : null,
          bitRate: mp.format?.bit_rate ? Number(mp.format.bit_rate) : null,
          width: vs?.width ?? null,
          height: vs?.height ?? null,
          fps: vs?.r_frame_rate ?? null,
          vCodec: vs?.codec_name ?? null,
          pixFmt: vs?.pix_fmt ?? null,
          aCodec: as?.codec_name ?? null,
          sampleRate: as?.sample_rate ?? null,
          channels: as?.channels ?? null,
        };
      }

      const loud = runBin(process.env.FFMPEG_BIN || "ffmpeg", [
        "-i",
        mp4File,
        "-af",
        "loudnorm=I=-16:TP=-1.5:LRA=11:print_format=json",
        "-f",
        "null",
        "-",
      ]);
      const jsonMatch = loud.stderr.match(/\{[\s\S]*?"input_i"[\s\S]*?\}/);
      if (jsonMatch) loudnessSummary = JSON.parse(jsonMatch[0]);

      const black = runBin(process.env.FFMPEG_BIN || "ffmpeg", [
        "-i",
        mp4File,
        "-vf",
        "blackdetect=d=0.5:pix_th=0.10",
        "-an",
        "-f",
        "null",
        "-",
      ]);
      blackSegments = black.stderr
        .split("\n")
        .filter((l) => l.includes("black_start:"))
        .map((l) => l.trim());

      const durationSec = Number((mediaProbe as { format?: { duration?: string } } | null)?.format?.duration ?? 0);
      if (durationSec > 10) {
        const marks = [5, 300, 600, 900, 1320, Math.max(10, Math.floor(durationSec - 20))].filter(
          (t, idx, arr) => t < durationSec && arr.indexOf(t) === idx,
        );
        for (const t of marks) {
          const frameName = `frame-${String(t).padStart(4, "0")}s.png`;
          const framePath = path.join(outDir, frameName);
          const ex = runBin(process.env.FFMPEG_BIN || "ffmpeg", [
            "-y",
            "-ss",
            String(t),
            "-i",
            mp4File,
            "-frames:v",
            "1",
            framePath,
          ]);
          if (ex.status === 0) extractedFrames.push(frameName);
        }
      }
    }
  }

  let curationCredits: Array<{ key: string; license: string; credit: string }> = [];
  const curDownload = await supabase.storage.from("videos").download(CURATION_FILE_PATH(requestId));
  if (!curDownload.error && curDownload.data) {
    try {
      const cFile = parseCurationFile(JSON.parse(await curDownload.data.text()), requestId);
      const seen = new Set<string>();
      for (const dec of activeApprovals(cFile)) {
        const asset = cFile.assets.find((a) => a.id === dec.assetId);
        if (!asset || seen.has(dec.contractKey)) continue;
        seen.add(dec.contractKey);
        const credit = (dec.approved?.creditText || asset.creditText || asset.creator || "").replace(/[\r\n]+/g, " ").replace(/https?:\/\/\S+/g, "").trim().slice(0, 120);
        curationCredits.push({ key: dec.contractKey.slice(0, 40), license: asset.rights.kind, credit });
      }
    } catch {
      curationCredits = [];
    }
  }

  let chapterHints: Array<{ id: string; words: number; purpose: string }> = [];
  if (isLongFormScriptJson(row.script_json)) {
    chapterHints = row.script_json.beats.map((b) => ({
      id: b.id,
      words: b.narration.trim().split(/\s+/).filter(Boolean).length,
      purpose: (b.purpose ?? "").replace(/[\r\n]+/g, " ").replace(/https?:\/\/\S+/g, "").trim().slice(0, 48),
    }));
  }

  const report = {
    auditedAt: new Date().toISOString(),
    requestId,
    status: row.status,
    stage: row.long_form_stage,
    progress: row.long_form_progress,
    videoPath: row.video_path,
    mp4Bytes,
    mp4Sha256,
    errorMessage: row.error_message,
    renderAttempts: row.render_attempts,
    reelVoiceId: row.reel_voice_id,
    reelImageSource: row.reel_image_source,
    plan: row.long_form_production_plan,
    requestBudgetAuth,
    realLedgerSpend: spendSummary,
    realLedgerByProvider: byProvider,
    srtInfo,
    mediaSummary,
    mediaProbe,
    loudnessSummary,
    blackSegmentsCount: blackSegments.length,
    blackSegments: blackSegments.slice(0, 20),
    extractedFrames,
    curationCredits,
    chapterHints,
    visualReportPresent: Boolean(visualReport),
  };

  await fs.writeFile(path.join(outDir, "cert-audit-report.json"), JSON.stringify(report, null, 2));
  console.log("CERT_AUDIT_REPORT", JSON.stringify(report, null, 2));
  console.log(`::notice title=v6-audit-summary::${JSON.stringify({
    requestId,
    status: row.status,
    stage: row.long_form_stage,
    progress: row.long_form_progress,
    renderAttempts: row.render_attempts,
    err: (row.error_message ?? "").replace(/[\r\n]+/g, " ").replace(/https?:\/\/\S+/g, "[url]").slice(0, 320),
    spend: spendSummary,
    byProvider,
    hasVideo: Boolean(row.video_path),
    videoPath: row.video_path ? row.video_path.slice(0, 120) : null,
  }).replace(/[\r\n]+/g, " ").slice(0, 950)}`);
  if (mediaSummary || loudnessSummary || srtInfo) {
    const ls = loudnessSummary as { input_i?: string; input_tp?: string; input_lra?: string } | null;
    console.log(`::notice title=v6-audit-media::${JSON.stringify({
      media: mediaSummary,
      loud: ls ? { input_i: ls.input_i, input_tp: ls.input_tp, input_lra: ls.input_lra } : null,
      blackCount: blackSegments.length,
      frames: extractedFrames,
      srt: srtInfo,
      visualReport: Boolean(visualReport),
    }).replace(/[\r\n]+/g, " ").slice(0, 950)}`);
  }
  if (visualReport && typeof visualReport === "object") {
    const vr = visualReport as {
      summary?: {
        scenes?: number;
        uniqueAssets?: number;
        mediaScenes?: number;
        repeatedAssets?: Array<{ key?: string; justification?: string; shots?: string[] }>;
        coverageSeconds?: Record<string, number>;
        gaps?: Array<{ shotId: string; reason: string }>;
        titleCards?: string[];
        uncertainScenes?: string[];
      };
      scenes?: Array<{
        shotId: string;
        plannedType?: string;
        executedType?: string;
        display?: string;
        relevance?: string;
        assetRef?: string;
        candidateDescription?: string;
        gap?: string;
      }>;
      cinematic?: { qa?: { findings?: Array<{ severity: string; code: string; detail: string; shots: string[] }> } };
    };
    const sum = vr.summary ?? {};
    const rep = sum.repeatedAssets ?? [];
    const byPlanned: Record<string, number> = {};
    const byExec: Record<string, number> = {};
    const byProv: Record<string, number> = {};
    let sumConsidered = 0;
    let sumDup = 0;
    let sumIrrel = 0;
    const sampleGaps: string[] = [];
    for (const sc of vr.scenes ?? []) {
      byPlanned[sc.plannedType ?? "?"] = (byPlanned[sc.plannedType ?? "?"] ?? 0) + 1;
      byExec[sc.executedType ?? "?"] = (byExec[sc.executedType ?? "?"] ?? 0) + 1;
      const pv = (sc as { provider?: string }).provider ?? "none";
      byProv[pv] = (byProv[pv] ?? 0) + 1;
      if (sc.gap) {
        const m = sc.gap.match(/(\d+)\s+evaluados:\s+(\d+)\s+ya usados.*?,\s+(\d+)\s+no pertinentes/);
        if (m) { sumConsidered += Number(m[1]); sumDup += Number(m[2]); sumIrrel += Number(m[3]); }
        if (sampleGaps.length < 3) sampleGaps.push(`${sc.shotId}: ${sc.gap.slice(0, 120)}`);
      }
    }
    const repCompact = rep.map((g) => ({
      n: g.shots?.length ?? 0,
      j: g.justification ?? null,
      by: (g as { matchedBy?: string[] }).matchedBy ?? [],
      p: (g.shots ?? []).slice(0, 1).map((sid) => {
        const sc = (vr.scenes ?? []).find((x) => x.shotId === sid);
        return `${sc?.executedType}:${(sc as { provider?: string } | undefined)?.provider}`;
      })[0],
    }));
    // 1. Inspect the EXACT cached Recraft dhash & image stats for colliding shots (read-only).
    const recraftShots = (vr.scenes ?? []).filter((sc) => (sc as { provider?: string }).provider === "recraft");
    const recraftMeta: Array<{ sid: string; sha?: string; dhash?: string; pop?: number; obj?: string }> = [];
    const popcountHex = (h: string) => {
      let c = 0;
      for (const ch of h) { let v = parseInt(ch, 16); while (v) { c += v & 1; v >>= 1; } }
      return c;
    };
    for (let i = 0; i < recraftShots.length; i += 10) {
      await Promise.all(recraftShots.slice(i, i + 10).map(async (sc) => {
        const dl = await supabase.storage.from("videos").download(`${requestId}/state/shots/${sc.shotId}.ai_image.json`);
        if (dl.error || !dl.data) return;
        try {
          const rec = JSON.parse(await dl.data.text()) as { objectPath?: string; identity?: { sha256?: string; dhash?: string } };
          recraftMeta.push({
            sid: sc.shotId,
            sha: rec.identity?.sha256?.slice(0, 10),
            dhash: rec.identity?.dhash,
            pop: rec.identity?.dhash ? popcountHex(rec.identity.dhash) : undefined,
            obj: rec.objectPath,
          });
        } catch { /* ignore */ }
      }));
    }
    // 1. Real dhash256 proof on the 50 already-paid cached Recraft images + oval-frame pixel check.
    const uniqueSha = new Set(recraftMeta.map((m) => m.sha).filter(Boolean)).size;
    const sharp = (await import("sharp")).default;
    const { dhash256Image, perceptualDuplicate, hammingHex } = await import("../src/lib/video/long-form/asset-identity");
    const recraftWith256: Array<{ sid: string; sha?: string; dhash?: string; dhash256?: string; cornerMean?: number; centerMean?: number; rgb32?: Buffer }> = [];
    for (let i = 0; i < recraftMeta.length; i += 8) {
      await Promise.all(recraftMeta.slice(i, i + 8).map(async (m) => {
        if (!m.obj) return;
        const imgDl = await supabase.storage.from("videos").download(m.obj);
        if (imgDl.error || !imgDl.data) return;
        const buf = Buffer.from(await imgDl.data.arrayBuffer());
        const dhash256 = await dhash256Image(buf);
        const rgb32 = await sharp(buf).resize(32, 18, { fit: "fill" }).removeAlpha().raw().toBuffer();
        const lum = (x: number, y: number) => {
          const p = (y * 32 + x) * 3;
          return (rgb32[p] + rgb32[p + 1] + rgb32[p + 2]) / 3;
        };
        const cornerMean = (lum(0, 0) + lum(31, 0) + lum(0, 17) + lum(31, 17)) / 4;
        const centerMean = (lum(15, 8) + lum(16, 8) + lum(15, 9) + lum(16, 9)) / 4;
        recraftWith256.push({ sid: m.sid, sha: m.sha, dhash: m.dhash, dhash256, cornerMean: +cornerMean.toFixed(1), centerMean: +centerMean.toFixed(1), rgb32 });
      }));
    }
    let oldPairs = 0;
    let newPairs = 0;
    let minD256 = 256;
    let maxD256OnOldCollide = 0;
    const madSamples: number[] = [];
    for (let a = 0; a < recraftWith256.length; a++) {
      for (let b = a + 1; b < recraftWith256.length; b++) {
        const A = recraftWith256[a];
        const B = recraftWith256[b];
        const oldHit = A.dhash && B.dhash && hammingHex(A.dhash, B.dhash) <= 6;
        if (oldHit) oldPairs++;
        if (perceptualDuplicate(A, B)) newPairs++;
        if (A.dhash256 && B.dhash256) {
          const d = hammingHex(A.dhash256, B.dhash256);
          if (d < minD256) minD256 = d;
          if (oldHit) {
            if (d > maxD256OnOldCollide) maxD256OnOldCollide = d;
            if (madSamples.length < 4 && A.rgb32 && B.rgb32) {
              let s = 0;
              for (let p = 0; p < A.rgb32.length; p++) s += Math.abs(A.rgb32[p] - B.rgb32[p]);
              madSamples.push(+(s / A.rgb32.length).toFixed(1));
            }
          }
        }
      }
    }
    const avgCorner = recraftWith256.length ? +(recraftWith256.reduce((s, r) => s + (r.cornerMean ?? 0), 0) / recraftWith256.length).toFixed(1) : -1;
    const avgCenter = recraftWith256.length ? +(recraftWith256.reduce((s, r) => s + (r.centerMean ?? 0), 0) / recraftWith256.length).toFixed(1) : -1;
    const darkCornerCount = recraftWith256.filter((r) => (r.cornerMean ?? 999) < 20 && (r.centerMean ?? 0) > 80).length;
    console.log(`::notice title=v6-dhash256-proof::${JSON.stringify({
      hashed: recraftWith256.length, uniqueSha, oldPairs, newPairs, minD256, maxD256OnOldCollide,
      avgCorner, avgCenter, darkCornerCount, madOnOldCollide: madSamples,
    }).replace(/[\r\n]+/g, " ").slice(0, 950)}`);

    // Full TypeScript verification including Next.js generated LayoutProps types.
    const typegenRun = runBin("npx", ["next", "typegen"]);
    const tscRun = runBin("npx", ["tsc", "--noEmit"]);
    const tscErrs = `${tscRun.stdout}\n${tscRun.stderr}`.split("\n").filter((l) => /error TS/i.test(l)).slice(0, 6).join(" | ");
    console.log(`::notice title=v6-tsc::${JSON.stringify({ typegen: typegenRun.status, exit: tscRun.status, errs: tscErrs.slice(0, 780) }).replace(/[\r\n]+/g, " ").slice(0, 950)}`);

    const testEnv = { ...process.env, ATOMIVID_RUNTIME: "test" };
    delete (testEnv as Record<string, string | undefined>).SUPABASE_SERVICE_ROLE_KEY;
    const testRes = spawnSync("npx", [
      "tsx", "--test",
      "src/lib/video/long-form/visual-quality.test.ts",
      "src/lib/video/long-form/gap-fill.test.ts",
      "src/lib/video/long-form/production-budget.test.ts",
      "src/lib/video/long-form/shot-executor.test.ts",
      "src/lib/video/long-form/asset-identity-video.test.ts",
      "src/lib/video/long-form/verified-assets.test.ts",
      "src/lib/video/long-form/asset-semantics.test.ts",
      "src/lib/video/long-form/vision-asset-review.test.ts",
    ], { encoding: "utf8", maxBuffer: 25 * 1024 * 1024, env: testEnv });
    const allLines = `${testRes.stdout ?? ""}\n${testRes.stderr ?? ""}`.split("\n");
    const fails = allLines.filter((l) => /not ok|AssertionError|TypeError|ReferenceError|SyntaxError|✖|error:/i.test(l)).slice(0, 8);
    const summaryLine = allLines.filter((l) => /pass \d+|fail \d+|tests \d+/i.test(l)).slice(-4);
    console.log(`::notice title=v6-unit-tests::${JSON.stringify({ exit: testRes.status, summary: summaryLine, fails }).replace(/[\r\n]+/g, " ").slice(0, 950)}`);

    // 2. Check exact gap eligibility + identify the exact protected gap shot.
    const { recreationEligible } = await import("../src/lib/video/long-form/image-priority");
    const gapIds = new Set((vr.scenes ?? []).filter((sc) => sc.gap).map((sc) => sc.shotId));
    let eligCount = 0;
    let protCount = 0;
    const protShots: Array<Record<string, unknown>> = [];
    if (isLongFormScriptJson(row.script_json)) {
      const beats = row.script_json.beats as (ProductionPlanBeatInput & { purpose?: string })[];
      const topic = row.script_json.topic || row.topic || DEFAULT_TOPIC;
      const computed = productPlan({
        beats,
        topic,
        strategy: "cinematic",
        providers: { ...getRealLongFormProviderNames(), image: "recraft" as const },
        requestedDurationSeconds: row.duration_seconds ?? 1800,
        cinematicV6: true,
      });
      if (computed.engine === "cinematic-v6") {
        const shots = curationPlanShots(beats, topic, computed.plan);
        for (const s of shots) {
          if (!gapIds.has(s.id)) continue;
          if (recreationEligible({ type: "ken_burns_image", anchoredVisual: s.anchoredVisual as never })) {
            eligCount++;
          } else {
            protCount++;
            const av = (s.anchoredVisual ?? {}) as Record<string, unknown>;
            protShots.push({ id: s.id, kind: av.kind ?? null, beatClass: av.beatClass ?? null, desc: String(av.description ?? "").slice(0, 90) });
          }
        }
      }
    }
    const fullBleedCached = recraftWith256.filter((r) => (r.cornerMean ?? 0) >= 20 || (r.centerMean ?? 0) <= 80).length;
    console.log(`::notice title=v6-gap-eligibility::${JSON.stringify({ gaps: gapIds.size, eligCount, protCount, protShots: protShots.slice(0, 3), fullBleedCached, ovalCached: recraftWith256.length - fullBleedCached }).replace(/[\r\n]+/g, " ").slice(0, 950)}`);

    // 3. Live curation approval status (cache-busted read-only) — verify exact saved state & any UI approval blockers.
    let activeCount = 0;
    let revokedCount = 0;
    let latestDecidedAt: string | null = null;
    let latestRevokedAt: string | null = null;
    let fileUpdatedAt: string | null = null;
    let readVia: "signed-nocache" | "download" | "none" = "none";
    const activeBad: string[] = [];
    const targetProps: Record<string, string> = {};
    const TARGET_IDS = new Set(["p-36", "p-37", "p-40", "p-41", "p-44", "p-45", "p-46", "p-47"]);
    let curTotalProps = 0;
    let curTotalDecs = 0;
    let curRehydrated = 0;
    let curRejected = 0;
    let rawCurFresh: unknown = null;
    try {
      const storagePath = CURATION_FILE_PATH(requestId);
      const { data: listed } = await supabase.storage.from("videos").list(`${requestId}/state`, { search: "curation.json" });
      const meta = listed?.find((f) => f.name === "curation.json");
      fileUpdatedAt = (meta as { updated_at?: string } | undefined)?.updated_at ?? null;
      const { data: signed } = await supabase.storage.from("videos").createSignedUrl(storagePath, 60);
      if (signed?.signedUrl) {
        const sep = signed.signedUrl.includes("?") ? "&" : "?";
        const res = await fetch(`${signed.signedUrl}${sep}_cb=${Date.now()}`, { cache: "no-store" });
        if (res.ok) {
          rawCurFresh = await res.json();
          readVia = "signed-nocache";
        }
      }
      if (rawCurFresh === null && !curDownload.error && curDownload.data) {
        rawCurFresh = JSON.parse(await curDownload.data.text());
        readVia = "download";
      }
    } catch {
      rawCurFresh = null;
    }
    if (rawCurFresh !== null) {
      try {
        const { validateAsset } = await import("../src/lib/video/long-form/verified-assets");
        const cFile = parseCurationFile(rawCurFresh, requestId);
        curTotalProps = cFile.proposals.length;
        curTotalDecs = cFile.decisions.length;
        for (const d of cFile.decisions) {
          if (d.status === "REVOKED") revokedCount++;
          if (d.decidedAt && (!latestDecidedAt || d.decidedAt > latestDecidedAt)) latestDecidedAt = d.decidedAt;
          if (d.revokedAt && (!latestRevokedAt || d.revokedAt > latestRevokedAt)) latestRevokedAt = d.revokedAt;
        }
        const active = activeApprovals(cFile);
        activeCount = active.length;
        const activeByProp = new Map(active.map((d) => [d.proposalId, d]));
        for (const pid of TARGET_IDS) {
          const dec = activeByProp.get(pid);
          if (dec) {
            targetProps[pid] = "APPROVED";
          } else {
            const prop = cFile.proposals.find((p) => p.id === pid);
            const asset = prop ? cFile.assets.find((a) => a.id === prop.assetId) : undefined;
            const blockers = asset ? validateAsset(asset, { forApproval: true }) : ["missing-proposal"];
            targetProps[pid] = blockers.length ? `BLOCKED:${blockers.join("|").slice(0, 32)}` : "pending";
          }
        }
        const { VerifiedAssetRegistry } = await import("../src/lib/video/long-form/verified-assets");
        const { flaggedActiveApprovals } = await import("../src/lib/video/long-form/asset-curation");
        const topicContext = isLongFormScriptJson(row.script_json) ? (row.script_json.topic || row.topic || DEFAULT_TOPIC) : (row.topic || DEFAULT_TOPIC);
        const flaggedNow = flaggedActiveApprovals(cFile, { topicContext });
        for (const f of flaggedNow) {
          activeBad.push(`${f.decision.proposalId}:${f.decision.assetId.slice(0, 24)}:${f.reasons[0]?.slice(0, 24) ?? "bad"}`);
        }
        const rehyd = VerifiedAssetRegistry.rehydrate(rawCurFresh, {
          requestId,
          isAuthorizedCurator: (e) => canCurateAssets({ email: e, email_confirmed_at: "2026-01-01T00:00:00Z" }),
          topicContext,
        });
        curRehydrated = rehyd.size;
        curRejected = rehyd.rejected.length;
      } catch { /* ignore */ }
    }
    const visualStatus = isLongFormScriptJson(row.script_json) && row.long_form_production_plan
      ? await visualCheck(supabase, {
          requestId,
          plan: row.long_form_production_plan as ProductionPlan,
          beats: row.script_json.beats as (ProductionPlanBeatInput & { purpose?: string })[],
          topic: row.script_json.topic || row.topic || DEFAULT_TOPIC,
        }).catch(() => null)
      : null;
    console.log(`::notice title=v6-curation-status::${JSON.stringify({
      via: readVia,
      fileUpdatedAt,
      latestDecidedAt,
      latestRevokedAt,
      visualOk: visualStatus?.ready ?? null,
      activeCount,
      revokedCount,
      rehydrated: curRehydrated,
      rejected: curRejected,
      props: curTotalProps,
      decs: curTotalDecs,
      targets: targetProps,
      activeBad,
    }).replace(/[\r\n]+/g, " ").slice(0, 950)}`);

    // 4. Budget math check against USD 26.00 hard ceiling (including $0.185 external Recraft style V1+V2 spend).
    const externalFixedUsd = 0.185;
    const ledgerSpent = spendSummary.committedUsd;
    const knownSpentWithExt = +(ledgerSpent + externalFixedUsd).toFixed(4);
    const ovalCount = recraftWith256.length - fullBleedCached;
    const plannedExtra = ovalCount + eligCount;
    const extraEstUsd = +(plannedExtra * 0.035).toFixed(4);
    const extraConsUsd = +(plannedExtra * 0.04).toFixed(4);
    const renderCeilingUsd = +(3 * 330 * 0.006).toFixed(4);
    const worstCaseUsd = +(knownSpentWithExt + extraConsUsd + renderCeilingUsd).toFixed(4);
    console.log(`::notice title=v6-budget-check::${JSON.stringify({
      ledgerSpent,
      externalFixedUsd,
      knownSpentWithExt,
      ovalCount,
      eligCount,
      plannedExtra,
      extraEstUsd,
      extraConsUsd,
      renderCeilingUsd,
      worstCaseUsd,
      maxAllowedUsd: 26,
      marginWorstCaseUsd: +(26 - worstCaseUsd).toFixed(4),
      fits26: worstCaseUsd <= 26,
    }).replace(/[\r\n]+/g, " ").slice(0, 950)}`);
  }

  // Note: total annotations in audit-output <= 8 (GitHub limit: 10/job).
}

function identityQueriesFor(name: string): string[] {
  const clean = name.trim();
  return [...new Set([clean, `${clean} NASA`, `${clean} White House`, `${clean} zero gravity`])];
}

function evidenceQueriesFor(proposition: string, shotVisuals: Record<string, unknown>[]): string[] {
  const queries: string[] = [];
  for (const v of shotVisuals) {
    const subj = typeof v.subject === "string" ? v.subject.trim() : "";
    const era = typeof v.era === "string" ? v.era.trim() : "";
    const q1 = [subj, era].filter(Boolean).join(" ").trim();
    if (q1) queries.push(q1);
    if (subj) queries.push(subj);
  }
  const pLower = proposition.toLowerCase();
  if (/desi/.test(pLower) || queries.some((q) => /\bdesi\b/i.test(q))) {
    queries.push(
      "Kitt Peak National Observatory",
      "Mayall telescope",
      "Nicholas U. Mayall",
      "Dark Energy Spectroscopic Instrument",
      "NOIRLab Kitt Peak",
      "KPNO 4-meter",
      "DESI survey",
    );
  }
  if (/tensi[oó]n de hubble|hubble/.test(pLower) || queries.some((q) => /research paper/i.test(q))) {
    queries.push("Hubble constant", "Hubble diagram", "James Webb Space Telescope Cepheid", "Planck satellite CMB");
  }
  if (/m[eé]todos de medici[oó]n|diverg/.test(pLower) || queries.some((q) => /diverging data graphs/i.test(q))) {
    queries.push("cosmic distance ladder", "Hubble constant measurement", "Planck CMB map");
  }
  if (/contaminaci[oó]n|infrared/.test(pLower) || queries.some((q) => /infrared star/i.test(q))) {
    queries.push("JWST NIRCam star", "James Webb infrared nebula");
  }
  const kw = proposition
    .replace(/[^\p{L}\p{N}\s-]+/gu, " ")
    .split(/\s+/)
    .filter((w) => w.length >= 4 && !/^(this|that|with|from|into|over|under|camera|shows|depicts|archive|photo|image|document|real|record|space|cosmic)$/i.test(w))
    .slice(0, 4)
    .join(" ");
  if (kw) queries.push(kw);
  return [...new Set(queries)].slice(0, 10);
}

async function modePrepareCuration(supabase: SupabaseClient) {
  const requestId = reqEnv("CERT_REQUEST_ID");
  const outDir = path.resolve(process.env.CERT_OUT_DIR || "cert-audit-artifacts");
  await fs.mkdir(outDir, { recursive: true });
  const writeProposals = process.env.CERT_EXECUTE === "true";

  const { data: row, error } = await supabase
    .from("video_requests")
    .select("id,user_id,status,duration_seconds,topic,script_json,long_form_production_plan")
    .eq("id", requestId)
    .single();
  if (error || !row) throw new Error(`Could not read video_requests ${requestId}: ${error?.message}`);
  if (!isLongFormScriptJson(row.script_json)) throw new Error("Row script_json is not valid long_form script JSON.");

  const { data: ownerData } = await supabase.auth.admin.getUserById(row.user_id);
  const owner = ownerData?.user;
  if (!owner || !cinematicV6Enabled(owner)) throw new Error("Owner is not enabled for Cinematic V6.");

  const beats = row.script_json.beats as (ProductionPlanBeatInput & { purpose?: string })[];
  const topic = row.script_json.topic || row.topic || DEFAULT_TOPIC;
  const computed = productPlan({
    beats,
    topic,
    strategy: "cinematic",
    providers: { ...getRealLongFormProviderNames(), image: "recraft" as const },
    requestedDurationSeconds: row.duration_seconds ?? 1800,
    cinematicV6: true,
  });
  if (computed.engine !== "cinematic-v6") {
    throw new Error(`CINEMATIC_V6_REQUIRED: planEngine=${computed.engine} (${computed.reason})`);
  }

  const shots = curationPlanShots(beats, topic, computed.plan);
  const requested = requestedContracts(shots);

  let rawExisting: unknown = null;
  const existingBlob = await supabase.storage.from("videos").download(CURATION_FILE_PATH(requestId));
  if (!existingBlob.error && existingBlob.data) {
    try { rawExisting = JSON.parse(await existingBlob.data.text()); } catch { rawExisting = null; }
  }
  let file = parseCurationFile(rawExisting, requestId);

  const sharp = (await import("sharp")).default;
  const { COMMONS_API, proposalFromCommonsPage } = await import("../src/lib/providers/footage/commons");
  const { licenseEligibility } = await import("../src/lib/video/long-form/verified-assets");
  const UA = { "User-Agent": "Atomivid/1.0 (documentary curation; https://atomivid.com)" };
  const stripHtml = (s?: string) => (s ?? "").replace(/<[^>]*>/g, " ").replace(/&[a-z]+;/gi, " ").replace(/\s+/g, " ").trim();
  let dirty = false;

  // 1. Convert authentic Vera Rubin TIFF -> lossless PNG (preserving exact resolution & license).
  let veraInfo: Record<string, unknown> = {};
  try {
    const vp = new URLSearchParams({
      action: "query", format: "json", redirects: "1",
      titles: "File:Vera Rubin measuring spectra.tif",
      prop: "imageinfo", iiprop: "url|size|mime|extmetadata",
    });
    const vr = await fetch(`${COMMONS_API}?${vp}`, { headers: UA });
    const vb = (await vr.json()) as { query?: { pages?: Record<string, { title: string; imageinfo?: { url?: string; descriptionurl?: string; width?: number; height?: number; mime?: string; extmetadata?: Record<string, { value?: string } | undefined> }[] }> } };
    const vPage = Object.values(vb.query?.pages ?? {})[0];
    const vInfo = vPage?.imageinfo?.[0];
    const vMeta = vInfo?.extmetadata ?? {};
    const vLicIn = {
      code: stripHtml(vMeta.License?.value),
      shortName: stripHtml(vMeta.LicenseShortName?.value),
      restrictions: stripHtml(vMeta.Restrictions?.value),
      usageTerms: stripHtml(vMeta.UsageTerms?.value),
      copyrighted: stripHtml(vMeta.Copyrighted?.value),
    };
    const vLegal = licenseEligibility(vLicIn);
    if (vInfo?.url && vLegal.eligible) {
      const dl = await fetch(vInfo.url, { headers: UA, signal: AbortSignal.timeout(45_000) });
      if (!dl.ok) throw new Error(`TIFF download HTTP ${dl.status}`);
      const tifBuf = Buffer.from(await dl.arrayBuffer());
      const pngBuf = await sharp(tifBuf).png({ compressionLevel: 6 }).toBuffer();
      const pngMeta = await sharp(pngBuf).metadata();
      const sha256 = createHash("sha256").update(pngBuf).digest("hex");
      const storagePath = `${requestId}/curation-uploads/vera-rubin-measuring-spectra.png`;
      if (writeProposals) {
        const up = await supabase.storage.from("videos").upload(storagePath, pngBuf, { contentType: "image/png", upsert: true });
        if (up.error) throw new Error(`PNG upload failed: ${up.error.message}`);
      }
      const signed = await supabase.storage.from("videos").createSignedUrl(storagePath, 60 * 60 * 24 * 30);
      const artist = stripHtml(vMeta.Artist?.value) || stripHtml(vMeta.Credit?.value) || "NOIRLab / KPNO / Wikimedia Commons";
      const assetId = "manual:vera-rubin-measuring-spectra-png";
      const desc = stripHtml(vMeta.ImageDescription?.value).slice(0, 200);
      const veraAsset = {
        id: assetId,
        source: "manual" as const,
        sourceUrl: vInfo.descriptionurl ?? "https://commons.wikimedia.org/wiki/File:Vera_Rubin_measuring_spectra.tif",
        mediaUrl: signed.data?.signedUrl ?? "",
        mediaType: "image" as const,
        mime: "image/png",
        width: pngMeta.width ?? vInfo.width ?? 0,
        height: pngMeta.height ?? vInfo.height ?? 0,
        rights: { kind: vLegal.license, licenseUrl: stripHtml(vMeta.LicenseUrl?.value) || undefined },
        creator: artist.slice(0, 120),
        creditText: artist.slice(0, 140),
        description: desc,
        contentSha256: sha256,
      };
      if (writeProposals && veraAsset.mediaUrl && !file.proposals.some((p) => p.assetId === assetId)) {
        const out = proposeAsset(file, { asset: veraAsset, contractKey: "IDENTITY:vera rubin", origin: "manual", now: new Date().toISOString() }, requested);
        if ("file" in out) { file = out.file; dirty = true; }
      }
      veraInfo = {
        ok: true, lic: vLegal.license, licShort: vLicIn.shortName,
        wh: `${veraAsset.width}x${veraAsset.height}`, bytes: pngBuf.byteLength,
        sha256, artist: artist.slice(0, 60),
        proposalId: file.proposals.find((p) => p.assetId === assetId)?.id ?? null,
      };
    } else {
      veraInfo = { ok: false, legal: vLegal, rawLic: vLicIn.shortName };
    }
  } catch (e) {
    veraInfo = { ok: false, err: e instanceof Error ? e.message.slice(0, 120) : "err" };
  }

  // 2. Upload & propose authentic Edwin Hubble 846x1068 PD portrait (exact SHA-256 pinned single-asset exception).
  let hubbleInfo: Record<string, unknown> = {};
  try {
    const hp = new URLSearchParams({
      action: "query", format: "json", redirects: "1",
      titles: "File:Studio portrait photograph of Edwin Powell Hubble (cropped).JPG",
      prop: "imageinfo", iiprop: "url|size|mime|extmetadata",
    });
    const hr = await fetch(`${COMMONS_API}?${hp}`, { headers: UA });
    const hb = (await hr.json()) as { query?: { pages?: Record<string, { title: string; imageinfo?: { url?: string; descriptionurl?: string; width?: number; height?: number; mime?: string; extmetadata?: Record<string, { value?: string } | undefined> }[] }> } };
    const hPage = Object.values(hb.query?.pages ?? {})[0];
    const hInfo = hPage?.imageinfo?.[0];
    const hMeta = hInfo?.extmetadata ?? {};
    const hLicIn = {
      code: stripHtml(hMeta.License?.value),
      shortName: stripHtml(hMeta.LicenseShortName?.value),
      restrictions: stripHtml(hMeta.Restrictions?.value),
      usageTerms: stripHtml(hMeta.UsageTerms?.value),
      copyrighted: stripHtml(hMeta.Copyrighted?.value),
    };
    const hLegal = licenseEligibility(hLicIn);
    if (hInfo?.url && hLegal.eligible && hLegal.license === "PD") {
      const dl = await fetch(hInfo.url, { headers: UA, signal: AbortSignal.timeout(30_000) });
      const buf = Buffer.from(await dl.arrayBuffer());
      const sha256 = createHash("sha256").update(buf).digest("hex");
      const meta = await sharp(buf).metadata();
      const stats = await sharp(buf).stats();
      const hPath = `${requestId}/curation-uploads/edwin-hubble-hagemeyer-1931.jpg`;
      if (writeProposals) {
        const up = await supabase.storage.from("videos").upload(hPath, buf, { contentType: "image/jpeg", upsert: true });
        if (up.error) throw new Error(`Hubble upload failed: ${up.error.message}`);
      }
      const signed = await supabase.storage.from("videos").createSignedUrl(hPath, 60 * 60 * 24 * 30);
      const assetId = "manual:edwin-hubble-hagemeyer-1931-pd";
      const hubbleAsset = {
        id: assetId,
        source: "manual" as const,
        sourceUrl: hInfo.descriptionurl ?? "https://commons.wikimedia.org/wiki/File:Studio_portrait_photograph_of_Edwin_Powell_Hubble_(cropped).JPG",
        mediaUrl: signed.data?.signedUrl ?? "",
        mediaType: "image" as const,
        mime: "image/jpeg",
        width: meta.width ?? 846,
        height: meta.height ?? 1068,
        rights: { kind: "PD" as const },
        creator: "Johan Hagemeyer (Camera Portraits Carmel)",
        creditText: "Johan Hagemeyer / Huntington Library (Public Domain)",
        description: "Studio Portrait of Edwin Powell Hubble (cropped), 846×1068 px, Public Domain — excepción puntual autorizada por Hans.",
        contentSha256: sha256,
      };
      if (writeProposals && hubbleAsset.mediaUrl && !file.proposals.some((p) => p.assetId === assetId)) {
        const out = proposeAsset(file, { asset: hubbleAsset, contractKey: "IDENTITY:edwin hubble", origin: "manual", now: new Date().toISOString() }, requested);
        if ("file" in out) { file = out.file; dirty = true; }
        else throw new Error(`Hubble proposeAsset rejected: ${out.error}`);
      }
      hubbleInfo = {
        ok: true, lic: hLegal.license, wh: `${hubbleAsset.width}x${hubbleAsset.height}`,
        stdev: +(stats.channels[0]?.stdev ?? 0).toFixed(1), sha256,
        proposalId: file.proposals.find((p) => p.assetId === assetId)?.id ?? null,
      };
    } else {
      hubbleInfo = { ok: false, legal: hLegal };
    }
  } catch (e) {
    hubbleInfo = { ok: false, err: e instanceof Error ? e.message.slice(0, 140) : "err" };
  }

  // 3. Authentic galaxy rotation curve diagram (PD/CC0/CC BY, never AI!) -> rasterize SVG vector to crisp 2000x1200 PNG.
  let rotInfo: Record<string, unknown> = {};
  try {
    const rp = new URLSearchParams({
      action: "query", format: "json", redirects: "1",
      titles: "File:GalacticRotation2.svg",
      prop: "imageinfo", iiprop: "url|size|mime|extmetadata",
    });
    const rr = await fetch(`${COMMONS_API}?${rp}`, { headers: UA });
    const rb = (await rr.json()) as { query?: { pages?: Record<string, { title: string; imageinfo?: { url?: string; descriptionurl?: string; width?: number; height?: number; mime?: string; extmetadata?: Record<string, { value?: string } | undefined> }[] }> } };
    const rPage = Object.values(rb.query?.pages ?? {})[0];
    const rInfo = rPage?.imageinfo?.[0];
    const rMeta = rInfo?.extmetadata ?? {};
    const rLicIn = {
      code: stripHtml(rMeta.License?.value),
      shortName: stripHtml(rMeta.LicenseShortName?.value),
      restrictions: stripHtml(rMeta.Restrictions?.value),
      usageTerms: stripHtml(rMeta.UsageTerms?.value),
      copyrighted: stripHtml(rMeta.Copyrighted?.value),
    };
    const rLegal = licenseEligibility(rLicIn);
    if (rInfo?.url && rLegal.eligible) {
      const dl = await fetch(rInfo.url, { headers: UA, signal: AbortSignal.timeout(30_000) });
      const svgBuf = Buffer.from(await dl.arrayBuffer());
      const pngBuf = await sharp(svgBuf, { density: 576 }).resize({ width: 2000, withoutEnlargement: false }).flatten({ background: { r: 255, g: 255, b: 255 } }).png().toBuffer();
      const pngMeta = await sharp(pngBuf).metadata();
      const sha256 = createHash("sha256").update(pngBuf).digest("hex");
      const rPath = `${requestId}/curation-uploads/galaxy-rotation-curve.png`;
      if (writeProposals) {
        const up = await supabase.storage.from("videos").upload(rPath, pngBuf, { contentType: "image/png", upsert: true });
        if (up.error) throw new Error(`Rotation curve upload failed: ${up.error.message}`);
      }
      const signed = await supabase.storage.from("videos").createSignedUrl(rPath, 60 * 60 * 24 * 30);
      const artist = stripHtml(rMeta.Artist?.value) || "Wikimedia Commons";
      const assetId = "manual:galaxy-rotation-curve-galactic-rotation2-png";
      const rotAsset = {
        id: assetId,
        source: "manual" as const,
        sourceUrl: rInfo.descriptionurl ?? "https://commons.wikimedia.org/wiki/File:GalacticRotation2.svg",
        mediaUrl: signed.data?.signedUrl ?? "",
        mediaType: "image" as const,
        mime: "image/png",
        width: pngMeta.width ?? 2000,
        height: pngMeta.height ?? 1200,
        rights: { kind: rLegal.license, licenseUrl: stripHtml(rMeta.LicenseUrl?.value) || undefined },
        creator: artist.slice(0, 120),
        creditText: artist.slice(0, 140),
        description: "Galaxy rotation curve (observed flat curve vs expected Keplerian curve) — vectorized scientific diagram rasterized cleanly from Wikimedia Commons GalacticRotation2.svg.",
        contentSha256: sha256,
      };
      if (writeProposals && rotAsset.mediaUrl && !file.proposals.some((p) => p.assetId === assetId)) {
        const out = proposeAsset(file, { asset: rotAsset, contractKey: "EVIDENCE:web-6", origin: "manual", now: new Date().toISOString() }, requested);
        if ("file" in out) { file = out.file; dirty = true; }
      }
      rotInfo = {
        ok: true, lic: rLegal.license, licShort: rLicIn.shortName,
        wh: `${rotAsset.width}x${rotAsset.height}`, artist: artist.slice(0, 60),
        sha256, proposalId: file.proposals.find((p) => p.assetId === assetId)?.id ?? null,
      };
    } else {
      rotInfo = { ok: false, legal: rLegal, licShort: rLicIn.shortName, rawMime: rInfo?.mime };
    }
  } catch (e) {
    rotInfo = { ok: false, err: e instanceof Error ? e.message.slice(0, 140) : "err" };
  }

  // 4. Create clean-credit Hawking proposal referencing the SAME verified NASA Zero-G photo (no auto-approval!).
  let hawkingPid: string | null = null;
  const origHawking = file.assets.find((a) => /Stephen.*Hawking.*Zero.*Gravity/i.test(`${a.id} ${a.sourceUrl}`));
  if (origHawking) {
    const hCreditId = "manual:stephen-hawking-nasa-zerog-credit-clean";
    const cleanHawking = {
      ...structuredClone(origHawking),
      id: hCreditId,
      source: "manual" as const,
      creator: "Jim Campbell/Aero-News Network",
      creditText: "NASA / Jim Campbell / Aero-News Network (CC BY 3.0)",
      rights: { kind: "CC_BY" as const, licenseUrl: origHawking.rights.licenseUrl ?? "https://creativecommons.org/licenses/by/3.0/" },
    };
    if (writeProposals && !file.proposals.some((p) => p.assetId === hCreditId)) {
      const out = proposeAsset(file, { asset: cleanHawking, contractKey: "IDENTITY:stephen hawking", origin: "manual", now: new Date().toISOString() }, requested);
      if ("file" in out) { file = out.file; dirty = true; }
    }
    hawkingPid = file.proposals.find((p) => p.assetId === hCreditId)?.id ?? null;
  }

  if (writeProposals && dirty) {
    const { error: upErr } = await supabase.storage
      .from("videos")
      .upload(CURATION_FILE_PATH(requestId), Buffer.from(JSON.stringify(file, null, 1)), { contentType: "application/json", cacheControl: "0", upsert: true });
    if (upErr) throw new Error(`Failed saving curation.json: ${upErr.message}`);
  }

  // Dump exact matching proposal IDs for Hans's direct clickable URLs.
  const findPid = (re: RegExp, key: string) => {
    const matches = file.proposals.filter((p) => contractKey(p.contract) === key && re.test(`${p.assetId} ${file.assets.find((a) => a.id === p.assetId)?.sourceUrl ?? ""}`));
    return matches[matches.length - 1]?.id ?? null;
  };
  const directLinks = {
    hubbleTensionInfoPD: findPid(/Infographic.*Hubble.*Constant|2020-04-4600/i, "EVIDENCE:web-1+web-6"),
    hubbleTensionThreeSteps: findPid(/Three.*steps.*Hubble/i, "EVIDENCE:web-1+web-6"),
    antennaeALMA: findPid(/Antennae.*composite|ALMA/i, "EVIDENCE:web-6"),
    antennaeReloaded: findPid(/Antennae.*reloaded/i, "EVIDENCE:web-6"),
    rotCurvePNG: findPid(/galaxy-rotation-curve/i, "EVIDENCE:web-6"),
    veraRubinPNG: findPid(/vera-rubin-measuring-spectra-png/i, "IDENTITY:vera rubin"),
    edwinHubble846: findPid(/edwin-hubble-hagemeyer-1931-pd/i, "IDENTITY:edwin hubble"),
    hawkingCleanCredit: hawkingPid,
  };

  console.log(`::notice title=v6-hubble-846::${JSON.stringify(hubbleInfo).replace(/[\r\n]+/g, " ").slice(0, 950)}`);
  console.log(`::notice title=v6-rotcurve::${JSON.stringify(rotInfo).replace(/[\r\n]+/g, " ").slice(0, 950)}`);
  console.log(`::notice title=v6-direct-pids::${JSON.stringify(directLinks).replace(/[\r\n]+/g, " ").slice(0, 950)}`);
}

async function modeBootstrapRecraftStyle(supabase: SupabaseClient) {
  const requestId = reqEnv("CERT_REQUEST_ID");
  const createFullBleedV2 = process.env.CERT_EXECUTE === "true";
  const { data: row, error } = await supabase
    .from("video_requests")
    .select("id,reel_image_source,reel_recraft_style_id")
    .eq("id", requestId)
    .single();
  if (error || !row) throw new Error(`Could not read video_requests ${requestId}: ${error?.message}`);
  if (row.reel_image_source !== "recraft") throw new Error(`Request is not recraft (${row.reel_image_source})`);
  if (row.reel_recraft_style_id && isValidStyleId(row.reel_recraft_style_id) && !createFullBleedV2) {
    console.log(`::notice title=v6-recraft-style::${JSON.stringify({ requestId, alreadySet: true, styleId: row.reel_recraft_style_id, costUsd: 0 })}`);
    return;
  }

  // Idempotent V2 full-bleed style + 3 real sample checks (never touches immutable DB column reel_recraft_style_id).
  const manifestPath = `${requestId}/recraft-style-v2/manifest.json`;
  if (createFullBleedV2) {
    const existing = await supabase.storage.from("videos").download(manifestPath);
    if (!existing.error && existing.data) {
      const m = JSON.parse(await existing.data.text()) as Record<string, unknown>;
      console.log(`::notice title=v6-style-v2::${JSON.stringify({ cached: true, ...m }).replace(/[\r\n]+/g, " ").slice(0, 950)}`);
      return;
    }

    const sharp = (await import("sharp")).default;
    const { dhash256Image, hammingHex } = await import("../src/lib/video/long-form/asset-identity");
    const { checkGeneratedImage } = await import("../src/lib/video/long-form/generated-image-qc");
    const { COMMONS_API } = await import("../src/lib/providers/footage/commons");
    const UA = { "User-Agent": "Atomivid/1.0 (documentary style v2; https://atomivid.com)" };

    // Pick a FULL-BLEED astronomical photo (never CMB oval!) by measuring its 4 corners directly.
    const refCandidates = [
      "File:Swirling Star Trails Over Yepun.jpg",
      "File:Antennae galaxies xl.jpg",
      "File:Antennae Galaxies reloaded.jpg",
    ];
    let chosenBuf: Buffer | null = null;
    let chosenTitle = "";
    let chosenCorner = 0;
    const p = new URLSearchParams({ action: "query", format: "json", redirects: "1", titles: refCandidates.join("|"), prop: "imageinfo", iiprop: "url|size|mime" });
    const mr = await fetch(`${COMMONS_API}?${p}`, { headers: UA });
    if (!mr.ok) throw new Error(`Commons HTTP ${mr.status}`);
    const mb = (await mr.json()) as { query?: { pages?: Record<string, { title: string; imageinfo?: { url?: string; width?: number; height?: number; mime?: string }[] }> } };
    const pages = Object.values(mb.query?.pages ?? {});
    for (const title of refCandidates) {
      const pg = pages.find((x) => x.title === title);
      const url = pg?.imageinfo?.[0]?.url;
      if (!url) continue;
      const ir = await fetch(url, { headers: UA, signal: AbortSignal.timeout(30_000) });
      if (!ir.ok) continue;
      const rawBuf = Buffer.from(await ir.arrayBuffer());
      // Downscale slightly if > 4.5 MB to satisfy Recraft 5 MB reference limit.
      const refBuf = rawBuf.byteLength > 4_000_000
        ? await sharp(rawBuf).resize({ width: 1920, withoutEnlargement: true }).jpeg({ quality: 90 }).toBuffer()
        : rawBuf;
      const rgb = await sharp(refBuf).resize(32, 18, { fit: "fill" }).removeAlpha().raw().toBuffer();
      const lum = (x: number, y: number) => { const idx = (y * 32 + x) * 3; return (rgb[idx] + rgb[idx + 1] + rgb[idx + 2]) / 3; };
      const cMean = (lum(0, 0) + lum(31, 0) + lum(0, 17) + lum(31, 17)) / 4;
      chosenBuf = refBuf;
      chosenTitle = title;
      chosenCorner = +cMean.toFixed(1);
      // Prefer Swirling Star Trails Over Yepun (true full-bleed night sky photo over deep-space black crop).
      if (/Yepun/i.test(title)) break;
    }
    if (!chosenBuf) throw new Error("No full-bleed cosmic reference image could be downloaded.");
    const dims = imageDimensions(chosenBuf);
    if (!dims) throw new Error("Full-bleed reference image header unreadable.");

    const refExt = dims.type === "image/png" ? "png" : dims.type === "image/webp" ? "webp" : "jpg";
    const refPath = `${requestId}/recraft-style-v2/ref-0.${refExt}`;
    const { error: upErr } = await supabase.storage.from("videos").upload(refPath, chosenBuf, { contentType: dims.type, upsert: true });
    if (upErr) throw new Error(`Failed uploading v2 style ref: ${upErr.message}`);
    const { data: signed, error: signErr } = await supabase.storage.from("videos").createSignedUrl(refPath, 3600);
    if (signErr || !signed?.signedUrl) throw new Error(`Failed signing v2 style ref: ${signErr?.message}`);

    // 1. Create the new full-bleed Recraft V4 style (~USD 0.04).
    const styleCall = await recraftImageProvider.generateImage({
      prompt: "Wide full-bleed 16:9 photorealistic astronomical documentary cinematography, deep galaxy cluster glowing across the entire frame edge to edge, natural filmic lighting, rich depth, zero borders, zero oval framing, zero vignette mask, zero text, zero labels, zero watermark",
      aspectRatio: "16:9",
      maxCostUsd: 0.05,
      style: { referenceImageUrls: [signed.signedUrl], match: "flexible" },
    });
    if (!styleCall.styleId || !isValidStyleId(styleCall.styleId)) {
      throw new Error(`Recraft V2 completed without valid style_id (job=${styleCall.providerJobId ?? "?"}, cost=${styleCall.costUsd})`);
    }
    const newStyleId = styleCall.styleId;
    await supabase.storage.from("videos").upload(`${requestId}/recraft-style-v2/bootstrap.${styleCall.extension}`, styleCall.buffer, { contentType: styleCall.mimeType, upsert: true }).catch(() => undefined);

    // 2. Generate 3 REAL diverse documentary sample images (~3 × USD 0.035 = USD 0.105) to verify quality BEFORE bulk fill.
    const samplePrompts = [
      "Full-bleed widescreen photorealistic space observatory dome under a rich Milky Way night sky in the Atacama desert, stars reaching every edge and corner of the frame, documentary film look, zero text, zero watermark, zero oval frame",
      "Full-bleed widescreen photorealistic close-up of golden and blue cosmic dust pillars inside a star-forming nebula filling the entire 16:9 frame edge to edge, rich contrast, deep space documentary photography, zero text, zero watermark, zero borders",
      "Full-bleed widescreen photorealistic deep-field view of luminous spiral and elliptical galaxies distributed evenly edge to edge across the entire 16:9 frame, astronomical observatory cinematography, zero text, zero watermark, zero vignette mask",
    ];
    const samples: Array<Record<string, unknown>> = [];
    const sampleHashes: string[] = [];
    const sampleRgbs: Buffer[] = [];
    let totalUsd = styleCall.costUsd;

    const inspectImg = async (buf: Buffer, mimeType: string, ext: string, costUsd: number, jobId: string | undefined, label: string) => {
      const rgb32 = await sharp(buf).resize(32, 18, { fit: "fill" }).removeAlpha().raw().toBuffer();
      const lum = (x: number, y: number) => { const idx = (y * 32 + x) * 3; return (rgb32[idx] + rgb32[idx + 1] + rgb32[idx + 2]) / 3; };
      const cornerMean = +(((lum(0, 0) + lum(31, 0) + lum(0, 17) + lum(31, 17)) / 4).toFixed(1));
      const centerMean = +(((lum(15, 8) + lum(16, 8) + lum(15, 9) + lum(16, 9)) / 4).toFixed(1));
      const h256 = await dhash256Image(buf);
      const d = imageDimensions(buf);
      const qc = await checkGeneratedImage({ buffer: buf, width: d?.width, height: d?.height }, "16:9");
      sampleHashes.push(h256);
      sampleRgbs.push(rgb32);
      samples.push({
        label,
        jobId: jobId ?? null,
        costUsd,
        wh: d ? `${d.width}x${d.height}` : "?",
        bytes: buf.byteLength,
        cornerMean,
        centerMean,
        ovalFlag: cornerMean < 20 && centerMean > 80,
        qcOk: qc.passed,
      });
    };

    await inspectImg(styleCall.buffer, styleCall.mimeType, styleCall.extension, styleCall.costUsd, styleCall.providerJobId, "bootstrap");

    for (let i = 0; i < samplePrompts.length; i++) {
      const res = await recraftImageProvider.generateImage({
        prompt: samplePrompts[i],
        aspectRatio: "16:9",
        maxCostUsd: 0.04,
        style: { styleId: newStyleId, referenceImageUrls: [], match: "flexible" },
      });
      totalUsd += res.costUsd;
      await supabase.storage.from("videos").upload(`${requestId}/recraft-style-v2/sample-${i + 1}.${res.extension}`, res.buffer, { contentType: res.mimeType, upsert: true });
      await inspectImg(res.buffer, res.mimeType, res.extension, res.costUsd, res.providerJobId, `sample-${i + 1}`);
    }

    let minPairD256 = 256;
    const madPairs: number[] = [];
    for (let a = 0; a < sampleHashes.length; a++) {
      for (let b = a + 1; b < sampleHashes.length; b++) {
        const d = hammingHex(sampleHashes[a], sampleHashes[b]);
        if (d < minPairD256) minPairD256 = d;
        let s = 0;
        for (let q = 0; q < sampleRgbs[a].length; q++) s += Math.abs(sampleRgbs[a][q] - sampleRgbs[b][q]);
        madPairs.push(+(s / sampleRgbs[a].length).toFixed(1));
      }
    }

    const manifest = {
      requestId,
      createdAt: new Date().toISOString(),
      newStyleId,
      refTitle: chosenTitle,
      refDims: `${dims.width}x${dims.height}`,
      refCornerMean: chosenCorner,
      totalUsd: +totalUsd.toFixed(4),
      minPairD256,
      madPairs,
      ovalCount: samples.filter((s) => s.ovalFlag).length,
      qcPassCount: samples.filter((s) => s.qcOk).length,
      samples,
    };
    await supabase.storage.from("videos").upload(manifestPath, Buffer.from(JSON.stringify(manifest, null, 2)), { contentType: "application/json", cacheControl: "0", upsert: true });
    console.log("CERT_STYLE_V2", JSON.stringify(manifest, null, 2));
    console.log(`::notice title=v6-style-v2::${JSON.stringify({ newStyleId, refTitle: chosenTitle, refCornerMean: chosenCorner, totalUsd: manifest.totalUsd, minPairD256, madPairs, ovalCount: manifest.ovalCount, qcPassCount: manifest.qcPassCount }).replace(/[\r\n]+/g, " ").slice(0, 950)}`);
    console.log(`::notice title=v6-style-v2-samples::${JSON.stringify(samples).replace(/[\r\n]+/g, " ").slice(0, 950)}`);
    return;
  }

  const { data: blob, error: dlErr } = await supabase.storage.from("videos").download(CURATION_FILE_PATH(requestId));
  if (dlErr || !blob) throw new Error(`Could not load curation.json: ${dlErr?.message}`);
  const file = parseCurationFile(JSON.parse(await blob.text()), requestId);
  const approvals = activeApprovals(file);
  const candidates = approvals
    .filter((d) => d.contract.kind === "EVIDENCE")
    .map((d) => file.assets.find((a) => a.id === d.assetId))
    .filter((a): a is NonNullable<typeof a> => Boolean(a && ["image/jpeg", "image/png", "image/webp"].includes(a.mime.toLowerCase())));
  if (candidates.length === 0) throw new Error("No approved bitmap EVIDENCE asset found for Recraft style reference.");

  const refAsset =
    candidates.find((a) => /nebula|galaxy|jwst|infrared|cosmos|star|webb|cmb|planck/i.test(`${a.id} ${a.description ?? ""}`)) ??
    candidates[0];

  const imgRes = await fetch(refAsset.mediaUrl, {
    headers: { "User-Agent": "Atomivid/1.0 (documentary style bootstrap; https://atomivid.com)" },
    signal: AbortSignal.timeout(30_000),
  });
  if (!imgRes.ok) throw new Error(`Failed downloading reference image: HTTP ${imgRes.status}`);
  const buf = Buffer.from(await imgRes.arrayBuffer());
  const dims = imageDimensions(buf);
  if (!dims) throw new Error("Reference image header unreadable.");

  const ext = dims.type === "image/png" ? "png" : dims.type === "image/webp" ? "webp" : "jpg";
  const storagePath = `${requestId}/recraft-style/ref-0.${ext}`;
  const { error: upErr } = await supabase.storage
    .from("videos")
    .upload(storagePath, buf, { contentType: dims.type, upsert: true });
  if (upErr) throw new Error(`Failed uploading style reference: ${upErr.message}`);

  const { data: signed, error: signErr } = await supabase.storage.from("videos").createSignedUrl(storagePath, 3600);
  if (signErr || !signed?.signedUrl) throw new Error(`Failed signing style reference: ${signErr?.message}`);

  const result = await recraftImageProvider.generateImage({
    prompt: "Deep cosmos spiral galaxy and luminous nebula in dark space, photorealistic astronomical documentary cinematography, rich depth, natural starlight, strictly zero text, zero labels, zero watermark",
    aspectRatio: "16:9",
    maxCostUsd: 0.04,
    style: { referenceImageUrls: [signed.signedUrl], match: "flexible" },
  });
  if (!result.styleId || !isValidStyleId(result.styleId)) {
    throw new Error(`Recraft completed (job=${result.providerJobId ?? "?"}) without returning a valid style_id; USD ${result.costUsd}.`);
  }
  await persistReelStyleId(supabase, requestId, result.styleId);
  await supabase.storage
    .from("videos")
    .upload(`${requestId}/recraft-style/bootstrap-preview.${result.extension}`, result.buffer, { contentType: result.mimeType, upsert: true })
    .catch(() => undefined);

  console.log(`::notice title=v6-recraft-style::${JSON.stringify({
    requestId,
    alreadySet: false,
    styleId: result.styleId,
    providerJobId: result.providerJobId ?? null,
    costUsd: result.costUsd,
    refAssetId: refAsset.id.slice(0, 60),
    dims: `${dims.width}x${dims.height}`,
  })}`);
}

async function main() {
  const mode = reqEnv("CERT_MODE");
  const supabase = makeSupabase();
  if (mode === "preflight") return modePreflight(supabase);
  if (mode === "start-script") return modeStartScript(supabase);
  if (mode === "inspect-and-confirm") return modeInspectAndConfirm(supabase);
  if (mode === "prepare-curation") return modePrepareCuration(supabase);
  if (mode === "bootstrap-recraft-style") return modeBootstrapRecraftStyle(supabase);
  if (mode === "audit-output") return modeAuditOutput(supabase);
  throw new Error(`Unknown CERT_MODE: ${mode}`);
}

main().catch((err) => {
  const msg = err instanceof Error ? `${err.name}: ${err.message}` : String(err);
  console.log(`::error title=v6-cert-error::${msg.replace(/[\r\n]+/g, " ").replace(/https?:\/\/\S+/g, "[url-redacted]").slice(0, 900)}`);
  console.error("CERT_ERROR:", msg);
  process.exitCode = 1;
});
