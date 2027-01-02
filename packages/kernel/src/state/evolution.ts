import type { PurposeReachingRemote } from "../plan/plan.ts";
import type { Route } from "../plan/run.ts";
import type { StreamEvent } from "./events.ts";
import { holdOn, rememberLatestHold } from "./held.ts";
import { type Hold, type Progress, progressWithoutStatusFields } from "./progress.ts";
import type {
  AnalyzingAtLadderEnd,
  StreamState,
  StreamStatus,
  UnheldRound,
  WhereLadderEnds,
} from "./state.ts";

/** What the rules that apply an event to a stream share. */

export type StateIn<Status extends StreamStatus> = Extract<StreamState, { status: Status }>;
export type EventOf<Type extends StreamEvent["type"]> = Extract<StreamEvent, { type: Type }>;
export function isIn<Status extends StreamStatus>(
  state: StreamState,
  status: Status,
): state is StateIn<Status> {
  return state.status === status;
}

/** The log holds an event that cannot follow the state. The stream stops and says which one. */
export function inconsistent(state: StreamState, event: StreamEvent): StreamState {
  return { status: "inconsistent", event: event.type, previous: state.status };
}

/**
 * The log holds, after the events that gave this state, one that cannot be read. The stream stops
 * there, as it does at an event that cannot follow: whatever comes after an event that nobody read
 * means nothing, and a stream in this state takes no command.
 */
export function unreadable(state: StreamState): StreamState {
  return { status: "inconsistent", event: undefined, previous: state.status };
}

/** Applies `next` when the stream is in the status the event expects. Otherwise the log is inconsistent. */
export function from<Status extends StreamStatus>(
  state: StreamState,
  status: Status,
  event: StreamEvent,
  next: (state: StateIn<Status>) => StreamState,
): StreamState {
  return isIn(state, status) ? next(state) : inconsistent(state, event);
}

export type UnheldRoundBesideChecks = StateIn<"reverifying"> & { readonly unheld: UnheldRound };

export function isUnheldRoundBesideChecks(state: StreamState): state is UnheldRoundBesideChecks {
  return state.status === "reverifying" && state.unheld !== undefined;
}

export function areBothRoundsAwaited(state: StreamState): state is UnheldRoundBesideChecks {
  return isUnheldRoundBesideChecks(state) && !state.unheld.hasPassed;
}

export function isUnheldRoundAwaited(
  state: StreamState,
): state is StateIn<"proving"> | UnheldRoundBesideChecks {
  return isIn(state, "proving") || areBothRoundsAwaited(state);
}

export function leaveUnheldRoundAlone(
  state: StateIn<"proving"> | UnheldRoundBesideChecks,
): StateIn<"proving"> {
  const { doubts } = state.status === "proving" ? state : state.unheld;
  return { ...progressWithoutStatusFields(state), status: "proving", head: state.head, doubts };
}

export function isOwedRoundAwaited(
  state: StreamState,
): state is StateIn<"checking"> & { readonly oncePassed: "trunk" } {
  return state.status === "checking" && state.oncePassed === "trunk";
}

type ChecksAwaitedNow = { readonly purpose: PurposeReachingRemote; readonly ask: number };

export function findChecksAwaitedBy(state: StreamState): ChecksAwaitedNow | undefined {
  if (state.status === "checking") return { purpose: "change", ask: state.ask };
  if (state.status === "verifying" && state.awaits === "checks") return { purpose: "step", ask: state.ask };
  if (state.status === "reverifying" && state.awaits === "checks") {
    return { purpose: "integration", ask: state.ask };
  }
  return undefined;
}

/**
 * A stream whose change may enter the trunk. It keeps where it was in its work: when the trunk
 * changed the same lines first, the stream goes back to an agent with all of it.
 */
export function towardsTheTrunk(
  state: StateIn<"checking" | "assessing" | "reviewing" | "reverifying" | "proving">,
): StreamState {
  return { ...progressWithoutStatusFields(state), status: "integrating", head: state.head };
}

export function whereLadderEnded(analyzing: AnalyzingAtLadderEnd): WhereLadderEnds {
  const { endedAt, spentMicroUsd, movement, ask, otherHolds, wasRequestCalledInvalid } = analyzing;
  return { ...endedAt, spentMicroUsd, movement, ask, otherHolds, wasRequestCalledInvalid };
}

type PostponedEvent = EventOf<
  | "PlanningPostponed"
  | "RunPostponed"
  | "DiagnosisPostponed"
  | "ReplanningPostponed"
  | "AnalystPostponed"
  | "ReviewPostponed"
>;

/** The hold that work put off leaves: of the model that the event names, or of the whole runtime. */
export function holdOf(event: PostponedEvent): Hold {
  const { runtime, model, until, why } = event;
  return { runtime, ...(model === undefined ? {} : { model }), until, why };
}

/**
 * The holds that a stream keeps aside once its work started. A stream that starts on the route that
 * stands in for its own, or that stood in before, keeps the hold it waited for: the scheduler is
 * still told of it. Any other starts on a route that took work, and keeps nothing more than it had.
 */
export function keptAtStart(
  waiting: { readonly hold: Hold | undefined; readonly otherHolds: readonly Hold[] },
  standsInFor: Route | undefined,
): readonly Hold[] {
  const { hold, otherHolds } = waiting;
  return standsInFor === undefined && otherHolds.length === 0
    ? otherHolds
    : rememberLatestHold(otherHolds, hold);
}

/** Who a rung or a review asks after an ask was put off, the route that one stands in for, and the holds it knows. */
type Asking = {
  readonly asked?: Route;
  readonly standsInFor?: Route | undefined;
  readonly hold: Hold | undefined;
  readonly otherHolds?: readonly Hold[];
};

/**
 * What changes once an ask was put off. Most often only the hold: the same route is asked, once
 * the instant it gave has passed. An event that moves the ask sends it to the route it names, and
 * the hold of the route left goes aside: the next ask waits for the hold known of the route it
 * goes to, when there is one.
 */
export function afterPutOff(
  aside: readonly Hold[],
  event: EventOf<"DiagnosisPostponed" | "ReplanningPostponed" | "AnalystPostponed" | "ReviewPostponed">,
  holdOfRun?: Hold,
): Asking {
  const refused = holdOf(event);
  const moved = event.movesTo;
  if (moved === undefined) return { hold: refused };
  const otherHolds = rememberLatestHold(aside, refused);
  const hold = holdOn(rememberLatestHold(otherHolds, holdOfRun), moved.route);
  return { asked: moved.route, standsInFor: moved.standsInFor, hold, otherHolds };
}

type WaitingWithNoSessionNext = StateIn<
  "verifying" | "sealing" | "checking" | "assessing" | "reviewing" | "integrating" | "reverifying" | "proving"
>;

const HAS_NO_SESSION_NEXT: Readonly<Record<StreamState["status"], boolean>> = {
  absent: false,
  queued: false,
  planning: false,
  ready: false,
  running: false,
  verifying: true,
  diagnosing: false,
  replanning: false,
  analyzing: false,
  sealing: true,
  checking: true,
  assessing: true,
  reviewing: true,
  integrating: true,
  reverifying: true,
  proving: true,
  stopping: false,
  merged: false,
  divided: false,
  parked: false,
  inconsistent: false,
};

export function isWaitingWithNoSessionNext(
  state: StreamState,
): state is StreamState & WaitingWithNoSessionNext {
  return HAS_NO_SESSION_NEXT[state.status];
}

export function findPlannedWork(state: StreamState): Progress | undefined {
  const work = state.status === "parked" ? state.at : state;
  return "plan" in work ? work : undefined;
}
