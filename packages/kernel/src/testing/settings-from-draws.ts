import type { Policy } from "../policy/policy.ts";

export function isPlaceMarkedUnder({ quota }: Policy): (place: number) => boolean {
  const placesBetweenMarks = quota.retryMinutes % 4;
  return (place) => placesBetweenMarks > 0 && place % placesBetweenMarks === 0;
}

export function forgeReadsUnder({ quota, revisit }: Policy): Policy["forgeReads"] {
  const placeInRange = (revisit.afterMinutes - 1) / 1_439;
  return {
    maxPauseSeconds: 1 + Math.floor(placeInRange * 3_599),
    tellAfterMinutes: quota.longestHoldMinutes,
  };
}
