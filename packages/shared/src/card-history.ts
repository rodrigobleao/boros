import { z } from "zod";
import { Card } from "./domain";

/**
 * How an attempt at a card turned out, coarsely: `returned` went back to Ready or the backlog, `ended` is over but
 * nothing recorded says how.
 */
export const ATTEMPT_OUTCOMES = ["running", "done", "blocked", "cancelled", "returned", "ended"] as const;
export const AttemptOutcome = z.enum(ATTEMPT_OUTCOMES);
export type AttemptOutcome = z.infer<typeof AttemptOutcome>;

export const HistoryAttempt = z.object({
  startedAt: z.iso.datetime(),
  /** Null while it runs, or when nothing recorded when it ended. */
  endedAt: z.iso.datetime().nullable(),
  outcome: AttemptOutcome,
  /** The last reason boros stopped it, secrets masked; null when there is none. */
  reason: z.string().nullable(),
  /** The fang sessions that started in it. */
  sessions: z.array(z.string().min(1)),
});
export type HistoryAttempt = z.infer<typeof HistoryAttempt>;

export const CardHistory = z.object({
  project: z.string(),
  card: Card.shape.id,
  /** Whether any fang or chew session ever worked on the card. */
  hasRun: z.boolean(),
  /** Newest first. */
  attempts: z
    .array(HistoryAttempt)
    .refine(
      (all) =>
        all.every((a, i) => i === 0 || Date.parse(a.startedAt) <= Date.parse(all[i - 1]?.startedAt ?? "")),
      "attempts must be newest first",
    ),
});
export type CardHistory = z.infer<typeof CardHistory>;
