import { z } from "zod";
import { time } from "./fields";

/**
 * `release`: boros's own releases (ADR 0042, numbering ADR 0061, batching ADR 0078): a daily release, a patch release
 * batched from main's own fix, perf or heart commits (at once after a rescue, a critical card or an update/recovery
 * change), and the promotion of a proven daily to the next stable release.
 */
export const releaseSection = z.object({
  /** When the daily release is cut (local HH:MM), if releasable commits exist. */
  dailyAt: time,
  /** How long the heart must run a daily release healthy before it becomes the next stable release (hours). */
  stableAfterHours: z
    .number()
    .min(1)
    .max(24 * 60),
  /**
   * How long a due patch release collects merges before it goes out once for all of them (minutes; 0: at once).
   * A rescue, a critical card or a change to the update or recovery code never waits for it (ADR 0078).
   */
  patchBatchMinutes: z
    .number()
    .min(0)
    .max(24 * 60)
    .default(60),
  /**
   * How long one step of a release (a git or GitHub call, the wait for the merge lock) may take before the release
   * is abandoned and tried again on the next tick (FIX-246).
   */
  stepTimeoutMinutes: z
    .number()
    .min(1)
    .max(24 * 60)
    .default(20),
});
