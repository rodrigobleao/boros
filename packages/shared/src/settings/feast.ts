import { z } from "zod";
import { ratio } from "./fields";

/** `feast`: how eating projects share the quota and when work pauses for it. */
export const feastSection = z.object({
  stopAtUsage: ratio,
  autoResume: z.boolean(),
  /** While work is paused for quota, how often the heart tries again in case the provider reset it early. */
  quotaRetryMinutes: z.number().positive(),
  /**
   * A quota refusal whose reset clock time passed less than this many minutes ago is read as resetting now, so the work
   * tries again shortly instead of waiting for the same clock time tomorrow (FIX-253).
   */
  quotaResetGraceMinutes: z.number().min(0).default(15),
  /**
   * A runtime's quota reading older than this is read again by its read-only reader (ADR 0055) while work runs on it,
   * and before a card or a review starts on it (boros#1300).
   */
  quotaReadMaxAgeMinutes: z.number().positive().default(5),
  /** A read-only quota read that has not answered after this many seconds is abandoned; the reading stays as it was. */
  quotaReadTimeoutSeconds: z.number().positive().default(30),
  /** project slug -> share (0..100). Normalized to sum 100 among active eats. */
  shares: z.record(z.string(), z.number().min(0).max(100)),
  /**
   * Eat-locked project slugs (FIX-232): nothing turns their eat on (eat, operator, Feast, Always Feasting, the quota
   * auto-resume) until the user removes the slug from this list.
   */
  eatLocked: z.array(z.string()).default([]),
});
