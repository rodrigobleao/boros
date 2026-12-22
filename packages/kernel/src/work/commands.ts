import { z } from "zod";
import { InstantSchema } from "../shared/instant.ts";
import {
  AskSchema,
  AssumptionsSchema,
  CommitIdSchema,
  GateNameSchema,
  IntentSchema,
  PlanSchema,
  SummarySchema,
} from "./plan.ts";
import { ChangeSchema } from "./risk.ts";
import { FindingsSchema, MAX_GATE_DETAIL_CHARS, RunUsageSchema, SessionRefSchema } from "./run.ts";

/**
 * How a run ended. `postponed` is not a failure: the runtime could not take the work now, as when
 * its quota is used up, and the same attempt is made again after `until`.
 */
const RunOutcomeSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("succeeded"), summary: SummarySchema }),
  z.object({ kind: z.literal("failed"), why: SummarySchema }),
  z.object({ kind: z.literal("postponed"), until: InstantSchema, why: SummarySchema }),
]);
export type RunOutcome = z.infer<typeof RunOutcomeSchema>;

const GateOutcomeSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("passed") }),
  z.object({
    kind: z.literal("failed"),
    gate: GateNameSchema,
    detail: z.string().max(MAX_GATE_DETAIL_CHARS),
  }),
]);
export type GateOutcome = z.infer<typeof GateOutcomeSchema>;

const IntegrationOutcomeSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("merged"), commit: CommitIdSchema }),
  z.object({ kind: z.literal("rebased"), head: CommitIdSchema }),
  z.object({ kind: z.literal("conflict") }),
]);
export type IntegrationOutcome = z.infer<typeof IntegrationOutcomeSchema>;

/**
 * What a review concluded. Like a run, a review that its runtime could not take is put off, not
 * failed. One that ended without a verdict is `failed`: it says nothing about the change.
 */
const ReviewOutcomeSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("approved") }),
  z.object({ kind: z.literal("rejected"), findings: FindingsSchema }),
  z.object({ kind: z.literal("failed"), why: SummarySchema }),
  z.object({ kind: z.literal("postponed"), until: InstantSchema, why: SummarySchema }),
]);
export type ReviewOutcome = z.infer<typeof ReviewOutcomeSchema>;

/**
 * What came of planning a stream. Like a run, a planning that its runtime could not take is put
 * off, and one that gave no plan is `failed`.
 */
const PlanningOutcomeSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("planned"), plan: PlanSchema, assumptions: AssumptionsSchema.default([]) }),
  z.object({ kind: z.literal("failed"), why: SummarySchema }),
  z.object({ kind: z.literal("postponed"), until: InstantSchema, why: SummarySchema }),
]);
export type PlanningOutcome = z.infer<typeof PlanningOutcomeSchema>;

/** What every report says first: which ask of the stream it answers. */
const answering = { ask: AskSchema };

/**
 * Everything that can be asked of a stream. `OpenStream` and `PlanStream` come from whoever wants
 * the work, the first with an intent that boros plans and the second with the steps already
 * written. `StartWork` comes from the scheduler, and the reports from whatever carried out an effect.
 */
export const StreamCommandSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("OpenStream"), intent: IntentSchema }),
  z.object({ type: z.literal("PlanStream"), intent: IntentSchema, plan: PlanSchema }),
  z.object({ type: z.literal("StartWork") }),
  z.object({
    type: z.literal("ReportPlan"),
    ...answering,
    outcome: PlanningOutcomeSchema,
    usage: RunUsageSchema,
  }),
  z.object({
    type: z.literal("ReportRun"),
    ...answering,
    outcome: RunOutcomeSchema,
    usage: RunUsageSchema,
    session: SessionRefSchema.optional(),
  }),
  z.object({ type: z.literal("ReportGates"), ...answering, outcome: GateOutcomeSchema }),
  z.object({ type: z.literal("ReportSeal"), ...answering, commit: CommitIdSchema }),
  z.object({ type: z.literal("ReportChange"), ...answering, change: ChangeSchema }),
  z.object({
    type: z.literal("ReportReview"),
    ...answering,
    outcome: ReviewOutcomeSchema,
    usage: RunUsageSchema,
  }),
  z.object({ type: z.literal("ReportIntegration"), ...answering, outcome: IntegrationOutcomeSchema }),
  z.object({ type: z.literal("ReportEffectFailure"), ...answering, why: SummarySchema }),
]);
export type StreamCommand = z.infer<typeof StreamCommandSchema>;

/** The answer to one thing a stream asked of the outside world. */
export type Report = Extract<StreamCommand, { readonly ask: number }>;

type Unaddressed<Command> = Command extends unknown ? Omit<Command, "ask"> : never;

/** What carrying out an effect found, before it is addressed to the ask of that effect. */
export type Answer = Unaddressed<Report>;
