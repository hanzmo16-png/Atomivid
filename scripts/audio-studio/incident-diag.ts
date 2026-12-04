/**
 * Diagnóstico de SOLO LECTURA de un episodio de Audio Podcast Studio bloqueado en «reserva de recursos verificada».
 * - Lee el proyecto de Storage y calcula el manifiesto exactamente como `renderProject` (mismas claves de caché).
 * - Lee el estado de suministro, el ledger y las autorizaciones del episodio.
 * - Ensaya `pi_reserve_audio_supply` dentro de una transacción que SIEMPRE se revierte: muestra el motivo real del
 *   rechazo sin reservar, sin sintetizar y sin escribir nada. USD 0.
 * El log de Actions es público: solo imprime estados, motivos, conteos y booleanos (nunca guion, importes ni claves).
 * Uso: npx tsx scripts/audio-studio/incident-diag.ts <ownerId> <projectId>
 */
import { createClient } from "@supabase/supabase-js";
import { Client } from "pg";
import { AUDIO_STUDIO_BUCKET, assertBlobPath, projectDir, storageStore } from "../../src/lib/audio-studio/store";
import { audioContract, audioCreditUnits, audioDemand, explainAudioRefusal, refreshAudioReservationSupply } from "../../src/lib/audio-studio/paid-supply-port";
import { insufficientCreditsMessage } from "../../src/lib/audio-studio/paid-supply-adapter";
import { isUuid, modelRate, scriptLines, voicePreset } from "../../src/lib/audio-studio/model";
import { segmentKey, settingsFor, voiceAvailability } from "../../src/lib/audio-studio/voice";
import { resolveConnection } from "../lib/supabase-db";

const out = (k: string, v: unknown) => console.log(`DIAG ${k} ${typeof v === "string" ? v : JSON.stringify(v)}`);

async function main() {
  const [ownerId, projectId] = process.argv.slice(2);
  if (!isUuid(ownerId ?? "") || !isUuid(projectId ?? "")) throw Error("identificadores inválidos");
  const service = createClient(process.env.SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!, { auth: { persistSession: false } });
  const store = storageStore(service.storage.from(AUDIO_STUDIO_BUCKET) as never);
  const p = await store.get(ownerId, projectId);
  if (!p) { out("project", "NOT_FOUND"); return; }
  const a = p.generation.authorization;
  out("project", { revision: p.revision, status: p.status, gen: p.generation.status, kind: p.generation.kind, model: p.ttsModel, language: p.language,
    voiceCount: p.voiceCount, voices: p.voices.map(v => ({ id: v, label: voicePreset(v)?.label ?? null, lang: voicePreset(v)?.language ?? null })),
    budgetWithin6: p.budgetUsd <= 6, spentZero: p.spentUsd === 0, calls: p.generation.providerCalls, chars: p.generation.charsSynthesized,
    hasResult: !!p.result, error: p.generation.error ?? null, progress: p.generation.progress ?? null });
  out("authorization", a ? { revisionMatches: a.revision === p.revision, modelMatches: a.model === p.ttsModel, usdWithinBudget: a.usd <= p.budgetUsd, usdPositive: a.usd > 0, spentBeforeZero: a.spentBefore === 0 } : null);

  const voice = voiceAvailability(process.env, m => modelRate(m).rate);
  if (!voice.ok) { out("voice", { ok: false, reason: voice.reason }); return; }
  try { await voice.voice.validate?.(p); out("voiceValidate", "OK"); } catch (e) { out("voiceValidate", (e as Error).message); }
  const provider = voice.voice.provider(p.ttsModel);
  const settings = { ...settingsFor(p.ttsModel), ...(p.language === "en" ? { language: "en" } : {}) };
  const lines = scriptLines(p.script, p.voiceCount);
  const dir = projectDir(ownerId, projectId);
  const missing = new Map<string, ReturnType<typeof audioDemand>>(); let cached = 0, unmapped = 0;
  for (const line of lines) {
    const vid = voice.voice.voiceIdFor(p.voices[line.voice]);
    if (!vid) { unmapped++; continue; }
    const key = segmentKey(provider.name, p.ttsModel, vid, line.text, settings);
    if (await store.hasBlob(assertBlobPath(`${dir}/tts/${key}.mp3`, ownerId, projectId))) cached++;
    else if (!missing.has(key)) missing.set(key, audioDemand(p, key, audioCreditUnits(p.ttsModel, line.text.length), provider.usdFor(line.text.length)));
  }
  const demands = [...missing.values()];
  const total = demands.reduce((n, d) => n + d.usd, 0), chars = demands.reduce((n, d) => n + d.characters, 0);
  out("segments", { lines: lines.length, cached, missingUnique: demands.length, unmapped, totalWithinAuth: a ? total <= a.usd + 1e-9 : null, totalWithin6: total <= 6, chars });

  // Igual que el worker: refresca la lectura de saldo si está vencida (GET gratuito; registra la lectura como el monitor).
  await refreshAudioReservationSupply(service);
  const c = audioContract(p);
  const conn = resolveConnection(); if (!conn) throw Error("sin conexión a la base");
  const db = new Client({ connectionString: conn.connectionString, ssl: { rejectUnauthorized: false } });
  await db.connect();
  try {
    const q = async (sql: string, args: unknown[] = []) => (await db.query(sql, args)).rows;
    const st = (await q("select public.pi_supply_state('elevenlabs') s"))[0].s;
    out("supplyState", { level: st?.level, reason: st?.reason, freeCoversJob: st?.free == null ? null : Number(st.free) >= chars, observedAt: st?.observedAt ?? st?.observed_at ?? null });
    const pol = await q("select provider, enabled, daily_cap_usd>0 daily, monthly_cap_usd>0 monthly, unit, timezone, length(trim(coalesce(evidence,'')))>0 evidence from public.pi_supply_policies where provider in ('__global__','elevenlabs') order by provider");
    out("policies", pol);
    const head = await q(`select (select daily_cap_usd from public.pi_supply_policies where provider='elevenlabs') - public.pi_supply_spend('elevenlabs', date_trunc('day', now())) >= $1::numeric el_day,
      (select monthly_cap_usd from public.pi_supply_policies where provider='elevenlabs') - public.pi_supply_spend('elevenlabs', date_trunc('month', now())) >= $1::numeric el_month,
      (select daily_cap_usd from public.pi_supply_policies where provider='__global__') - public.pi_supply_spend(null, date_trunc('day', now())) >= $1::numeric g_day,
      (select monthly_cap_usd from public.pi_supply_policies where provider='__global__') - public.pi_supply_spend(null, date_trunc('month', now())) >= $1::numeric g_month`, [total]);
    out("headroomForJob", head[0]);
    out("ledgerByStatus", await q("select status, count(*)::int n, bool_and(supply_reconciled) reconciled from public.pi_paid_operations where project_id=$1 group by status order by status", [c.root]));
    out("authorizations", await q("select attempt, status, auth_ref=$2 same_ref from public.pi_audio_supply_authorizations where project_key=$1 order by attempt", [c.root, c.ref]));
    out("jobReservations", await q("select render_attempt, provider, status from public.pi_supply_job_reservations where project_id=$1 order by render_attempt", [c.root]));
    out("snapshots", await q(`select unit, available is not null has_available, available>=$1 covers_job, reliability, health, status, checked_at,
      now()-checked_at age from public.pi_capacity_snapshots where provider='elevenlabs' order by checked_at desc limit 5`, [chars]));
    out("unknownAlerts", await q(`select payload->>'reason' reason, payload->>'rateLimitUntil' until, created_at from public.pi_supply_alerts
      where provider='elevenlabs' and level='UNKNOWN' order by created_at desc limit 5`));
    // Lectura gratuita del endpoint que usa el monitor (solo código HTTP y forma; nunca la clave ni cifras).
    try {
      const r = await fetch("https://api.elevenlabs.io/v1/user/subscription", { headers: { "xi-api-key": process.env.ELEVENLABS_API_KEY ?? "" }, signal: AbortSignal.timeout(10000) });
      const j = r.ok ? await r.json() as Record<string, unknown> : {};
      const lim = Number(j.character_limit), cnt = Number(j.character_count);
      const detail = r.ok ? null : (await r.text()).replace(/[A-Za-z0-9_-]{24,}/g, "…").slice(0, 300);
      out("subscriptionProbe", { http: r.status, hasLimit: Number.isFinite(lim), hasCount: Number.isFinite(cnt), includedCoversJob: Number.isFinite(lim) && Number.isFinite(cnt) ? lim - cnt >= chars : null,
        includedRemaining: Number.isFinite(lim) && Number.isFinite(cnt) ? lim - cnt : null, limit: Number.isFinite(lim) ? lim : null,
        resetAt: j.next_character_count_reset_unix ? new Date(Number(j.next_character_count_reset_unix) * 1000).toISOString() : null,
        maxCharacterLimitExtension: j.max_character_limit_extension ?? null, maxCreditLimitExtension: j.max_credit_limit_extension ?? null,
        keys: Object.keys(j).sort(),
        tier: j.tier ?? null, status: j.status ?? null, canExtend: j.can_extend_character_limit ?? null, usageBased: j.allowed_to_extend_character_limit ?? null, detail });
    } catch (e) { out("subscriptionProbe", { error: (e as Error).message }); }
    try {
      const r = await fetch("https://api.elevenlabs.io/v1/voices/nPczCjzI2devNBz1zQrb", { headers: { "xi-api-key": process.env.ELEVENLABS_API_KEY ?? "" }, signal: AbortSignal.timeout(10000) });
      const j = r.ok ? await r.json() as Record<string, unknown> : {};
      out("voiceProbeBrian", { http: r.status, name: j.name ?? null, category: j.category ?? null });
    } catch (e) { out("voiceProbeBrian", { error: (e as Error).message }); }
    try {
      const r = await fetch("https://api.elevenlabs.io/v1/models", { headers: { "xi-api-key": process.env.ELEVENLABS_API_KEY ?? "" }, signal: AbortSignal.timeout(10000) });
      const j = r.ok ? await r.json() as { model_id: string; model_rates?: Record<string, unknown>; can_do_text_to_speech?: boolean; languages?: { language_id: string }[] }[] : [];
      out("modelRates", { http: r.status, models: j.filter(m => /multilingual_v2|turbo|flash|v3|v4/.test(m.model_id)).map(m => ({ id: m.model_id, rates: m.model_rates ?? null, tts: m.can_do_text_to_speech ?? null, es: m.languages?.some(l => l.language_id === "es") ?? null })) });
    } catch (e) { out("modelRates", { error: (e as Error).message }); }
    try {
      const r = await fetch("https://api.elevenlabs.io/v1/voices/CeFSZuaHs4SxcBxb9nCr", { headers: { "xi-api-key": process.env.ELEVENLABS_API_KEY ?? "" }, signal: AbortSignal.timeout(10000) });
      const j = r.ok ? await r.json() as Record<string, unknown> : {};
      out("voiceProbeDuroHans", { http: r.status, name: j.name ?? null, category: j.category ?? null, hqModels: j.high_quality_base_model_ids ?? null });
    } catch (e) { out("voiceProbeDuroHans", { error: (e as Error).message }); }
    out("activeAuthByModel", await q(`select facts->>'model' model, status, count(*)::int n from public.pi_audio_supply_authorizations group by 1,2 order by 1,2`));
    out("audioLedgerOpenByModel", await q(`select model, status, count(*)::int n from public.pi_paid_operations where project_id like 'audio:%' and status not in ('COMMITTED','RELEASED') group by 1,2 order by 1,2`));
    // Ensayo exacto de la reserva: transacción revertida, nada persiste.
    await db.query("begin");
    try {
      const r = await q("select public.pi_reserve_audio_supply($1,$2::jsonb,$3::jsonb,$4::jsonb) r", [c.ref, JSON.stringify(c.facts), JSON.stringify(demands),
        JSON.stringify({ spentUsd: p.spentUsd, calls: p.generation.providerCalls, characters: p.generation.charsSynthesized })]);
      out("reserveDryRun", r[0].r);
      if (r[0].r?.reserved !== true && r[0].r?.reason === "audio supply unavailable") {
        const why = await explainAudioRefusal(service, chars);
        out("customerMessage", why ? insufficientCreditsMessage(p.ttsModel === "eleven_multilingual_v2") : "GENERIC");
        if (p.ttsModel === "eleven_multilingual_v2") out("turboCreditsWouldBe", { units: lines.reduce((n, l) => n + audioCreditUnits("eleven_v4_turbo", l.text.length), 0) });
      }
    } catch (e) { out("reserveDryRun", { error: (e as Error).message, detail: (e as { detail?: string }).detail ?? null }); }
    finally { await db.query("rollback"); }
  } finally { await db.end(); }
}

main().catch(e => { console.log("DIAG ERROR", e instanceof Error ? e.message : String(e)); process.exit(1); });
