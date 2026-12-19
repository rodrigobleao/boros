import { z } from "zod";

/**
 * `ci` (boros#1421): how boros treats CI runs that failed for reasons outside the project (a GitHub 5xx, a lost
 * connection, a lost runner, a platform cancellation). Every field is defaulted, so a settings file from before the
 * section still loads.
 */
export const ciSection = z
  .object({
    /**
     * Reruns of a CI run that failed only for infrastructure reasons before boros stops re-running it and reports it;
     * 0 never reruns. Not applied yet: main's reruns (boros#1449) and the merge phase's (boros#1450) read it.
     */
    infraReruns: z.number().int().min(0).default(3),
  })
  .default({ infraReruns: 3 });
