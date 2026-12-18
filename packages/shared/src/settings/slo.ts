import { z } from "zod";
import { ratio } from "./fields";

/**
 * `slo` (boros#372): boros's own service level objectives, each measured over a rolling window. Each `target` is the
 * share of good outcomes asked for (0..1); the rest is the SLO's error budget. Every field is defaulted, so a settings
 * file from before the SLOs still loads.
 */
export const sloSection = z
  .object({
    /** Days of the rolling window every SLO is measured over. */
    windowDays: z.number().int().positive().default(7),
    /**
     * Hours of the short window (boros#1375): the error budget policy holds features only while an SLO is burned over
     * windowDays and still burning over this window, so an SLO that is under target again stops holding them.
     */
    shortWindowHours: z.number().positive().default(24),
    /**
     * Outcomes the short window needs to be judged against the target: with fewer, any bad outcome in it counts as
     * burning and none as not burning.
     */
    shortWindowMinOutcomes: z.number().int().positive().default(10),
    /**
     * Feature cards that may run at once while the error budget burns (boros#1399): a feature yields its slot to a
     * startable fix, perf or chore card, and with none left, up to this many features run, so boros is never idle.
     */
    burnFeatureSlots: z.number().int().positive().default(1),
    /** (1) No approval or user decision is lost. */
    decisions: z.object({ target: ratio.default(1) }).default({ target: 1 }),
    /** (2) While idle, the running heart is at most maxLagMinutes behind the newest release (ADR 0042). */
    release: z
      .object({ target: ratio.default(0.99), maxLagMinutes: z.number().positive().default(60) })
      .default({ target: 0.99, maxLagMinutes: 60 }),
    /**
     * (3) The board is at most maxStaleSeconds behind GitHub. The default is three `github.reconcileSeconds` (60)
     * intervals: listings land 60-65 s apart (the tick runs every 5 s), so one interval would burn the 99% target.
     */
    board: z
      .object({ target: ratio.default(0.99), maxStaleSeconds: z.number().positive().default(180) })
      .default({ target: 0.99, maxStaleSeconds: 180 }),
    /** (4) No Ready card waits more than maxWaitMinutes with quota available while boros eats. */
    ready: z
      .object({ target: ratio.default(0.95), maxWaitMinutes: z.number().positive().default(2) })
      .default({ target: 0.95, maxWaitMinutes: 2 }),
    /** (5) A blocked card gets a remedy (it leaves blocked, or the ladder asks the user, FIX-61) within remedyMinutes. */
    blocked: z
      .object({ target: ratio.default(0.95), remedyMinutes: z.number().positive().default(15) })
      .default({ target: 0.95, remedyMinutes: 15 }),
  })
  .default({
    windowDays: 7,
    shortWindowHours: 24,
    shortWindowMinOutcomes: 10,
    burnFeatureSlots: 1,
    decisions: { target: 1 },
    release: { target: 0.99, maxLagMinutes: 60 },
    board: { target: 0.99, maxStaleSeconds: 180 },
    ready: { target: 0.95, maxWaitMinutes: 2 },
    blocked: { target: 0.95, remedyMinutes: 15 },
  });
