import { z } from "zod";

/**
 * `sweep`: the sweep ledger (HEART-108). Which of a fang's findings are small enough (documentation drift, cleanups)
 * to be recorded in the ledger instead of becoming cards. A bug, or a finding that blocks anything, is always a card.
 * Defaulted, so an older settings file without the section still loads.
 */
export const sweepSection = z
  .object({
    /** Off: every finding becomes a card, as before the ledger. */
    enabled: z.boolean(),
    /** Repository-relative globs of documentation: a finding there that is not a bug is swept by rule. */
    docPatterns: z.array(z.string().trim().min(1)),
    /** Ask the judge about a finding no rule settles; without it, such a finding becomes a card. */
    judge: z.boolean(),
    /** At this many open items in a project's ledger, new findings become cards again until it is swept. */
    maxOpenItems: z.number().int().min(1),
    /** A finding's detail longer than this is not small: it becomes a card even when reported as a cleanup. */
    maxDetailChars: z.number().int().min(1).max(2_000),
    /**
     * Sweep cards (HEART-125): an area with this many open items gets a sweep card (an area is a repository's folder,
     * two levels deep). Defaulted, so a settings file from before sweep cards still loads.
     */
    cardMinItems: z.number().int().min(1).default(8),
    /** An area whose oldest open item is this many days old gets a sweep card, however few items it has. */
    cardMaxAgeDays: z.number().min(0).default(3),
    /** The most items one sweep card takes. */
    cardMaxItems: z.number().int().min(1).default(10),
    /** An item that failed this many sweeps goes to the judge: try again, promote it to a card, or drop it. */
    judgeAfterFailures: z.number().int().min(1).default(2),
    /**
     * Sweep cards a project gets per day at most (ADR 0115, upkeep): one card covers every area due, so the upkeep
     * costs one card a day, not one per area.
     */
    cardsPerDay: z.number().int().min(1).default(1),
  })
  .default({
    enabled: true,
    docPatterns: ["**/*.md", "**/*.mdx", "docs/**"],
    judge: true,
    maxOpenItems: 50,
    maxDetailChars: 800,
    cardMinItems: 8,
    cardMaxAgeDays: 3,
    cardMaxItems: 10,
    judgeAfterFailures: 2,
    cardsPerDay: 1,
  });
