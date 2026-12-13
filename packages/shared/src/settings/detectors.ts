import { z } from "zod";

/**
 * `detectors`: the thresholds of the detector registry's system-level detectors (HEART-129), read from the event log
 * on every tick. Defaulted, so a settings file from before the registry still loads.
 */
export const detectorsSection = z
  .object({
    /** At least `minStarts` cards started in the first half of the window, and none merged in the whole window. */
    throughput: z.object({
      windowMinutes: z.number().positive(),
      minStarts: z.number().int().min(1),
    }),
    /** At least `blockedCards` cards of one project blocked within the window. */
    bursts: z.object({
      windowMinutes: z.number().positive(),
      blockedCards: z.number().int().min(2),
    }),
    /** At least `cards` cards blocked within the window after one system event (a release, offline, quota…). */
    sharedCauses: z.object({
      windowMinutes: z.number().positive(),
      cards: z.number().int().min(2),
    }),
    /** A card entering one status `repeats` times, or `connectivityChanges` connectivity changes, within the window. */
    flapping: z.object({
      windowMinutes: z.number().positive(),
      repeats: z.number().int().min(2),
      connectivityChanges: z.number().int().min(2),
    }),
    /**
     * A card blocked or in needs_decision, or an eating (or finished) project with Ready cards and nothing running,
     * for `minutes` with no automatic retry, quota pause or update pending: the project's head is woken (HEART-155).
     * Defaulted on its own, so a settings file with the older section still loads.
     */
    waitingOnHuman: z.object({ minutes: z.number().positive() }).default({ minutes: 15 }),
    /**
     * A role's fixed prompt prefix (HEART-179): its sessions of the last `recentHours` average more than `pct` percent
     * over its sessions of the `days` before. Defaulted on its own, so a settings file with the older section still
     * loads.
     */
    promptGrowth: z
      .object({
        pct: z.number().positive(),
        days: z.number().positive(),
        recentHours: z.number().positive(),
      })
      .default({ pct: 20, days: 7, recentHours: 24 }),
  })
  .default({
    throughput: { windowMinutes: 180, minStarts: 3 },
    bursts: { windowMinutes: 30, blockedCards: 3 },
    sharedCauses: { windowMinutes: 30, cards: 3 },
    flapping: { windowMinutes: 60, repeats: 3, connectivityChanges: 6 },
    waitingOnHuman: { minutes: 15 },
    promptGrowth: { pct: 20, days: 7, recentHours: 24 },
  });
