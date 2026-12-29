import { z } from "zod";
import { CauseLiesInSchema } from "../plan/part-of-boros.ts";
import { CommitIdSchema, ParkReasonSchema, SummarySchema } from "../plan/plan.ts";
import { StreamIdSchema } from "../shared/ids.ts";

export const streamParkedSchema = z.object({
  type: z.literal("StreamParked"),
  reason: ParkReasonSchema,
  detail: SummarySchema,
  cameAfter: StreamIdSchema.optional(),
  chainRoot: StreamIdSchema.optional(),
  causeLiesIn: CauseLiesInSchema.optional(),
  borosCommit: CommitIdSchema.optional(),
});
