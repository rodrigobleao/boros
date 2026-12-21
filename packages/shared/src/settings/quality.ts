import { z } from "zod";
import { Risk } from "./common";

/** `quality`: review rounds, failure limits and the policy for protected paths. */
export const qualitySection = z.object({
  /**
   * Review rounds whose fix the card's fang makes (ADR 0107): the fixes after them run on the rescue role's model.
   * Rounds go on past it while each round lowers the open blocking findings.
   */
  maxReviewRounds: z.number().int().min(1),
  /**
   * The absolute bound on a card run's review rounds (ADR 0107, ADR 0116), whatever their progress: at it the card is
   * split like a card whose rounds stalled, or, when it cannot be split, gets one final clean round. The card's token
   * budget bounds the rounds too.
   */
  reviewRoundCap: z.number().int().min(1).max(50).default(5),
  cardFailureLimit: z.number().int().min(1),
  loopDetection: z.number().int().min(2),
  /**
   * Listing high prevents automatic grants of protected paths. Only an irreversible step waits for merge
   * approval, regardless of this list (ADR 0113).
   */
  approvalRisks: z.array(Risk),
  /**
   * How many days a test that failed and then passed on the same commit stays quarantined (FIX-139): a CI failure of
   * only quarantined tests re-runs once and never blocks a card. After it, the test counts again.
   */
  flakyQuarantineDays: z.number().min(0),
  /**
   * Risks whose pull request's first review has two reviewers of different model families (boros#1522): each reviews
   * the whole diff, and their findings reach the fang as one list. Other risks, and every later round, have one.
   */
  dualReviewRisks: z.array(Risk).default(["medium", "high"]),
});
