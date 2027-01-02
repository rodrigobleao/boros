import { z } from "zod";

const MIN_OUTSIDE_TRIES = 0;
const DEFAULT_OUTSIDE_TRIES = 4;
const MAX_OUTSIDE_TRIES = 10;

const MIN_WAIT_MINUTES = 1;
const DEFAULT_FIRST_WAIT_MINUTES = 10;
const DEFAULT_MAX_WAIT_MINUTES = 240;
const MAX_WAIT_MINUTES = 1_440;

export const OutsideTriesSchema = z
  .strictObject({
    times: z.number().int().min(MIN_OUTSIDE_TRIES).max(MAX_OUTSIDE_TRIES).default(DEFAULT_OUTSIDE_TRIES),
    firstWaitMinutes: z
      .number()
      .int()
      .min(MIN_WAIT_MINUTES)
      .max(MAX_WAIT_MINUTES)
      .default(DEFAULT_FIRST_WAIT_MINUTES),
    maxWaitMinutes: z
      .number()
      .int()
      .min(MIN_WAIT_MINUTES)
      .max(MAX_WAIT_MINUTES)
      .default(DEFAULT_MAX_WAIT_MINUTES),
  })
  .refine((tries) => tries.maxWaitMinutes >= tries.firstWaitMinutes, {
    message: "The longest wait between the tries of a cause outside cannot be shorter than the first.",
    path: ["maxWaitMinutes"],
  })
  .readonly();
