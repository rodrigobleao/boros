import { z } from "zod";
import { InstantSchema } from "../shared/instant.ts";
import {
  AttemptSchema,
  CommitIdSchema,
  GateNameSchema,
  GatePurposeSchema,
  IntentSchema,
  ParkReasonSchema,
  PlanSchema,
  StepIndexSchema,
  SummarySchema,
} from "./plan.ts";
import {
  FeedbackSchema,
  MAX_GATE_DETAIL_CHARS,
  RouteSchema,
  RuntimeNameSchema,
  RunUsageSchema,
  SessionRefSchema,
} from "./run.ts";

/** What every event about a run that ended says: which run, what it consumed and the session it left. */
const ranFields = {
  step: StepIndexSchema,
  attempt: AttemptSchema,
  usage: RunUsageSchema,
  session: SessionRefSchema.optional(),
};

/**
 * Everything that can happen to a stream. Events are facts: they are recorded once, never changed,
 * and the state of a stream is nothing more than its events applied in order.
 */
export const StreamEventSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("StreamPlanned"), intent: IntentSchema, plan: PlanSchema }),
  z.object({
    type: z.literal("RunStarted"),
    step: StepIndexSchema,
    attempt: AttemptSchema,
    route: RouteSchema,
  }),
  z.object({ type: z.literal("RunSucceeded"), ...ranFields, summary: SummarySchema }),
  z.object({ type: z.literal("RunFailed"), ...ranFields, why: SummarySchema }),
  z.object({
    type: z.literal("RunPostponed"),
    ...ranFields,
    runtime: RuntimeNameSchema,
    until: InstantSchema,
    why: SummarySchema,
  }),
  z.object({ type: z.literal("GatesPassed"), purpose: GatePurposeSchema }),
  z.object({
    type: z.literal("GatesFailed"),
    purpose: GatePurposeSchema,
    gate: GateNameSchema,
    detail: z.string().max(MAX_GATE_DETAIL_CHARS),
  }),
  z.object({
    type: z.literal("StepRetryGranted"),
    step: StepIndexSchema,
    attempt: AttemptSchema,
    feedback: FeedbackSchema,
  }),
  z.object({ type: z.literal("StepSealed"), step: StepIndexSchema, commit: CommitIdSchema }),
  z.object({ type: z.literal("StreamRebased"), head: CommitIdSchema }),
  z.object({ type: z.literal("StreamMerged"), commit: CommitIdSchema }),
  z.object({ type: z.literal("StreamParked"), reason: ParkReasonSchema, detail: SummarySchema }),
]);
export type StreamEvent = z.infer<typeof StreamEventSchema>;
