import { z } from "zod";
import { AttemptSchema, CommitIdSchema, StepIndexSchema } from "../plan/plan.ts";
import { GateFailureSchema, RunUsageSchema, SessionRefSchema, StartSchema } from "../plan/run.ts";
import { PolicyHashSchema } from "../policy/policy-hash.ts";
import { WorkOfRequestSchema } from "./progress.ts";

export const startConditionFields = {
  policyHash: PolicyHashSchema.optional(),
  borosCommit: CommitIdSchema.optional(),
};

export const ranFields = {
  step: StepIndexSchema,
  attempt: AttemptSchema,
  usage: RunUsageSchema,
  session: SessionRefSchema.optional(),
  base: CommitIdSchema.optional(),
};

export const setupCouldNotRunSchema = z.object({
  type: z.literal("SetupCouldNotRun"),
  step: StepIndexSchema,
  attempt: AttemptSchema,
  ...GateFailureSchema.shape,
});

const WorkThatReadsSchema = WorkOfRequestSchema.exclude(["run"]);

const whereWorkStands = { step: StepIndexSchema.optional(), attempt: AttemptSchema.optional() };

export const placeEventSchemas = [
  z.object({
    type: z.literal("StreamGivingPlace"),
    work: WorkThatReadsSchema.optional(),
    ...whereWorkStands,
  }),
  z.object({
    type: z.literal("PlaceGiven"),
    work: WorkThatReadsSchema.optional(),
    ...ranFields,
    ...whereWorkStands,
    usage: RunUsageSchema.optional(),
    agentBegan: z.boolean(),
  }),
  z.object({
    type: z.literal("PlaceTakenAgain"),
    work: WorkThatReadsSchema,
    ...whereWorkStands,
    ...StartSchema.shape,
    ...startConditionFields,
  }),
] as const;
