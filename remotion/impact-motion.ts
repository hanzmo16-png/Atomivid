// Camera only: no retiming of narration, footage, typography or captions.
export function impactMotion(impact: number | undefined, progress: number, seconds: number, video: boolean) {
  const t = Math.max(0, Math.min(1, progress));
  if (impact === undefined || impact === 2) return { medium: t, wide: 1 };
  // Do not compound live camera motion. Leave breathing shots still.
  if (impact === 1 || video || seconds < 1.5) return { medium: 0, wide: 1 };
  // Land before the cut to leave the eye a stable reading interval.
  const u = Math.min(1, t / 0.82);
  const ease = u * u * (3 - 2 * u);
  return { medium: u, wide: 1 + Math.min(0.035, seconds * 0.006) * ease };
}
