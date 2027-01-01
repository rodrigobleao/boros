import { z } from "zod";
import { ShortMendLinesSchema } from "./short-mend.ts";

const MIN_GATE_RERUNS = 0;
const DEFAULT_GATE_RERUNS = 1;
const MAX_GATE_RERUNS = 3;

export const GatesSchema = z
  .strictObject({
    rerunsOnFailure: z.number().int().min(MIN_GATE_RERUNS).max(MAX_GATE_RERUNS).default(DEFAULT_GATE_RERUNS),
    shortMendLines: ShortMendLinesSchema,
    sendChecksInOrder: z.boolean().optional(),
  })
  .readonly();
