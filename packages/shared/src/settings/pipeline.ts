import { z } from "zod";

/** The default waits, in minutes, before each repeated round of a card phase loop with no state change. */
const LOOP_BACKOFF = [1, 2, 4, 8];

/** The default rounds a card phase loop may run with no state change before the card blocks. */
const LOOP_LIMIT = 6;

/**
 * `pipeline` (boros#1425): how the card runner treats a phase loop (merge and CI, fix and review) that repeats with no
 * new commit, no new CI run and no new review result. Every field is defaulted, so a settings file from before the
 * section still loads.
 */
export const pipelineSection = z
  .object({
    /**
     * Minutes to wait before each repeated round with no state change: the first repeat waits the first entry, the
     * next the second, and so on; past the end the last entry repeats.
     */
    loopBackoff: z.array(z.number().positive()).min(1).default(LOOP_BACKOFF),
    /** Rounds a loop may run with no state change; the next round blocks the card with cause no_progress_loop. */
    loopLimit: z.number().int().min(2).default(LOOP_LIMIT),
  })
  .default({ loopBackoff: LOOP_BACKOFF, loopLimit: LOOP_LIMIT });
