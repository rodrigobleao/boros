import { z } from "zod";
import { HOURS_PER_DAY, MINUTES_PER_HOUR } from "../shared/units.ts";

const MIN_MINUTES_SINCE_GOOD_PASS = 1;
const DEFAULT_MINUTES_SINCE_GOOD_PASS = 15;
const MAX_MINUTES_SINCE_GOOD_PASS = HOURS_PER_DAY * MINUTES_PER_HOUR;

export const HealthSchema = z
  .strictObject({
    passMinutes: z
      .number()
      .int()
      .min(MIN_MINUTES_SINCE_GOOD_PASS)
      .max(MAX_MINUTES_SINCE_GOOD_PASS)
      .default(DEFAULT_MINUTES_SINCE_GOOD_PASS),
  })
  .readonly();
