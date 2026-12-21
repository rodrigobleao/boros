import { z } from "zod";
import {
  AttemptSchema,
  CommitIdSchema,
  GatePurposeSchema,
  IntentSchema,
  ParkReasonSchema,
  PlanSchema,
  StepIndexSchema,
  SummarySchema,
} from "./plan.ts";

/** The longest name of a gate, as written in the configuration of a project. */
const MAX_GATE_NAME_CHARS = 60;
export const GateNameSchema = z.string().min(1).max(MAX_GATE_NAME_CHARS);

/**
 * Everything that can happen to a stream. Events are facts: they are recorded once, never changed,
 * and the state of a stream is nothing more than its events applied in order.
 */
export const StreamEventSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("StreamPlanned"), intent: IntentSchema, plan: PlanSchema }),
  z.object({ type: z.literal("RunStarted"), step: StepIndexSchema, attempt: AttemptSchema }),
  z.object({
    type: z.literal("RunSucceeded"),
    step: StepIndexSchema,
    attempt: AttemptSchema,
    summary: SummarySchema,
  }),
  z.object({
    type: z.literal("RunFailed"),
    step: StepIndexSchema,
    attempt: AttemptSchema,
    why: SummarySchema,
  }),
  z.object({ type: z.literal("GatesPassed"), purpose: GatePurposeSchema }),
  z.object({ type: z.literal("GatesFailed"), purpose: GatePurposeSchema, gate: GateNameSchema }),
  z.object({ type: z.literal("StepRetryGranted"), step: StepIndexSchema, attempt: AttemptSchema }),
  z.object({ type: z.literal("StepSealed"), step: StepIndexSchema, commit: CommitIdSchema }),
  z.object({ type: z.literal("StreamRebased"), head: CommitIdSchema }),
  z.object({ type: z.literal("StreamMerged"), commit: CommitIdSchema }),
  z.object({ type: z.literal("StreamParked"), reason: ParkReasonSchema, detail: SummarySchema }),
]);
export type StreamEvent = z.infer<typeof StreamEventSchema>;
