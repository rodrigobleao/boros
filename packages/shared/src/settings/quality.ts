import { z } from "zod";
import { Risk } from "./common";

/** `quality`: review rounds, failure limits and which risks wait for the user's approval. */
export const qualitySection = z.object({
  maxReviewRounds: z.number().int().min(1),
  cardFailureLimit: z.number().int().min(1),
  loopDetection: z.number().int().min(2),
  approvalRisks: z.array(Risk),
  /**
   * How many days a test that failed and then passed on the same commit stays quarantined (FIX-139): a CI failure of
   * only quarantined tests re-runs once and never blocks a card. After it, the test counts again.
   */
  flakyQuarantineDays: z.number().min(0),
});
