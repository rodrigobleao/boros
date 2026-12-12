import { z } from "zod";

/**
 * `safety`: the kill switch and each project's circuit breaker (HEART-36): how many consecutive failures open a
 * breaker, and how long it stays open before one card may try (half-open).
 */
export const safetySection = z
  .object({
    breakers: z.object({
      /** Consecutive red CI runs on a project's cards. */
      redCiRuns: z.number().int().min(1),
      /** Consecutive cards blocked because their review rounds ran out. */
      reviewExhaustedCards: z.number().int().min(1),
      /** Consecutive cards blocked for ci_failed, review_exhausted or crash. */
      blockedCards: z.number().int().min(1),
      /** How long an opened breaker waits before one card may start (half-open). */
      coolDownMinutes: z.number().positive(),
      /** The longest cool-down: each failed half-open try doubles it up to this. */
      maxCoolDownMinutes: z.number().positive(),
    }),
  })
  .default({
    breakers: {
      redCiRuns: 3,
      reviewExhaustedCards: 2,
      blockedCards: 3,
      coolDownMinutes: 30,
      maxCoolDownMinutes: 240,
    },
  });
