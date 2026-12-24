import type { Instant } from "../shared/instant.ts";
import type { StreamEvent } from "./events.ts";
import type { Place } from "./place.ts";
import type { Assumptions, CommitId, ParkReason, Plan } from "./plan.ts";
import type { Judges, Tier } from "./risk.ts";
import type { Diagnosis, Feedback, GateFailure, Route, RuntimeName } from "./run.ts";

/**
 * What came of asking why a step keeps failing: the diagnosis, or none, while whoever was asked has
 * not answered and when it failed or ended without one. Either way the step was asked about, and is
 * not asked about again.
 */
export type Diagnosed = ({ readonly kind: "found" } & Diagnosis) | { readonly kind: "missing" };

/** Where a stream is in its plan, and what its runs left behind so far. */
export type Progress = {
  readonly intent: string;
  readonly plan: Plan;
  /**
   * What its planners took for granted where the intent did not say, the first plan's before those
   * of each new plan. Empty when nobody recorded any: its author wrote the steps, or its log is older.
   */
  readonly assumptions: Assumptions;
  readonly step: number;
  readonly attempt: number;
  /** What the runs of the stream cost so far, in millionths of a dollar. */
  readonly spentMicroUsd: number;
  /** The session that the last run of this step left, when the runtime keeps sessions. */
  readonly session: string | undefined;
  /** Why the last run of this step that finished was not enough. */
  readonly feedback: Feedback | undefined;
  /** Whether the last run of this step was cut short, so the next one goes on from its work. */
  readonly interrupted: boolean;
  /** Whether the stream was handed to the rescue route. It is handed once and stays there. */
  readonly rescued: boolean;
  /** How many reviews the change of the stream had so far. */
  readonly reviewRound: number;
  /** A refusal of the gates of this stream that did not repeat when they were asked again on the same work. */
  readonly flaked: GateFailure | undefined;
  /** What came of the diagnosis of this step. Nothing when none was asked since the step was planned. */
  readonly diagnosis: Diagnosed | undefined;
  /** The contender of the policy that the stream was handed to, counted from zero. Like the rescue, it keeps the stream. */
  readonly contender: number | undefined;
  /** Whether the work that `feedback` speaks of was put aside: the next run starts again from the last commit that passed. */
  readonly startsClean: boolean;
  /** How many times the stream got a new plan of what was left. */
  readonly replans: number;
  /**
   * Whether every step was sealed once. From then on a run repairs a change that is committed, for
   * a review that found problems, a trunk that took the same lines first or a trunk that moved under
   * it and broke it, and its step is not started again.
   */
  readonly allSealed: boolean;
} & Asked &
  Aside;

/** The number of the last thing the stream asked of the outside world. A report must name it to count. */
type Asked = { readonly ask: number };

/**
 * The holds of runtimes that the stream learnt of and does not wait for now: of the route of a role
 * that it went on without, on the route that the role names to use while it is held, and of a route
 * it came back from. The scheduler is told of each until its instant passes, so that no work of
 * the stream asks a held route first. A stream that never went on without its route keeps none.
 */
type Aside = { readonly otherHolds: readonly Hold[] };

/**
 * The refusals of the gates that do not count yet against the work as it is: after each of them the
 * gates were asked again.
 */
type Doubted = { readonly doubts: readonly GateFailure[] };

/**
 * A runtime that cannot take work before an instant, as told by the run it refused. With a model,
 * only the routes to that model of the runtime wait. Without one, every route of the runtime does.
 * A stream that waits for a route of a role that names another to use while it is held goes there.
 */
export type Hold = {
  readonly runtime: RuntimeName;
  readonly model?: string;
  readonly until: Instant;
  /** What the runtime said when it refused. */
  readonly why: string;
};

/** What a stream with an intent and no plan yet keeps. */
export type Unplanned = {
  readonly intent: string;
  /** What its plannings cost so far, in millionths of a dollar. */
  readonly spentMicroUsd: number;
  /** How many times its planning ended without a plan. */
  readonly failures: number;
} & Asked &
  Aside;

/**
 * What a stream keeps while the strongest rungs of the ladder are asked for: who was asked, the
 * failure that the step could not get past, and the hold when the one asked could not take the work.
 */
type Climbing = {
  readonly route: Route;
  /** The route of the rung that `route` stands in for while it is held. Nothing when `route` is its own. */
  readonly standsInFor: Route | undefined;
  readonly failure: Feedback;
  readonly hold: Hold | undefined;
} & Progress;

/**
 * A stream that has work ahead of it and that nobody told to stop. Each status says what the stream
 * is waiting for:
 * - `queued`: the scheduler, to start its planning. With a `hold`, not before its runtime takes work again.
 * - `planning`: an agent, to turn the intent into steps
 * - `ready`: the scheduler, to start the step. With a `hold`, not before its runtime takes work again.
 * - `running`: an agent, to finish the run
 * - `verifying`: the gates of the step. With `doubts`, once more: they refused the work and are asked again.
 * - `diagnosing`: an agent, to say why the step keeps failing. With a `hold`, not before its runtime takes work again.
 * - `replanning`: an agent, to plan again what is left. With a `hold`, not before its runtime takes work again.
 * - `sealing`: the commit of the step
 * - `assessing`: the list of what the stream changed, to know how much proof it needs
 * - `reviewing`: another model, to read the change. With a `hold`, not before its runtime takes work again.
 * - `integrating`: the trunk, to take the stream
 * - `reverifying`: the gates again, because the stream was rebased
 *
 * A stream with a `hold` whose role names a route to use while its own is held does not wait: its
 * work goes to that route, unless that one is held too.
 */
export type Steady =
  | ({ readonly status: "queued"; readonly hold: Hold | undefined } & Unplanned)
  | ({ readonly status: "planning"; readonly route: Route } & Unplanned)
  | ({ readonly status: "ready"; readonly hold: Hold | undefined } & Progress)
  | ({ readonly status: "running"; readonly route: Route } & Progress)
  | ({ readonly status: "verifying" } & Doubted & Progress)
  | ({ readonly status: "diagnosing" } & Climbing)
  | ({ readonly status: "replanning" } & Climbing)
  | ({ readonly status: "sealing" } & Progress)
  | ({ readonly status: "assessing"; readonly head: CommitId } & Progress)
  | ({
      readonly status: "reviewing";
      readonly head: CommitId;
      readonly tier: Tier;
      /** What set the tier, for whoever is asked to let the change in. */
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
  | ({ readonly status: "reverifying"; readonly head: CommitId } & Doubted & Progress);

/**
 * A stream while an agent works for it: its planning, a run of a step, the diagnosis of a step, a
 * new plan of what is left or the review of its change.
 */
export type AtWork = Extract<
  Steady,
  { readonly status: "planning" | "running" | "diagnosing" | "replanning" | "reviewing" }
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
  | { readonly status: "merged"; readonly commit: CommitId }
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

/** The state of a stream: what it is doing, and where the record of its change is seen. */
export type StreamState = Doing & Recorded;

export type StreamStatus = StreamState["status"];

/** The state of a stream that has no event yet. */
export const ABSENT: StreamState = { status: "absent" };

/** Statuses in which work is under way and holds one of the places the policy allows. */
const IN_FLIGHT: ReadonlySet<StreamStatus> = new Set([
  "planning",
  "running",
  "verifying",
  "diagnosing",
  "replanning",
  "sealing",
  "assessing",
  "reviewing",
  "integrating",
  "reverifying",
  "stopping",
]);

/** Statuses in which an agent works for the stream. */
const AT_WORK: ReadonlySet<StreamStatus> = new Set([
  "planning",
  "running",
  "diagnosing",
  "replanning",
  "reviewing",
]);

/**
 * Statuses in which a stream waits for no work and holds no place. A merged stream never moves
 * again. A parked one moves only when someone who answers for it takes it up again or lets its
 * change in.
 */
const OVER: ReadonlySet<StreamStatus> = new Set(["merged", "parked", "inconsistent"]);

/** Statuses that are not of a stream with work ahead of it. */
const NOT_UNFINISHED: ReadonlySet<StreamStatus> = new Set(["absent", ...OVER]);

export function isInFlight(state: StreamState): boolean {
  return IN_FLIGHT.has(state.status);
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

type Parked = Extract<StreamState, { status: "parked" }>;

/** Why a parked stream stopped first. A cancel that came after does not change what going on means. */
export function stoppedFor(state: Parked): ParkReason {
  return state.cancelledFrom ?? state.reason;
}

/** Whether the change of a parked stream would enter the trunk without an authorization if it went on. */
export function needsAuthorization(state: Parked): boolean {
  return stoppedFor(state) === "needs_authorization";
}

/** The progress of a stream, without what belongs to one status only. */
export function progressOf(state: Progress): Progress {
  const { intent, plan, assumptions, step, attempt, spentMicroUsd, session, feedback, interrupted } = state;
  const { rescued, reviewRound, flaked, diagnosis, contender, startsClean, replans, allSealed, ask } = state;
  const { otherHolds } = state;
  return {
    intent,
    plan,
    assumptions,
    step,
    attempt,
    spentMicroUsd,
    session,
    feedback,
    interrupted,
    rescued,
    reviewRound,
    flaked,
    diagnosis,
    contender,
    startsClean,
    replans,
    allSealed,
    ask,
    otherHolds,
  };
}
