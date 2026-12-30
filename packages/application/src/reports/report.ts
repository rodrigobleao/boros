import {
  addUsage,
  CommitIdSchema,
  type Instant,
  NO_USAGE,
  type ParkReason,
  ParkReasonSchema,
  PolicyHashSchema,
  RunUsageSchema,
  totalTokens,
} from "@boros/kernel";
import { z } from "zod";
import { eventsUpToEntryIntoTrunk } from "../log/events-left-out.ts";
import { changedNothing, sessionsInPlace, stateOf, usageOf } from "../log/history.ts";
import { refusalsNotRepeated } from "../log/refused-change.ts";
import type { StoredEvent } from "../ports.ts";
import { medianOf } from "../shared/median.ts";
import { LooksCountSchema, looksCounted, NO_RECORDED_LOOKS } from "./look.ts";
import { countReviewsByChangeRead, ReviewsByChangeReadSchema } from "./report-changes-read.ts";
import { climbsOf, LadderReportSchema, ladderOf } from "./report-ladder.ts";
import { countReworkOfStreams, ReworkReportSchema } from "./report-rework.ts";
import {
  FIRST_PLAN_SIZES,
  groupStreamsByFirstPlanSize,
  groupStreamsByStartCondition,
} from "./report-splits.ts";

const count = z.number().int().nonnegative();
const middle = z.number().nonnegative().optional();

/** The times the owner stepped in, by what they did. What boros did by itself is not among them. */
const OwnerStepsSchema = z.object({
  /** A stream that stopped went on only because the owner said so. */
  resumed: count,
  /** A change waited for the owner to let it into the trunk. */
  authorized: count,
  /** The owner gave up on a stream, or stopped the work an agent was doing for it. */
  cancelled: count,
  /** The streams that needed the owner at all, however many times. */
  streams: count,
});
type OwnerSteps = z.infer<typeof OwnerStepsSchema>;

/**
 * What the work of a project looked like over a time, read from its events and nothing else. These
 * are the numbers that the charter sets targets for, so that a change to boros can be judged by
 * what it did to them.
 */
const PeriodReportSchema = z.object({
  streams: count,
  merged: count,
  /** Of the streams that reached the trunk, the ones whose change changes no file: the request already held. */
  mergedChangedNothing: count,
  /** The streams that are still under way, or wait for something. */
  open: count,
  divided: count,
  /** How many streams stopped without reaching the trunk, by the reason they gave. */
  parked: z.partialRecord(ParkReasonSchema, count),
  /** Of the streams that reached the trunk, the median of each: sessions, tokens, cost and time from the request. */
  sessionsPerMerged: middle,
  tokensPerMerged: middle,
  costMicroUsdPerMerged: middle,
  msToMerge: middle,
  /** What the period consumed: all the streams together, and the looks. */
  usage: RunUsageSchema,
  /**
   * The looks at the project that boros took by itself, how many asked for work and what they
   * consumed. A look is no stream, so it is counted here and in `usage`, and in no median.
   */
  looks: LooksCountSchema,
  /** The changes that a reviewer read, and how many of them were approved at the first reading. */
  reviewed: count,
  approvedAtFirstReading: count,
  /** How far the steps had to climb the ladder that a failing step climbs, and where they were finished. */
  ladder: LadderReportSchema,
  /** The steps that were committed, and how many of them without a run having to be repeated. */
  steps: count,
  stepsAtFirstRun: count,
  /** The streams that boros planned, and the plannings that gave no plan. */
  planned: count,
  planningsFailed: count,
  /**
   * The times the gates refused work and were asked again on the same work, and how many of those
   * refusals did not repeat: each of these is a check that does not always give the same answer.
   */
  gatesAskedAgain: count,
  gateRefusalsNotRepeated: count,
  /**
   * The sessions that ran on the route that their role names to use while its own is held. None
   * where the policy names no such route: every session then waits for its own.
   */
  sessionsOnOtherRoute: count,
  /** How often the owner had to step in, and in how many streams: boros is for work that needs nobody. */
  owner: OwnerStepsSchema,
  /** Of the streams that reached the trunk, the ones that got there without the owner stepping in. */
  mergedWithoutOwner: count,
  rework: ReworkReportSchema,
  reviewsByChangeRead: ReviewsByChangeReadSchema,
});
const StreamsReportSchema = PeriodReportSchema.omit({ looks: true });
type StreamsReport = z.infer<typeof StreamsReportSchema>;

export const WorkReportSchema = PeriodReportSchema.extend({
  byPolicyHash: z.array(StreamsReportSchema.extend({ policyHash: PolicyHashSchema.optional() })),
  byBorosCommit: z.array(StreamsReportSchema.extend({ borosCommit: CommitIdSchema.optional() })),
  byFirstPlanSize: z
    .array(StreamsReportSchema.extend({ firstPlanSteps: z.enum(FIRST_PLAN_SIZES) }))
    .length(FIRST_PLAN_SIZES.length),
});
export type WorkReport = z.infer<typeof WorkReportSchema>;

function eventsOfType(history: readonly StoredEvent[], type: StoredEvent["body"]["type"]): number {
  return history.filter((event) => event.body.type === type).length;
}

/** How the first review of a stream ended, when it had one that ended with a verdict. */
function firstVerdict(history: readonly StoredEvent[]): "approved" | "rejected" | undefined {
  const first = history.find(({ body }) => body.type === "ReviewPassed" || body.type === "ReviewRejected");
  if (!first) return undefined;
  return first.body.type === "ReviewPassed" ? "approved" : "rejected";
}

/**
 * The steps of a stream that were committed, and how many of them without a run having to be
 * repeated. A step that a new plan replaced and the step that took its place are two steps: the
 * retries of the first say nothing of the second.
 */
function stepsOf(history: readonly StoredEvent[]): { sealed: number; atFirstRun: number } {
  const { sealed, repeated } = climbsOf(history);
  return { sealed: sealed.size, atFirstRun: [...sealed].filter((step) => !repeated.has(step)).length };
}

/**
 * The refusals of the gates of a stream that were asked again, and how many of them did not repeat:
 * the same work passed in the end.
 */
function doubtsOf(history: readonly StoredEvent[]): { askedAgain: number; notRepeated: number } {
  const askedAgain = history.filter(({ body }) => body.type === "GatesAskedAgain").length;
  const notRepeated = refusalsNotRepeated(history).length;
  return { askedAgain, notRepeated };
}

type StepsIn = Omit<OwnerSteps, "streams">;

/**
 * The times the owner stepped in on a stream, read from who gave the command behind each event. A
 * cancel is one event either way: the stream stops where it is, or the work an agent does for it is
 * stopped. What boros gave by itself is not the owner's, as a resume once a wait is over, the park
 * that the last word of stopped work causes, or an authorization that held for the repair of a
 * change that the owner let in: the owner said it once.
 */
function ownerStepsOf(history: readonly StoredEvent[]): StepsIn {
  const theirs = history.filter(({ meta }) => meta.actor.kind !== "system").map(({ body }) => body);
  const cancels = theirs.filter(
    (body) => body.type === "StreamStopping" || (body.type === "StreamParked" && body.reason === "cancelled"),
  );
  return {
    resumed: theirs.filter(({ type }) => type === "StreamResumed").length,
    authorized: theirs.filter(({ type }) => type === "StreamAuthorized").length,
    cancelled: cancels.length,
  };
}

function steppedIn({ resumed, authorized, cancelled }: StepsIn): boolean {
  return resumed + authorized + cancelled > 0;
}

function sessionsIn(history: readonly StoredEvent[]): number {
  return history.filter(({ body }) => "usage" in body && body.usage !== undefined).length;
}

function msFromOpeningToEntry(history: readonly StoredEvent[]): number {
  const instants = eventsUpToEntryIntoTrunk(history).map(({ meta }) => meta.occurredAt);
  return Math.max(...instants) - Math.min(...instants);
}

/** How many contenders a report names when it is not told how many the policy names. */
const NO_CONTENDER = 0;

/**
 * The report of the streams whose first event is at or after `since`, and of the looks recorded at
 * or after it. Each history is the events of one stream, in order. `contenders` is how many
 * contenders the policy names, so that one that no step reached is counted too, at zero.
 */
export function reportOf(
  histories: readonly (readonly StoredEvent[])[],
  since?: Instant,
  contenders = NO_CONTENDER,
  recorded = NO_RECORDED_LOOKS,
): WorkReport {
  const inTime = histories.filter((history) => {
    const first = history[0];
    return first !== undefined && (since === undefined || first.meta.occurredAt >= since);
  });
  const looks = looksCounted(recorded, ({ recordedAt }) => since === undefined || recordedAt >= since);
  const counted = countStreams(inTime, inTime, contenders);
  return {
    ...counted,
    usage: addUsage(counted.usage, looks.usage),
    looks,
    byPolicyHash: groupStreamsByStartCondition(inTime, ({ policyHash }) => policyHash).map(
      ({ condition, started, firstReviewed }) => ({
        policyHash: condition,
        ...countStreams(started, firstReviewed, contenders),
      }),
    ),
    byBorosCommit: groupStreamsByStartCondition(inTime, ({ borosCommit }) => borosCommit).map(
      ({ condition, started, firstReviewed }) => ({
        borosCommit: condition,
        ...countStreams(started, firstReviewed, contenders),
      }),
    ),
    byFirstPlanSize: groupStreamsByFirstPlanSize(inTime).map(({ firstPlanSteps, planned }) => ({
      firstPlanSteps,
      ...countStreams(planned, planned, contenders),
    })),
  };
}

function sortStreamsByEnding(inTime: readonly (readonly StoredEvent[])[]) {
  const parked: Partial<Record<ParkReason, number>> = {};
  const merged: (readonly StoredEvent[])[] = [];
  let open = 0;
  let divided = 0;
  for (const history of inTime) {
    const state = stateOf(history);
    if (state.status === "merged") merged.push(history);
    else if (state.status === "parked") parked[state.reason] = (parked[state.reason] ?? 0) + 1;
    else if (state.status === "divided") divided += 1;
    else open += 1;
  }
  return { merged, parked, open, divided };
}

function countStreams(
  inTime: readonly (readonly StoredEvent[])[],
  firstReviewed: readonly (readonly StoredEvent[])[],
  contenders: number,
): StreamsReport {
  const { merged, parked, open, divided } = sortStreamsByEnding(inTime);
  const verdicts = firstReviewed.flatMap((history) => firstVerdict(history) ?? []);
  const steps = inTime.map(stepsOf);
  const doubts = inTime.map(doubtsOf);
  const owner = inTime.map(ownerStepsOf);
  const sum = (values: readonly number[]) => values.reduce((total, value) => total + value, 0);
  return {
    streams: inTime.length,
    merged: merged.length,
    mergedChangedNothing: merged.filter(changedNothing).length,
    open,
    divided,
    parked,
    sessionsPerMerged: medianOf(merged.map(sessionsIn)),
    tokensPerMerged: medianOf(merged.map((history) => totalTokens(usageOf(history)))),
    costMicroUsdPerMerged: medianOf(merged.map((history) => usageOf(history).costMicroUsd)),
    msToMerge: medianOf(merged.map(msFromOpeningToEntry)),
    usage: inTime.reduce((total, history) => addUsage(total, usageOf(history)), NO_USAGE),
    reviewed: verdicts.length,
    approvedAtFirstReading: verdicts.filter((verdict) => verdict === "approved").length,
    ladder: ladderOf(inTime, contenders),
    steps: sum(steps.map((each) => each.sealed)),
    stepsAtFirstRun: sum(steps.map((each) => each.atFirstRun)),
    planned: inTime.filter((history) => eventsOfType(history, "PlanningStarted") > 0).length,
    planningsFailed: sum(inTime.map((history) => eventsOfType(history, "PlanningFailed"))),
    gatesAskedAgain: sum(doubts.map((each) => each.askedAgain)),
    gateRefusalsNotRepeated: sum(doubts.map((each) => each.notRepeated)),
    sessionsOnOtherRoute: sum(inTime.map(sessionsInPlace)),
    owner: {
      resumed: sum(owner.map((each) => each.resumed)),
      authorized: sum(owner.map((each) => each.authorized)),
      cancelled: sum(owner.map((each) => each.cancelled)),
      streams: owner.filter(steppedIn).length,
    },
    mergedWithoutOwner: merged.filter((history) => !steppedIn(ownerStepsOf(history))).length,
    rework: countReworkOfStreams(inTime, merged),
    reviewsByChangeRead: countReviewsByChangeRead(inTime),
  };
}
