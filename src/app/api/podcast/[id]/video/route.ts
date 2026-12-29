import { NextResponse } from "next/server";
import { createServiceClient } from "@/lib/supabase/service";
import { podcastUser } from "@/lib/podcast/auth";
import { loadOwnedEpisode } from "@/lib/podcast/server";
import { cancelScheduledProduction, requestPodcastVideo, validatePodcastVideoRequest, type ProductionOptions } from "@/lib/podcast/video-jobs";
import { episodeSpend, pendingNarration, readRunBudget } from "@/lib/podcast/pilot-server";
import { narrationCapUsd } from "@/lib/podcast/pilot";
import { ensurePodcastSpendAuthorization } from "@/lib/podcast/spend-authorization-open";

/**
 * Owner-only production (narration if needed, then the editor render) in the background, within the episode's total
 * budget (historical spend + pending cost), its own limit of new spend for this run, and an optional one-shot scheduled
 * start. Body: { budgetUsd?, runBudgetUsd?, scheduleAt?, cancel? }.
 */
export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const user = await podcastUser();
  if ("error" in user) return NextResponse.json({ error: user.error }, { status: user.status });
  const body = (await request.json().catch(() => ({}))) as {
    budgetUsd?: unknown; runBudgetUsd?: unknown; scheduleAt?: unknown; cancel?: unknown;
    qualityProfile?: unknown; quality_profile?: unknown; production_quality_profile?: unknown;
    presenterMinutes?: unknown; presenter_minutes?: unknown;
  };
  const service = createServiceClient();
  const episode = await loadOwnedEpisode(service, user.id, id);
  if (!episode) return NextResponse.json({ error: "Episodio no encontrado." }, { status: 404 });
  if (body.cancel === true) {
    const out = await cancelScheduledProduction(service, episode);
    return "error" in out ? NextResponse.json({ error: out.error }, { status: out.status }) : NextResponse.json(out);
  }
  const budgetUsd = body.budgetUsd === undefined || body.budgetUsd === null || body.budgetUsd === "" ? undefined : Number(body.budgetUsd);
  if (budgetUsd !== undefined && !Number.isFinite(budgetUsd)) return NextResponse.json({ error: "El presupuesto no es un número válido." }, { status: 400 });
  const runBudgetUsd = body.runBudgetUsd === undefined || body.runBudgetUsd === null || body.runBudgetUsd === "" ? null : Number(body.runBudgetUsd);
  if (runBudgetUsd !== null && !Number.isFinite(runBudgetUsd)) return NextResponse.json({ error: "El límite por ejecución no es un número válido." }, { status: 400 });
  const scheduleAt = typeof body.scheduleAt === "string" && body.scheduleAt ? body.scheduleAt : null;
  const qualityProfile = body.qualityProfile ?? body.quality_profile ?? body.production_quality_profile;
  const presenterMinutes = body.presenterMinutes ?? body.presenter_minutes;
  const spend = await episodeSpend(service, episode.id);
  const pending = await pendingNarration(service, episode);
  const runBudgetColumn = (await readRunBudget(service, episode.id)).available;
  const options: ProductionOptions = {
    ...(budgetUsd === undefined ? {} : { budgetUsd }), scheduleAt, spentUsd: spend?.spentUsd ?? null, uncertainCharges: spend?.uncertain ?? 0,
    pendingUsd: pending.usd, pendingChunks: pending.chunks, runBudgetUsd, runBudgetColumn,
    ...(qualityProfile !== undefined ? { qualityProfile } : {}),
    ...(presenterMinutes !== undefined ? { presenterMinutes } : {}),
  };
  // Audit F1 (#200): every pure refusal (budget 402, run limit 402, producing/uncertain 409, attempts 429, schedule 400)
  // happens BEFORE the immutable spend authorization is opened, so a refused request never fixes its cap.
  const check = validatePodcastVideoRequest(episode, options);
  if (check.ok !== true) return NextResponse.json({ error: check.error }, { status: check.status });
  // PR #198: record the owner's approval (run limit ∧ what is left of the total budget) BEFORE dispatch, so the
  // worker's pi_submit_with_supply finds it. Only when there is something to pay; the DB keeps the final word.
  if (pending.usd > 0) {
    const total = budgetUsd ?? (episode.budget_usd == null ? null : Number(episode.budget_usd));
    const approved = narrationCapUsd(runBudgetUsd, total, spend?.spentUsd ?? 0) ?? pending.usd;
    const episodeCapUsd = total != null ? Math.max(0, total - (spend?.spentUsd ?? 0)) : approved;
    const authz = await ensurePodcastSpendAuthorization(service, episode.id, episodeCapUsd, `app:production:${user.id}:${new Date().toISOString()}`, { neededUsd: approved });
    if (!authz.ok) return NextResponse.json({ error: authz.error }, { status: authz.status });
  }
  const out = await requestPodcastVideo(service, episode, options);
  return "error" in out ? NextResponse.json({ error: out.error }, { status: out.status }) : NextResponse.json(out, { status: 202 });
}
