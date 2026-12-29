"use client";

import { QualityProfileSelector } from "@/components/video/QualityProfileSelector";
import type { QualityProfileId } from "@/lib/video/quality-profiles";

/**
 * Thin Reels wrapper over the unified QualityProfileSelector.
 * Preserves the `reel_production_profile` form field name for NewVideoForm.
 */
export function ReelProfilePicker({
  durationSeconds,
  initialProfile = "motion_studio",
  onProfileChange,
}: {
  durationSeconds: number;
  initialProfile?: QualityProfileId;
  onProfileChange?: (profile: QualityProfileId) => void;
}) {
  return (
    <QualityProfileSelector
      product="reels"
      durationSeconds={durationSeconds}
      initialProfile={initialProfile}
      fieldName="reel_production_profile"
      onProfileChange={onProfileChange}
    />
  );
}
