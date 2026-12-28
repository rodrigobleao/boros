import { z } from "zod";
import { ForecastSchema } from "../policy/forecast.ts";
import { PolicyHashSchema } from "../policy/policy-hash.ts";
import { StreamIdSchema } from "../shared/ids.ts";
import { analystEventSchemas } from "./events-analyst.ts";
import { streamParkedSchema } from "./events-parked.ts";
import { NewVersionSchema, partNamedFields } from "./part-of-boros.ts";
import { PlaceSchema } from "./place.ts";
import {
  AfterSchema,
  AssumptionsSchema,
  AttemptSchema,
  CommitIdSchema,
  EvidenceSchema,
  GatePurposeSchema,
  IntentSchema,
  PlanSchema,
  StepIndexSchema,
  SummarySchema,
} from "./plan.ts";
import { JudgesSchema, TierSchema } from "./risk.ts";
import {
  ChangeFailureSchema,
  DiagnosisSchema,
  FeedbackSchema,
  FindingsSchema,
  GateFailureSchema,
  GatePassSchema,
  HoldSchema,
  RouteSchema,
  RunUsageSchema,
  SessionRefSchema,
  StartSchema,
  StepFailureSchema,
  TimeWentToSchema,
} from "./run.ts";
import { OutsideSchema } from "./step-paths.ts";

/** What every event about a run that ended says: which run, what it consumed and the session it left. */
const ranFields = {
  step: StepIndexSchema,
  attempt: AttemptSchema,
  usage: RunUsageSchema,
  session: SessionRefSchema.optional(),
  base: CommitIdSchema.optional(),
};

/**
 * What every event about work that a runtime could not take says: which runtime, until when and
 * what it said. With `model`, only that model of the runtime is held, and it is the model of the
 * route that was asked. Without it, as in every log written before models were held apart, the
 * whole runtime is.
 */
const heldFields = HoldSchema.shape;

/**
 * Said by an event that starts work on the route that its role names to use while its own route is
 * held: the own route, which this one stands in for. Absent, as in every log written before a route
 * could stand in for another, the route ran as its own.
 */
const standsInFor = RouteSchema.optional();

/**
 * Said by the event of an ask put off that sends the next ask to the other route of its role: the
 * route asked next, and the own route that it stands in for, absent when the ask goes back to its
 * own. Absent, the next ask goes to the route that was refused, once its hold ends.
 */
const movesTo = StartSchema.optional();

const startConditionFields = {
  policyHash: PolicyHashSchema.optional(),
  borosCommit: CommitIdSchema.optional(),
};

/**
 * Everything that can happen to a stream. Events are facts: they are recorded once, never changed,
 * and the state of a stream is nothing more than its events applied in order.
 */
export type StreamEvent = z.infer<typeof StreamEventSchema>;
export const planningEventSchemas = [
  z.object({
    type: z.literal("StreamOpened"),
    intent: IntentSchema,
    /** What boros measured that the request rests on, when boros made the request for itself. */
    evidence: EvidenceSchema.optional(),
    /** Up to which tier the request lets its change into the trunk by itself, when it says. */
    autonomy: TierSchema.optional(),
    /** Where the request was asked, when that was a place outside boros, such as an issue. */
    askedIn: PlaceSchema.optional(),
    corrects: StreamIdSchema.optional(),
    after: AfterSchema.optional(),
  }),
  z.object({
    type: z.literal("PlanningStarted"),
    route: RouteSchema,
    standsInFor,
    ...startConditionFields,
  }),
  z.object({ type: z.literal("PlanningFailed"), why: SummarySchema, usage: RunUsageSchema }),
  z.object({
    type: z.literal("PlanningPostponed"),
    ...heldFields,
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
    /** Up to which tier the request lets its change into the trunk by itself, when it brought its steps and says. */
    autonomy: TierSchema.optional(),
    corrects: StreamIdSchema.optional(),
    after: AfterSchema.optional(),
    forecast: ForecastSchema.optional(),
  }),
] as const;
export const stepEventSchemas = [
  z.object({
    type: z.literal("RunStarted"),
    step: StepIndexSchema,
    attempt: AttemptSchema,
    ...StartSchema.shape,
    ...startConditionFields,
  }),
  z.object({ type: z.literal("RunSucceeded"), ...ranFields, ...partNamedFields, summary: SummarySchema }),
  z.object({ type: z.literal("RunFailed"), ...ranFields, ...partNamedFields, why: SummarySchema }),
  z.object({ type: z.literal("RunWithoutTurn"), ...ranFields, ...partNamedFields, why: SummarySchema }),
  z.object({ type: z.literal("RunOutOfReach"), ...ranFields, why: SummarySchema }),
  z.object({
    type: z.literal("RunPastLimit"),
    ...ranFields,
    why: SummarySchema,
    timeWentTo: TimeWentToSchema,
  }),
  z.object({ type: z.literal("RunBlockedOutside"), ...ranFields, why: SummarySchema }),
  z.object({
    type: z.literal("SetupCouldNotRun"),
    step: StepIndexSchema,
    attempt: AttemptSchema,
    ...GateFailureSchema.shape,
  }),
  z.object({
    type: z.literal("RunPostponed"),
    ...ranFields,
    ...heldFields,
  }),
  /** The gates of this machine passed, and only the checks at the remote are left of the round. */
  z.object({ type: z.literal("ChecksAwaited"), purpose: GatePurposeSchema }),
  z.object({ type: z.literal("GatesPassed"), purpose: GatePurposeSchema, ...GatePassSchema.shape }),
  z.object({ type: z.literal("GatesFailed"), purpose: GatePurposeSchema, ...ChangeFailureSchema.shape }),
  /**
   * The gates refused the work, and that does not count yet: they are asked again on the same work.
   * A check that fails now and then is not the work being wrong.
   */
  z.object({ type: z.literal("GatesAskedAgain"), purpose: GatePurposeSchema, ...GateFailureSchema.shape }),
  z.object({ type: z.literal("GatesCouldNotRun"), purpose: GatePurposeSchema, ...GateFailureSchema.shape }),
  z.object({
    type: z.literal("StepRetryGranted"),
    step: StepIndexSchema,
    attempt: AttemptSchema,
    feedback: StepFailureSchema,
    /** Whether the step is handed to the rescue route from here on. */
    rescue: z.boolean().default(false),
    /** The contender that the step is handed to from here on, counted from zero in the policy. */
    contender: z.number().int().nonnegative().optional(),
    /** Whether the next run starts again from the last commit that passed, in a clean workspace. */
    clean: z.boolean().default(false),
    newSession: z.boolean().default(false),
  }),
  z.object({
    type: z.literal("StepSealed"),
    step: StepIndexSchema,
    commit: CommitIdSchema,
    outside: OutsideSchema.optional(),
  }),
] as const;
export const ladderEventSchemas = [
  /** The attempts at a step are over, and someone is asked why before anyone else tries it. */
  z.object({
    type: z.literal("DiagnosisStarted"),
    step: StepIndexSchema,
    feedback: StepFailureSchema,
    route: RouteSchema,
    ...startConditionFields,
  }),
  z.object({
    type: z.literal("StepDiagnosed"),
    step: StepIndexSchema,
    ...DiagnosisSchema.shape,
    ...partNamedFields,
    usage: RunUsageSchema,
  }),
  /** The diagnosis ended without one. The step goes on up the ladder all the same. */
  z.object({
    type: z.literal("DiagnosisFailed"),
    step: StepIndexSchema,
    why: SummarySchema,
    usage: RunUsageSchema,
  }),
  z.object({
    type: z.literal("DiagnosisPostponed"),
    step: StepIndexSchema,
    ...heldFields,
    movesTo,
    usage: RunUsageSchema,
  }),
  z.object({
    type: z.literal("ReplanningStarted"),
    step: StepIndexSchema,
    feedback: FeedbackSchema,
    route: RouteSchema,
  }),
  z.object({
    type: z.literal("StreamReplanned"),
    step: StepIndexSchema,
    steps: PlanSchema,
    assumptions: AssumptionsSchema,
    usage: RunUsageSchema,
    forecast: ForecastSchema.optional(),
  }),
  z.object({ type: z.literal("ReplanningFailed"), why: SummarySchema, usage: RunUsageSchema }),
  z.object({
    type: z.literal("ReplanningPostponed"),
    ...heldFields,
    movesTo,
    usage: RunUsageSchema,
  }),
  ...analystEventSchemas,
] as const;
const changeEventsUpToTheMerge = [
  z.object({
    type: z.literal("ChangeAssessed"),
    head: CommitIdSchema,
    tier: TierSchema,
    because: SummarySchema,
    files: z.number().int().nonnegative(),
    lines: z.number().int().nonnegative(),
    /** Who reviews the change. Absent when its tier needs no review. */
    reviewer: RouteSchema.optional(),
    ...startConditionFields,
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
    ...heldFields,
    movesTo,
    usage: RunUsageSchema,
  }),
  z.object({ type: z.literal("StreamRebased"), head: CommitIdSchema, onto: CommitIdSchema.optional() }),
  z.object({ type: z.literal("StreamMerged"), commit: CommitIdSchema }),
] as const;
export const steeringEventSchemas = [
  /** The stream was told to stop while an agent worked for it. It waits for the last word of that work. */
  z.object({ type: z.literal("StreamStopping"), why: SummarySchema }),
  /** The work that was told to stop ended, and said what it consumed and the session it left. */
  z.object({
    type: z.literal("WorkStopped"),
    usage: RunUsageSchema,
    session: SessionRefSchema.optional(),
  }),
  streamParkedSchema,
  /**
   * A parked stream was taken up again, from where it stopped. `repair` says that its work, which its
   * gates refused once it was put on top of the trunk, goes to a run. A log written before boros
   * repaired such work does not say it, and that stream went back to its gates with the same commit.
   */
  z.object({
    type: z.literal("StreamResumed"),
    repair: z.literal(true).optional(),
    newVersion: NewVersionSchema.optional(),
  }),
  /**
   * Whoever answers for the work let this commit into the trunk afterwards: its tier is above what
   * its request lets in. `tier` and `judges` say what the commit was when it was let in, `judges`
   * absent when it touched none of them. A log written before boros kept them says neither, and that
   * word is for that commit alone.
   */
  z.object({
    type: z.literal("StreamAuthorized"),
    head: CommitIdSchema,
    tier: TierSchema.optional(),
    judges: JudgesSchema.optional(),
  }),
  /**
   * The commit `head` enters the trunk under the authorization that whoever answers for the work
   * gave at the commit `from`: since that word the change was only repaired for a trunk that took
   * other work first, a review passed it again, and it is not higher, nor does it touch a file of
   * its judges that the commit let in did not. boros says it by itself: nobody stepped in.
   */
  z.object({ type: z.literal("AuthorizationHeld"), head: CommitIdSchema, from: CommitIdSchema }),
  z.object({ type: z.literal("AfterReplaced"), replaced: StreamIdSchema, replacement: StreamIdSchema }),
] as const;
export const changeEventSchemas = [
  ...changeEventsUpToTheMerge,
  /**
   * The change of the stream has a record where its project is read, such as a pull request, and
   * this is where it is seen. It is said again only when the record is somewhere else.
   */
  z.object({ type: z.literal("ChangeRecorded"), record: PlaceSchema }),
  z.object({ type: z.literal("TrunkAskedAgain"), ...GateFailureSchema.shape }),
  z.object({ type: z.literal("TrunkPassed"), standsOn: PlaceSchema.optional() }),
  z.object({ type: z.literal("TrunkFailed"), ...GateFailureSchema.shape }),
  z.object({ type: z.literal("TrunkUnread"), why: SummarySchema }),
] as const;

export type PlanningEvent = z.infer<(typeof planningEventSchemas)[number]>;
export type StepEvent = z.infer<(typeof stepEventSchemas)[number]>;
export type LadderEvent = z.infer<(typeof ladderEventSchemas)[number]>;
export type ChangeEvent = z.infer<(typeof changeEventSchemas)[number]>;
export type SteeringEvent = z.infer<(typeof steeringEventSchemas)[number]>;

export const StreamEventSchema = z.discriminatedUnion("type", [
  ...planningEventSchemas,
  ...stepEventSchemas,
  ...ladderEventSchemas,
  ...changeEventSchemas,
  ...steeringEventSchemas,
]);
