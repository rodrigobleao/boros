import { z } from "zod";

const MIN_PROPOSALS_PER_DAY = 1;

/** One small change is what a person reads in a morning, and what the trunk takes without a clash. */
const DEFAULT_PROPOSALS_PER_DAY = 1;

/** More requests than this in a day is boros working for itself and no longer for its project. */
const MAX_PROPOSALS_PER_DAY = 6;

const MIN_OWN_STREAMS_OPEN = 1;

/** A change that boros asked for is judged by what is measured after it, so one is under way at a time. */
const DEFAULT_OWN_STREAMS_OPEN = 1;

/** Past this the changes that boros asked for clash with each other more than they improve anything. */
const MAX_OWN_STREAMS_OPEN = 4;

/**
 * How much boros may ask of a project by itself. It is bounded by counting, and by nothing else:
 * `perDay` is the most requests it makes in any 24 hours, and `open` is how many of them may have
 * work ahead at once. While that many are neither in the trunk nor parked, it proposes nothing.
 */
export const ImproveSchema = z
  .strictObject({
    perDay: z
      .number()
      .int()
      .min(MIN_PROPOSALS_PER_DAY)
      .max(MAX_PROPOSALS_PER_DAY)
      .default(DEFAULT_PROPOSALS_PER_DAY),
    open: z
      .number()
      .int()
      .min(MIN_OWN_STREAMS_OPEN)
      .max(MAX_OWN_STREAMS_OPEN)
      .default(DEFAULT_OWN_STREAMS_OPEN),
  })
  .readonly();
export type Improve = z.infer<typeof ImproveSchema>;
