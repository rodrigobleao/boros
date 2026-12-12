import { z } from "zod";

/**
 * `incidents` (HEART-98): an incident opened from a detector's signal is resolved only once its detector has stayed
 * quiet for `quietMinutes`. Defaulted, so a settings file from before incidents still loads.
 */
export const incidentsSection = z
  .object({
    quietMinutes: z.number().min(0),
  })
  .default({ quietMinutes: 30 });
