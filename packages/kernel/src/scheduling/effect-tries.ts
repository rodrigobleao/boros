import type { Policy } from "../policy/policy.ts";
import { type Instant, InstantSchema } from "../shared/instant.ts";
import { MS_PER_MINUTE, MS_PER_SECOND } from "../shared/units.ts";

/**
 * Each try waits twice as long as the one before: an outage of a few seconds costs a short wait,
 * and a long one is not asked about every minute.
 */
const PAUSE_GROWTH_FACTOR = 2;

const FIRST_PAUSE_OF_SILENT_FORGE_MS = 15 * MS_PER_SECOND;

export function growPause(first: number, longest: number, timesGrown: number): number {
  return Math.min(longest, first * PAUSE_GROWTH_FACTOR ** timesGrown);
}

/**
 * The instant before which an effect that failed is not tried again, after `failures` failures, the
 * last of them at `lastFailureAt`. The pause starts at the first pause of the policy, grows from one
 * try to the next and never passes the longest.
 */
export function nextEffectTryAt(failures: number, lastFailureAt: Instant, policy: Policy): Instant {
  const { firstPauseSeconds, maxPauseSeconds } = policy.effectTries;
  // A first pause of nothing never grows, and after a thousand failures nothing times the growth is no number.
  if (firstPauseSeconds === 0) return lastFailureAt;
  const growths = Math.max(0, failures - 1);
  const pauseSeconds = growPause(firstPauseSeconds, maxPauseSeconds, growths);
  return InstantSchema.parse(lastFailureAt + pauseSeconds * MS_PER_SECOND);
}

export function nextForgeReadAt(silentSince: Instant, now: Instant, policy: Policy): Instant {
  const longestPauseMs = policy.forgeReads.maxPauseSeconds * MS_PER_SECOND;
  const grownPauseMs = Math.max(FIRST_PAUSE_OF_SILENT_FORGE_MS, now - silentSince);
  return InstantSchema.parse(now + Math.min(longestPauseMs, grownPauseMs));
}

export function tellSilentForgeAt(silentSince: Instant, policy: Policy): Instant {
  return InstantSchema.parse(silentSince + policy.forgeReads.tellAfterMinutes * MS_PER_MINUTE);
}
