import type { NamesOfParts, PartOfRequest } from "../plan/part.ts";
import type { CauseLiesIn } from "../plan/part-of-boros.ts";
import type { Place } from "../plan/place.ts";
import type { CommitId, ParkReason } from "../plan/plan.ts";
import type { Judges, Tier } from "../plan/risk.ts";
import type { AttemptsExhaustedFailure, Feedback, GateFailure, Route, StepFailure } from "../plan/run.ts";
import type { Forecast } from "../policy/forecast.ts";
import type { Instant } from "../shared/instant.ts";
import type { StreamEvent } from "./events.ts";
import type { Aside, Asked, Hold, MayHaveGivenPlace, Progress, RunUnderWay } from "./progress.ts";
import type { OutsideCause } from "./refused-round.ts";

/**
 * The refusals of the gates that do not count yet against the work as it is: after each of them the
 * gates were asked again.
 */
type Doubted = { readonly doubts: readonly GateFailure[] };

export type { Hold } from "./progress.ts";

/**
 * A round of gates that is under way. `awaits` says which part of it: the `gates` of this machine
 * or, once those passed, the `checks` at the remote, which are all that is left of the round and
 * run on no part of this machine. A round that is asked again starts over, at the gates.
 */
type Judged = { readonly awaits: "gates" | "checks" } & Doubted;

/** What a stream with an intent and no plan yet keeps. */
export type Unplanned = {
  readonly intent: string;
  /** What its plannings cost so far, in millionths of a dollar. */
  readonly spentMicroUsd: number;
  /** How many times its planning ended without a plan. */
  readonly failures: number;
  readonly wasRequestCalledInvalid: boolean;
} & Asked &
  Aside;

/**
 * What a stream keeps while the strongest rungs of the ladder are asked for: who was asked, the
 * failure that the step could not get past, and the hold when the one asked could not take the work.
 */
type Climbing<Failure extends Feedback> = {
  readonly route: Route;
  /** The route of the rung that `route` stands in for while it is held. Nothing when `route` is its own. */
  readonly standsInFor: Route | undefined;
  readonly failure: Failure;
  readonly hold: Hold | undefined;
} & Progress;

type WaitingForChecksOfWholeChange = {
  readonly status: "checking";
  readonly head: CommitId;
} & Doubted &
  Progress;

type AskingAnalyst = {
  readonly status: "analyzing";
  readonly route: Route;
  readonly standsInFor: Route | undefined;
  readonly failures: number;
  readonly refused: string | undefined;
  readonly hold: Hold | undefined;
} & Progress;

export type AnalyzingPastForecast = AskingAnalyst & {
  readonly question: "past_forecast";
  readonly forecast: Forecast;
  readonly holdOfRun: Hold | undefined;
};

export type AnalyzingAtLadderEnd = AskingAnalyst & {
  readonly question: "ladder_end";
  readonly failure: AttemptsExhaustedFailure;
  readonly endedAt: WhereLadderEnds;
  readonly holdOfRun?: never;
};

/**
 * A stream that has work ahead of it and that nobody told to stop. Each status says what the stream
 * is waiting for:
 * - `queued`: the scheduler, to start its planning. With a `hold`, not before its runtime takes work again.
 * - `planning`: an agent, to turn the intent into steps
 * - `ready`: the scheduler, to start the step. With a `hold`, not before its runtime takes work again.
 * - `running`: an agent, to finish the run
 * - `verifying`: the gates of the step. With `doubts`, once more: they refused the work and are asked again.
 *   `awaits` says which part of the round is under way: the `gates` of this machine or, once they
 *   passed, only the `checks` at the remote, for which the stream holds no place.
 * - `diagnosing`: an agent, to say why the step keeps failing. With a `hold`, not before its runtime takes work again.
 * - `replanning`: an agent, to plan again what is left. With a `hold`, not before its runtime takes work again.
 * - `sealing`: the commit of the step
 * - `assessing`: the list of what the stream changed, to know how much proof it needs
 * - `reviewing`: another model, to read the change. With a `hold`, not before its runtime takes work again.
 * - `integrating`: the trunk, to take the stream
 * - `reverifying`: the gates again, because the stream was rebased. `awaits` says the same as in `verifying`.
 *
 * A stream with a `hold` whose role names a route to use while its own is held does not wait: its
 * work goes to that route, unless that one is held too.
 */
export type Steady =
  | ({ readonly status: "queued"; readonly hold: Hold | undefined } & Unplanned)
  | ({ readonly status: "planning"; readonly route: Route } & Unplanned)
  | ({ readonly status: "ready"; readonly hold: Hold | undefined } & Progress & MayHaveGivenPlace)
  | ({ readonly status: "running" } & RunUnderWay & Progress)
  | ({ readonly status: "verifying" } & Judged & Progress)
  | ({ readonly status: "diagnosing" } & Climbing<StepFailure>)
  | ({ readonly status: "replanning"; readonly holdOfRun: Hold | undefined } & Climbing<Feedback>)
  | AnalyzingPastForecast
  | AnalyzingAtLadderEnd
  | ({ readonly status: "sealing" } & Progress)
  | WaitingForChecksOfWholeChange
  | ({ readonly status: "assessing"; readonly head: CommitId } & Progress)
  | ({
      readonly status: "reviewing";
      readonly head: CommitId;
      readonly tier: Tier;
      readonly because: string;
      /** What of its own judges the change touches, for the reviewer to look at first. */
      readonly judges: Judges | undefined;
      readonly reviewer: Route;
      /** The route of the reviewer that `reviewer` stands in for while it is held. Nothing when `reviewer` is its own. */
      readonly standsInFor: Route | undefined;
      /** How many times this review was asked and ended without a verdict. */
      readonly failures: number;
      /** Set when the reviewer could not take the work: the review is asked again after it. */
      readonly hold: Hold | undefined;
    } & Progress)
  | ({ readonly status: "integrating"; readonly head: CommitId } & Progress)
  | ({ readonly status: "reverifying"; readonly head: CommitId } & Judged & Progress)
  | ({ readonly status: "proving"; readonly head: CommitId } & Doubted & Progress);

export type WhereLadderEnds = Extract<
  Steady,
  {
    readonly status:
      | "running"
      | "verifying"
      | "checking"
      | "diagnosing"
      | "integrating"
      | "proving"
      | "replanning";
  }
>;

/**
 * A stream while an agent works for it: its planning, a run of a step, the diagnosis of a step, a
 * new plan of what is left or the review of its change.
 */
export type AtWork = Extract<
  Steady,
  { readonly status: "planning" | "running" | "diagnosing" | "replanning" | "analyzing" | "reviewing" }
>;

/**
 * A stream that was told to stop while an agent worked for it. It waits for the last word of that
 * work, which says what it consumed, under the same number as before. Then it is parked.
 */
export type Stopping = {
  readonly status: "stopping";
  /** Why it was told to stop, in the words of whoever said so. */
  readonly why: string;
  readonly at: AtWork;
} & Asked;

/** A stream that has work ahead of it. */
export type Unfinished = Steady | Stopping;

export type TrunkReading =
  | { readonly kind: "asked"; readonly reading: number }
  | { readonly kind: "read"; readonly verdict: "green" | "red" | "unread" };

/**
 * What a stream is doing. Besides the statuses of a stream with work ahead of it:
 * - `absent`: nothing. It has no event yet.
 * - `merged`: nothing. Its change is in the trunk.
 * - `parked`: nothing. It is over, unless whoever answers for it takes it up again or lets its
 *   change in. Nothing is asked on its behalf, and nobody is asked.
 * - `inconsistent`: nothing. Its log holds an event that could not follow the previous ones, or
 *   one that could not be read at all.
 */
type Doing =
  | { readonly status: "absent" }
  | Unfinished
  | { readonly status: "merged"; readonly commit: CommitId; readonly trunk: TrunkReading }
  | { readonly status: "divided"; readonly parts: NamesOfParts }
  | {
      readonly status: "parked";
      readonly reason: ParkReason;
      readonly detail: string;
      /** Where the stream was when it stopped, which is where it goes on from if it is taken up again. */
      readonly at: Steady;
      /**
       * Set when the stream was parked already when it was cancelled: why it had stopped then. Going
       * on means what it meant before the cancel, and a change that waited for an authorization
       * still waits for one.
       */
      readonly cancelledFrom?: ParkReason;
      readonly causeLiesIn?: CauseLiesIn;
      readonly borosCommit?: CommitId;
      readonly outsideCause?: OutsideCause;
    }
  | {
      readonly status: "inconsistent";
      /** The event that could not follow. Nothing when it could not be read: nobody knows what it was. */
      readonly event: StreamEvent["type"] | undefined;
      readonly previous: StreamStatus;
    };

/**
 * Where the record of the change of a stream is seen, where its project is read: the last place
 * that the log names. A stream keeps it whatever becomes of it, and one whose change has no record
 * has none.
 */
type Recorded = { readonly record?: Place };

type OpenedForPart = { readonly part?: PartOfRequest };

type SaidUrgent = { readonly urgent?: true };

export type StreamState = Doing & Recorded & OpenedForPart & SaidUrgent;

export type StreamStatus = StreamState["status"];

/** The state of a stream that has no event yet. */
export const ABSENT: StreamState = { status: "absent" };

/** Statuses in which a stream waits for the answer to something it asked for. */
const IN_FLIGHT: ReadonlySet<StreamStatus> = new Set([
  "planning",
  "running",
  "verifying",
  "diagnosing",
  "replanning",
  "analyzing",
  "sealing",
  "checking",
  "assessing",
  "reviewing",
  "integrating",
  "reverifying",
  "proving",
  "stopping",
]);

/** Statuses in which an agent works for the stream. */
const AT_WORK: ReadonlySet<StreamStatus> = new Set([
  "planning",
  "running",
  "diagnosing",
  "replanning",
  "analyzing",
  "reviewing",
]);

const WHERE_LADDER_ENDS: ReadonlySet<StreamStatus> = new Set([
  "running",
  "verifying",
  "checking",
  "diagnosing",
  "integrating",
  "proving",
  "replanning",
]);

/**
 * Statuses in which a stream waits for no work and holds no place. A merged stream never moves
 * again. A parked one moves only when someone who answers for it takes it up again or lets its
 * change in.
 */
const OVER: ReadonlySet<StreamStatus> = new Set(["merged", "divided", "parked", "inconsistent"]);

/** Statuses that are not of a stream with work ahead of it. */
const NOT_UNFINISHED: ReadonlySet<StreamStatus> = new Set(["absent", ...OVER]);

export function isInFlight(state: StreamState): boolean {
  return IN_FLIGHT.has(state.status);
}

export function wantsPlace(state: StreamState, now: Instant): boolean {
  switch (state.status) {
    case "verifying":
    case "reverifying":
      return state.awaits === "gates";
    case "checking":
      return false;
    case "diagnosing":
    case "replanning":
    case "analyzing":
    case "reviewing":
      return state.hold === undefined || state.hold.until <= now;
    default:
      return isInFlight(state);
  }
}

export function isOver(state: StreamState): boolean {
  return OVER.has(state.status);
}

export function isUnfinished(state: StreamState): state is Unfinished {
  return !NOT_UNFINISHED.has(state.status);
}

export function isAtWork(state: StreamState): state is AtWork {
  return AT_WORK.has(state.status);
}

export function isWhereLadderEnds(state: StreamState): state is WhereLadderEnds {
  return WHERE_LADDER_ENDS.has(state.status);
}

export function holdWaitedOutBy(state: AtWork): Hold | undefined {
  const workThatMayCarryAHold: { readonly status: StreamStatus; readonly hold?: Hold | undefined } = state;
  return workThatMayCarryAHold.hold;
}

type Parked = Extract<StreamState, { status: "parked" }>;

/** Why a parked stream stopped first. A cancel that came after does not change what going on means. */
export function stoppedFor(state: Pick<Parked, "reason" | "cancelledFrom">): ParkReason {
  return state.cancelledFrom ?? state.reason;
}

export function isParkedAsAfterEnded(state: StreamState): boolean {
  return state.status === "parked" && state.reason === "after_ended";
}

export function isCancelledOrToldToStop(state: StreamState): boolean {
  return state.status === "stopping" || (state.status === "parked" && state.reason === "cancelled");
}

export function canWaitOnNamedStreams(state: StreamState): boolean {
  return state.status === "queued" || state.status === "ready" || isParkedAsAfterEnded(state);
}

export function isWaitingAfterGivingPlace(state: StreamState): boolean {
  return state.status === "ready" && state.gavePlace !== undefined;
}

export function isUrgent(state: StreamState): boolean {
  return state.urgent === true;
}

export function canUrgencyBeSaid(state: StreamState): boolean {
  return isUnfinished(state) || state.status === "parked" || state.status === "divided";
}

/** Whether the change of a parked stream would enter the trunk without an authorization if it went on. */
export function needsAuthorization(state: Parked): boolean {
  return stoppedFor(state) === "needs_authorization";
}
