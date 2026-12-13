import { z } from "zod";
import { Risk } from "./common";
import { ratio } from "./fields";

/** `alwaysFeasting`: spending what is left of a quota window before it resets. */
export const alwaysFeastingSection = z.object({
  enabled: z.boolean(),
  safetyMarginMinutes: z.number().int().min(0),
  idleMinutes: z.number().int().min(0),
  recomputeMinutes: z.number().int().min(1),
  minSamples: z.number().int().min(1),
  coldStartHours: z.number().min(0),
  weeklyReserve: ratio,
  eligibleRisks: z.array(Risk),
});
