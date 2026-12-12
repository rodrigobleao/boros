import { z } from "zod";

/**
 * `safety`: the kill switch and each project's circuit breaker (HEART-36): which systemic signal opens a breaker
 * (FIX-248), how long it stays open before one card may try (half-open), and how an open breaker's hold narrows to
 * its failing area once diagnosed (FIX-249).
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
      /**
       * Once an open breaker is diagnosed (FIX-249), a Ready card whose write scope cannot touch the failing area (the
       * failing tests and the failing cards' write scopes) starts; one that can is held. Off: every new card is held.
       */
      scopedHold: z.boolean().default(true),
      /** How long the diagnosis waits before it reads main again: main's CI pending, unread or not run (infrastructure). */
      diagnosisRetryMinutes: z.number().positive().default(10),
    }),
  })
  .default({
    breakers: {
      codeFailureCards: 3,
      sameFailureCards: 2,
      windowMinutes: 60,
      coolDownMinutes: 30,
      maxCoolDownMinutes: 240,
      scopedHold: true,
      diagnosisRetryMinutes: 10,
    },
  });
