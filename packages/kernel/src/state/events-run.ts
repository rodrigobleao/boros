import { z } from "zod";
import { AttemptSchema, CommitIdSchema, StepIndexSchema } from "../plan/plan.ts";
import { RunUsageSchema, SessionRefSchema } from "../plan/run.ts";

export const ranFields = {
  step: StepIndexSchema,
  attempt: AttemptSchema,
  usage: RunUsageSchema,
  session: SessionRefSchema.optional(),
  base: CommitIdSchema.optional(),
};

export const placeEventSchemas = [
  z.object({ type: z.literal("StreamGivingPlace"), step: StepIndexSchema, attempt: AttemptSchema }),
  z.object({
    type: z.literal("PlaceGiven"),
    ...ranFields,
    usage: RunUsageSchema.optional(),
    agentBegan: z.boolean(),
  }),
] as const;
