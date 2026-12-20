import { z } from "zod";

/**
 * `loops` (HEART-33, ADR 0104): limits on boros's own recurring loops on a project, such as nightly grooming. Every
 * field is defaulted, so a settings file from before the section still loads.
 */
export const loopsSection = z
  .object({
    /**
     * Cards nightly grooming may create for one project in one day; further creations are refused with that reason.
     * Not applied yet: the grooming guard (boros#1187) reads it.
     */
    dailyCardCap: z.number().int().min(0).default(5),
  })
  .default({ dailyCardCap: 5 });
