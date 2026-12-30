import { z } from "zod";
import { CauseLiesInSchema, NewVersionSchema } from "../plan/part-of-boros.ts";
import { CommitIdSchema, ParkReasonSchema, SummarySchema } from "../plan/plan.ts";
import { StreamIdSchema } from "../shared/ids.ts";
import { OutsideTrySchema } from "./outside-tries.ts";
import { OutsideCauseSchema } from "./refused-round.ts";

export const streamParkedSchema = z.object({
  type: z.literal("StreamParked"),
  reason: ParkReasonSchema,
  detail: SummarySchema,
  cameAfter: StreamIdSchema.optional(),
  chainRoot: StreamIdSchema.optional(),
  causeLiesIn: CauseLiesInSchema.optional(),
  borosCommit: CommitIdSchema.optional(),
  outsideCause: OutsideCauseSchema.optional(),
});

export const streamResumedSchema = z.object({
  type: z.literal("StreamResumed"),
  repair: z.literal(true).optional(),
  newVersion: NewVersionSchema.optional(),
  orderedToGoOn: z.literal(true).optional(),
  outsideTry: OutsideTrySchema.optional(),
});
