import { z } from "zod";

const MIN_MINUTES_TO_PROVE = 1;
const DEFAULT_MINUTES_TO_PROVE = 15;
const MAX_MINUTES_TO_PROVE = 1_440;

const MIN_ENDS_BEFORE_PROOF = 0;
const DEFAULT_ENDS_BEFORE_PROOF = 2;
const MAX_ENDS_BEFORE_PROOF = 10;

export const UpdateTrialSchema = z
  .strictObject({
    proveWithinMinutes: z
      .number()
      .int()
      .min(MIN_MINUTES_TO_PROVE)
      .max(MAX_MINUTES_TO_PROVE)
      .default(DEFAULT_MINUTES_TO_PROVE),
    maxEndsBeforeProof: z
      .number()
      .int()
      .min(MIN_ENDS_BEFORE_PROOF)
      .max(MAX_ENDS_BEFORE_PROOF)
      .default(DEFAULT_ENDS_BEFORE_PROOF),
  })
  .readonly();
