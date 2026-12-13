import { z } from "zod";

/**
 * `operator` (HEART-157): limits on what a head or the operator does to the heart itself. Defaulted, so a settings
 * file from before heart actions still loads.
 */
export const operatorSection = z
  .object({
    /** Minutes after a restart_heart before another one is accepted: a restart loop is refused, not repeated. */
    restartMinIntervalMinutes: z.number().min(0).default(60),
  })
  .default({ restartMinIntervalMinutes: 60 });
