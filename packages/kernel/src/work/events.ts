import { z } from "zod";
import { InstantSchema } from "../shared/instant.ts";
import {
  AssumptionsSchema,
  AttemptSchema,
  CommitIdSchema,
  EvidenceSchema,
  GatePurposeSchema,
  IntentSchema,
  ParkReasonSchema,
  PlanSchema,
  StepIndexSchema,
  SummarySchema,
} from "./plan.ts";
import { JudgesSchema, TierSchema } from "./risk.ts";
import {
  FeedbackSchema,
  FindingsSchema,
  GateFailureSchema,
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
  z.object({
    type: z.literal("StreamOpened"),
    intent: IntentSchema,
    /** What boros measured that the request rests on, when boros made the request for itself. */
    evidence: EvidenceSchema.optional(),
  }),
  z.object({ type: z.literal("PlanningStarted"), route: RouteSchema }),
  z.object({ type: z.literal("PlanningFailed"), why: SummarySchema, usage: RunUsageSchema }),
  z.object({
    type: z.literal("PlanningPostponed"),
    runtime: RuntimeNameSchema,
    until: InstantSchema,
    why: SummarySchema,
    usage: RunUsageSchema,
  }),
  z.object({
    type: z.literal("StreamPlanned"),
    intent: IntentSchema,
    plan: PlanSchema,
    /** What the planner took for granted, when boros planned the stream. */
    assumptions: AssumptionsSchema.optional(),
    /** What the planning consumed, when boros planned the stream. */
    usage: RunUsageSchema.optional(),
  }),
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
  z.object({ type: z.literal("GatesFailed"), purpose: GatePurposeSchema, ...GateFailureSchema.shape }),
  /**
   * The gates refused the work, and that does not count yet: they are asked again on the same work.
   * A check that fails now and then is not the work being wrong.
   */
  z.object({ type: z.literal("GatesAskedAgain"), purpose: GatePurposeSchema, ...GateFailureSchema.shape }),
  z.object({
    type: z.literal("StepRetryGranted"),
    step: StepIndexSchema,
    attempt: AttemptSchema,
    feedback: FeedbackSchema,
    /** Whether the step is handed to the rescue route from here on. */
    rescue: z.boolean().default(false),
  }),
  z.object({ type: z.literal("StepSealed"), step: StepIndexSchema, commit: CommitIdSchema }),
  z.object({
    type: z.literal("ChangeAssessed"),
    head: CommitIdSchema,
    tier: TierSchema,
    because: SummarySchema,
    files: z.number().int().nonnegative(),
    lines: z.number().int().nonnegative(),
    /** Who reviews the change. Absent when its tier needs no review. */
    reviewer: RouteSchema.optional(),
    /** What of its own judges the change touches. Absent when it touches none. */
    judges: JudgesSchema.optional(),
  }),
  z.object({ type: z.literal("ReviewPassed"), round: z.number().int().positive(), usage: RunUsageSchema }),
  z.object({
    type: z.literal("ReviewRejected"),
    round: z.number().int().positive(),
    findings: FindingsSchema,
    usage: RunUsageSchema,
  }),
  z.object({
    type: z.literal("ReviewFailed"),
    round: z.number().int().positive(),
    why: SummarySchema,
    usage: RunUsageSchema,
  }),
  z.object({
    type: z.literal("ReviewPostponed"),
    round: z.number().int().positive(),
    runtime: RuntimeNameSchema,
    until: InstantSchema,
    why: SummarySchema,
    usage: RunUsageSchema,
  }),
  z.object({ type: z.literal("StreamRebased"), head: CommitIdSchema }),
  z.object({ type: z.literal("StreamMerged"), commit: CommitIdSchema }),
  /** The stream was told to stop while an agent worked for it. It waits for the last word of that work. */
  z.object({ type: z.literal("StreamStopping"), why: SummarySchema }),
  /** The work that was told to stop ended, and said what it consumed and the session it left. */
  z.object({
    type: z.literal("WorkStopped"),
    usage: RunUsageSchema,
    session: SessionRefSchema.optional(),
  }),
  z.object({ type: z.literal("StreamParked"), reason: ParkReasonSchema, detail: SummarySchema }),
  /** A parked stream was taken up again, from where it stopped. */
  z.object({ type: z.literal("StreamResumed") }),
  /** Someone who may let this commit into the trunk did, though its tier is above what boros takes there by itself. */
  z.object({ type: z.literal("StreamAuthorized"), head: CommitIdSchema }),
]);
export type StreamEvent = z.infer<typeof StreamEventSchema>;
