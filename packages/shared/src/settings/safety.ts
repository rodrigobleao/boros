import { z } from "zod";

/**
 * `safety`: the kill switch and each project's circuit breaker (HEART-36): which systemic signal opens a breaker
 * (FIX-248), and how long it stays open before one card may try (half-open).
 */
export const safetySection = z
  .object({
    breakers: z.object({
      /** Code failures on at least this many distinct cards within the window open the breaker. */
      codeFailureCards: z.number().int().min(1).default(3),
      /** The same failing test on at least this many distinct cards within the window opens the breaker. */
      sameFailureCards: z.number().int().min(2).default(2),
      /** How long a card's code failure counts. */
      windowMinutes: z.number().positive().default(60),
      /** How long an opened breaker waits before one card may start (half-open). */
      coolDownMinutes: z.number().positive(),
      /** The longest cool-down: each failed half-open try doubles it up to this. */
      maxCoolDownMinutes: z.number().positive(),
    }),
  })
  .default({
    breakers: {
      codeFailureCards: 3,
      sameFailureCards: 2,
      windowMinutes: 60,
      coolDownMinutes: 30,
      maxCoolDownMinutes: 240,
    },
  });
