import { z } from "zod";
import { GateNameSchema } from "./events.ts";
import {
  AttemptSchema,
  CommitIdSchema,
  GatePurposeSchema,
  IntentSchema,
  PlanSchema,
  StepIndexSchema,
  SummarySchema,
} from "./plan.ts";

const RunOutcomeSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("succeeded"), summary: SummarySchema }),
  z.object({ kind: z.literal("failed"), why: SummarySchema }),
]);
export type RunOutcome = z.infer<typeof RunOutcomeSchema>;

const GateOutcomeSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("passed") }),
  z.object({ kind: z.literal("failed"), gate: GateNameSchema }),
]);
export type GateOutcome = z.infer<typeof GateOutcomeSchema>;

const IntegrationOutcomeSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("merged"), commit: CommitIdSchema }),
  z.object({ kind: z.literal("rebased"), head: CommitIdSchema }),
  z.object({ kind: z.literal("conflict") }),
]);
export type IntegrationOutcome = z.infer<typeof IntegrationOutcomeSchema>;

/**
 * Everything that can be asked of a stream. `PlanStream` comes from whoever wants the work,
 * `StartStep` from the scheduler, and the reports from whatever carried out an effect.
 */
export const StreamCommandSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("PlanStream"), intent: IntentSchema, plan: PlanSchema }),
  z.object({ type: z.literal("StartStep") }),
  z.object({
    type: z.literal("ReportRun"),
    step: StepIndexSchema,
    attempt: AttemptSchema,
    outcome: RunOutcomeSchema,
  }),
  z.object({ type: z.literal("ReportGates"), purpose: GatePurposeSchema, outcome: GateOutcomeSchema }),
  z.object({ type: z.literal("ReportSeal"), step: StepIndexSchema, commit: CommitIdSchema }),
  z.object({ type: z.literal("ReportIntegration"), outcome: IntegrationOutcomeSchema }),
  z.object({ type: z.literal("ReportEffectFailure"), why: SummarySchema }),
]);
export type StreamCommand = z.infer<typeof StreamCommandSchema>;
