import { z } from "zod";
import { trunkComparisonCommandSchemas } from "../comparison/compared-with-trunk.ts";
import { ChangeReadSchema } from "../plan/change-read.ts";
import { ClashingSchema } from "../plan/clashing-paths.ts";
import { PartOfRequestSchema } from "../plan/part.ts";
import { partNamedFields } from "../plan/part-of-boros.ts";
import { PlaceSchema } from "../plan/place.ts";
import {
  AfterSchema,
  AskSchema,
  AssumptionsSchema,
  CommitIdSchema,
  CommitPrefixSchema,
  EvidenceSchema,
  IntentSchema,
  PlanSchema,
  SummarySchema,
} from "../plan/plan.ts";
import { ChangeSchema, TierSchema } from "../plan/risk.ts";
import {
  DiagnosisSchema,
  FindingsSchema,
  GateFailureSchema,
  GatePassSchema,
  HoldSchema,
  ModelNameSchema,
  RefusalInRoundSchema,
  RunUsageSchema,
  SessionRefSchema,
} from "../plan/run.ts";
import { TriedMendWentSchema, TriedMendWentWholeSchema } from "../plan/short-mend.ts";
import { OutsideSchema } from "../plan/step-paths.ts";
import { StreamIdSchema } from "../shared/ids.ts";
import { InstantSchema } from "../shared/instant.ts";
import { ChecksSentSchema, ChecksToldStuckSchema, StuckChecksWentOnSchema } from "./events-beside-work.ts";
import { EnteredTogetherSchema } from "./events-trunk.ts";
import { InvalidRequestSchema } from "./invalid-request.ts";
import { ProcessesEndedSchema, WorkStartLostSchema } from "./processes-ended.ts";
import { WhyTriedNowSchema } from "./refused-round.ts";
import { ReadingSchema, TrunkOutcomeSchema } from "./trunk.ts";

/**
 * A runtime that could not take the work now, as when its quota is used up, until the instant it
 * gave. `model` says that the runtime refused for the limit of that one model alone, and its other
 * models still take work. Without it, the whole runtime refused.
 */
const PostponedSchema = z.object({
  kind: z.literal("postponed"),
  until: InstantSchema,
  why: SummarySchema,
  model: ModelNameSchema.optional(),
});
export type Postponed = z.infer<typeof PostponedSchema>;

/**
 * How a run ended. `postponed` is not a failure: the runtime could not take the work now, as when
 * its quota is used up, and the same attempt is made again after `until`.
 */
const RunOutcomeSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("succeeded"), summary: SummarySchema, ...partNamedFields }),
  z.object({ kind: z.literal("failed"), why: SummarySchema, ...partNamedFields }),
  z.object({ kind: z.literal("out_of_reach"), why: SummarySchema }),
  z.object({ kind: z.literal("past_limit"), why: SummarySchema }),
  PostponedSchema,
  InvalidRequestSchema,
  z.object({ kind: z.literal("setup_could_not_run"), ...GateFailureSchema.shape }),
  z.object({ kind: z.literal("blocked_outside"), why: SummarySchema }),
]);
export type RunOutcome = z.infer<typeof RunOutcomeSchema>;

export type SetupThatCouldNotRun = Extract<RunOutcome, { readonly kind: "setup_could_not_run" }>;

const GateOutcomeSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("passed"),
    ...GatePassSchema.shape,
    mendWent: TriedMendWentSchema.optional(),
  }),
  z.object({
    kind: z.literal("failed"),
    ...RefusalInRoundSchema.shape,
    /**
     * Said of a gate that answers the same whenever it is asked about the same work. Its refusal
     * counts at once: asking it again would only cost its time once more.
     */
    certain: z.boolean().optional(),
  }),
  z.object({ kind: z.literal("could_not_run"), ...GateFailureSchema.shape }),
]);
export type GateOutcome = z.infer<typeof GateOutcomeSchema>;

/** The gates refusing the work, as they report it. */
export type GateRefusal = Extract<GateOutcome, { readonly kind: "failed" }>;

export type GateThatCouldNotRun = Extract<GateOutcome, { readonly kind: "could_not_run" }>;

const IntegrationOutcomeSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("merged"), commit: CommitIdSchema, ...EnteredTogetherSchema.shape }),
  z.object({ kind: z.literal("rebased"), head: CommitIdSchema, onto: CommitIdSchema.optional() }),
  z.object({ kind: z.literal("conflict"), clashing: ClashingSchema.optional() }),
  z.object({ kind: z.literal("gates_next") }),
  z.object({ kind: z.literal("round_owed") }),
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
  PostponedSchema,
  InvalidRequestSchema,
]);
export type ReviewOutcome = z.infer<typeof ReviewOutcomeSchema>;

/**
 * What came of planning a stream. Like a run, a planning that its runtime could not take is put
 * off, and one that gave no plan is `failed`.
 */
const PlanningOutcomeSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("planned"), plan: PlanSchema, assumptions: AssumptionsSchema.default([]) }),
  z.object({ kind: z.literal("failed"), why: SummarySchema }),
  PostponedSchema,
  InvalidRequestSchema,
]);
export type PlanningOutcome = z.infer<typeof PlanningOutcomeSchema>;

/**
 * What came of asking why a step keeps failing. A diagnosis that its runtime could not take is put
 * off, and one that ended without the answer is `failed`: the step goes on without it.
 */
const DiagnosisOutcomeSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("diagnosed"), ...DiagnosisSchema.shape, ...partNamedFields }),
  z.object({ kind: z.literal("failed"), why: SummarySchema }),
  PostponedSchema,
  InvalidRequestSchema,
]);
export type DiagnosisOutcome = z.infer<typeof DiagnosisOutcomeSchema>;

const AnalysisOutcomeSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("go_on"),
    forecastMicroUsd: z.number().int().nonnegative(),
    why: SummarySchema.min(1),
  }),
  z.object({ kind: z.literal("replan"), why: SummarySchema.min(1) }),
  z.object({ kind: z.literal("end"), why: SummarySchema.min(1) }),
  z.object({ kind: z.literal("go_on_anew"), why: SummarySchema.min(1) }),
  z.object({ kind: z.literal("stop"), why: SummarySchema.min(1) }),
  z.object({ kind: z.literal("failed"), why: SummarySchema }),
  PostponedSchema,
  InvalidRequestSchema,
]);
export type AnalysisOutcome = z.infer<typeof AnalysisOutcomeSchema>;

/**
 * What the scheduler saw when it chose to start a stream: every hold of a runtime, or of one model
 * of it, that was in force at that instant. With it the stream starts on the route that the
 * scheduler found free. Without it, the stream starts on the own route of its role.
 */
const HeldSeenSchema = z.array(HoldSchema);

export const EndingShortOfTrunkSchema = z.enum(["parked", "cancelled", "above_tier", "unreadable"]);
export type EndingShortOfTrunk = z.infer<typeof EndingShortOfTrunkSchema>;

const ChainRootSchema = z.object({ id: StreamIdSchema, how: EndingShortOfTrunkSchema });

/** What every report says first: which ask of the stream it answers. */
const answering = { ask: AskSchema };

/**
 * Everything that can be asked of a stream. `OpenStream` and `PlanStream` come from whoever wants
 * the work, the first with an intent that boros plans and the second with the steps already
 * written. A request that boros makes for itself says what it measured that the request rests on.
 * Either may say up to which tier its change enters the trunk by itself: what the owner says of
 * that one task, when asking. Left out, the policy says it. A request that was asked in a place
 * outside boros, such as an issue, says where.
 * `StartWork` comes from the scheduler, with the holds it saw, and the reports from whatever
 * carried out an effect.
 * `ReportPlan` answers the planning of a stream and also a new plan of what is left of one.
 * `ReportLocalGatesPassed` answers a round of gates whose gates of this machine passed and whose
 * checks at the remote are next. `ReportGates` ends the round, from either part of it.
 *
 * The last three come from whoever answers for the work, at the moment they choose: boros never
 * waits for one of them. `CancelStream` stops a stream. `ResumeStream` takes a parked one up again.
 * `AuthorizeStream` lets into the trunk, afterwards, a change that ended above what its request
 * lets in. It may name the commit that was looked at, by its whole id or a beginning of it, and then
 * counts only if that is the commit that the stream keeps.
 *
 * `RecordChange` comes from whoever opened the record of the change of a stream where its project
 * is read, and says where the record is seen. The stream never waits for it either.
 */
export const StreamCommandSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("OpenStream"),
    intent: IntentSchema,
    evidence: EvidenceSchema.optional(),
    autonomy: TierSchema.optional(),
    askedIn: PlaceSchema.optional(),
    corrects: StreamIdSchema.optional(),
    after: AfterSchema.optional(),
    urgent: z.literal(true).optional(),
    replaces: StreamIdSchema.optional(),
  }),
  z.object({
    type: z.literal("PlanStream"),
    intent: IntentSchema,
    plan: PlanSchema,
    assumptions: AssumptionsSchema.optional(),
    evidence: EvidenceSchema.optional(),
    autonomy: TierSchema.optional(),
    corrects: StreamIdSchema.optional(),
    after: AfterSchema.optional(),
    replaces: StreamIdSchema.optional(),
    part: PartOfRequestSchema.optional(),
    plannedOn: CommitIdSchema.optional(),
    urgent: z.literal(true).optional(),
  }),
  z.object({ type: z.literal("StartWork"), held: HeldSeenSchema.optional() }),
  z.object({
    type: z.literal("AfterEnded"),
    cameAfter: StreamIdSchema,
    how: EndingShortOfTrunkSchema,
    chainRoot: ChainRootSchema.optional(),
  }),
  z.object({ type: z.literal("ReplaceAfter"), replaced: StreamIdSchema, replacement: StreamIdSchema }),
  z.object({
    type: z.literal("ReportPlan"),
    ...answering,
    outcome: PlanningOutcomeSchema,
    usage: RunUsageSchema,
    session: SessionRefSchema.optional(),
    plannedOn: CommitIdSchema.optional(),
  }),
  z.object({
    type: z.literal("ReportRun"),
    ...answering,
    outcome: RunOutcomeSchema,
    usage: RunUsageSchema,
    session: SessionRefSchema.optional(),
    base: CommitIdSchema.optional(),
  }),
  z.object({
    type: z.literal("ReportDiagnosis"),
    ...answering,
    outcome: DiagnosisOutcomeSchema,
    usage: RunUsageSchema,
    session: SessionRefSchema.optional(),
  }),
  z.object({
    type: z.literal("ReportAnalysis"),
    ...answering,
    outcome: AnalysisOutcomeSchema,
    usage: RunUsageSchema,
    session: SessionRefSchema.optional(),
  }),
  z.object({ type: z.literal("ReportGates"), ...answering, outcome: GateOutcomeSchema }),
  z.object({
    type: z.literal("ReportLocalGatesPassed"),
    ...answering,
    entryGatesNext: z.literal(true).optional(),
    mendWent: TriedMendWentWholeSchema.optional(),
  }),
  z.object({
    type: z.literal("ReportSeal"),
    ...answering,
    commit: CommitIdSchema,
    outside: OutsideSchema.optional(),
    checksNext: z.literal(true).optional(),
  }),
  z.object({ type: z.literal("ReportChange"), ...answering, change: ChangeSchema }),
  z.object({
    type: z.literal("ReportReview"),
    ...answering,
    outcome: ReviewOutcomeSchema,
    changeRead: ChangeReadSchema.optional(),
    usage: RunUsageSchema,
    session: SessionRefSchema.optional(),
  }),
  z.object({ type: z.literal("ReportIntegration"), ...answering, outcome: IntegrationOutcomeSchema }),
  z.object({
    type: z.literal("ReportEffectFailure"),
    ...answering,
    why: SummarySchema,
    agentNotBegun: z.literal(true).optional(),
  }),
  z.object({
    type: z.literal("CancelStream"),
    why: SummarySchema.min(1).optional(),
    integrationNotBegun: z.literal(true).optional(),
  }),
  z.object({
    type: z.literal("ResumeStream"),
    newVersionRuns: z.literal(true).optional(),
    outsideTryBecause: WhyTriedNowSchema.optional(),
  }),
  z.object({ type: z.literal("AuthorizeStream"), head: CommitPrefixSchema.optional() }),
  z.object({ type: z.literal("SayUrgency"), urgent: z.boolean() }),
  z.object({ type: z.literal("GivePlace"), toldAt: InstantSchema.optional() }),
  z.object({ type: z.literal("RecordChange"), record: PlaceSchema }),
  z.object({ type: z.literal("RecordProcessesEnded"), ...ProcessesEndedSchema.shape }),
  z.object({ type: z.literal("RecordChecksSent"), ...answering, ...ChecksSentSchema.shape }),
  z.object({ type: z.literal("RecordChecksToldStuck"), ...answering, ...ChecksToldStuckSchema.shape }),
  z.object({ type: z.literal("RecordStuckChecksWentOn"), ...answering, ...StuckChecksWentOnSchema.shape }),
  z.object({ type: z.literal("RecordWorkStartLost"), ...WorkStartLostSchema.shape }),
  ...trunkComparisonCommandSchemas,
  z.object({
    type: z.literal("ReportTrunk"),
    commit: CommitIdSchema,
    reading: ReadingSchema,
    outcome: TrunkOutcomeSchema,
  }),
]);
export type StreamCommand = z.infer<typeof StreamCommandSchema>;

export function canCommandRecordPlan(command: StreamCommand): boolean {
  if (command.type === "PlanStream") return true;
  return command.type === "ReportPlan" && command.outcome.kind === "planned";
}

/** The answer to one thing a stream asked of the outside world. */
export type Report = Exclude<Extract<StreamCommand, { readonly ask: number }>, ToldOfRemoteChecks>;

export type ToldOfRemoteChecks = Extract<
  StreamCommand,
  { readonly type: "RecordChecksSent" | "RecordChecksToldStuck" | "RecordStuckChecksWentOn" }
>;

export function isToldOfRemoteChecks(command: StreamCommand): command is ToldOfRemoteChecks {
  return (
    command.type === "RecordChecksSent" ||
    command.type === "RecordChecksToldStuck" ||
    command.type === "RecordStuckChecksWentOn"
  );
}

type Unaddressed<Command> = Command extends unknown ? Omit<Command, "ask"> : never;

/** What carrying out an effect found, before it is addressed to the ask of that effect. */
export type Answer = Unaddressed<Report>;
