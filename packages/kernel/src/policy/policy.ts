import { z } from "zod";

const MIN_ATTEMPTS_PER_STEP = 1;

/**
 * Two rounds of repair capture most of the gain there is to get. After that, something has to
 * change, which is the job of the resolution ladder and not of one more attempt.
 */
const DEFAULT_ATTEMPTS_PER_STEP = 2;

/** Above this a step is not being repaired, it is being rewritten by trial. */
const MAX_ATTEMPTS_PER_STEP = 5;

const MIN_CONCURRENT_STREAMS = 1;
const DEFAULT_CONCURRENT_STREAMS = 2;

/** One control process on one node. More than this waits for remote runners. */
const MAX_CONCURRENT_STREAMS = 16;

/**
 * What the owner may tune without programming. Every value has a declared range, and boros stays
 * correct for any value inside it.
 */
export const PolicySchema = z
  .object({
    maxAttemptsPerStep: z
      .number()
      .int()
      .min(MIN_ATTEMPTS_PER_STEP)
      .max(MAX_ATTEMPTS_PER_STEP)
      .default(DEFAULT_ATTEMPTS_PER_STEP),
    maxConcurrentStreams: z
      .number()
      .int()
      .min(MIN_CONCURRENT_STREAMS)
      .max(MAX_CONCURRENT_STREAMS)
      .default(DEFAULT_CONCURRENT_STREAMS),
  })
  .readonly();
export type Policy = z.infer<typeof PolicySchema>;

export const DEFAULT_POLICY: Policy = PolicySchema.parse({});
