import { z } from "zod";
import { HOURS_PER_DAY, MINUTES_PER_HOUR, SECONDS_PER_MINUTE } from "../shared/units.ts";

const MIN_LONGEST_PAUSE_SECONDS = 1;
const DEFAULT_LONGEST_PAUSE_SECONDS = 300;
const MAX_LONGEST_PAUSE_SECONDS = MINUTES_PER_HOUR * SECONDS_PER_MINUTE;

const MIN_MINUTES_BEFORE_TOLD = 1;
const DEFAULT_MINUTES_BEFORE_TOLD = 30;
const MAX_MINUTES_BEFORE_TOLD = HOURS_PER_DAY * MINUTES_PER_HOUR;

export const ForgeReadsSchema = z
  .strictObject({
    maxPauseSeconds: z
      .number()
      .int()
      .min(MIN_LONGEST_PAUSE_SECONDS)
      .max(MAX_LONGEST_PAUSE_SECONDS)
      .default(DEFAULT_LONGEST_PAUSE_SECONDS),
    tellAfterMinutes: z
      .number()
      .int()
      .min(MIN_MINUTES_BEFORE_TOLD)
      .max(MAX_MINUTES_BEFORE_TOLD)
      .default(DEFAULT_MINUTES_BEFORE_TOLD),
  })
  .readonly();
