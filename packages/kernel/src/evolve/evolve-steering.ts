import type { ParkReason } from "../plan/plan.ts";
import { resumeForOutsideTry } from "../retry/outside-try.ts";
import { resumeParkedStream } from "../retry/resume.ts";
import type { StreamEvent } from "../state/events.ts";
import { type EventOf, from, inconsistent, whereLadderEnded } from "../state/evolution.ts";
import { forgetInvalidRequest } from "../state/invalid-request.ts";
import { NOT_GIVING_PLACE } from "../state/progress.ts";
import { NO_OUTSIDE_TRIES } from "../state/refused-round.ts";
import {
  canUrgencyBeSaid,
  canWaitOnNamedStreams,
  isAtWork,
  isUnfinished,
  needsAuthorization,
  type Parked,
  type Steady,
  type StreamState,
  stoppedFor,
  type Unfinished,
} from "../state/state.ts";

/** What becomes of a stream that stops, is told to stop, is taken up again or is let in. */

/**
 * What a stream keeps of where it stopped: all of it but what was let in. Whatever made it stop is
 * new since that word, so a stream taken up again carries none forward.
 */
export function keptAt(whereStopped: Steady): Steady {
  return "letIn" in whereStopped ? { ...whereStopped, letIn: undefined } : whereStopped;
}

function forgetRefusedRoundOfCutRun(whereStopped: Steady): Steady {
  return whereStopped.status === "running" ? { ...whereStopped, refusedRound: undefined } : whereStopped;
}

function withoutNamedPartOfBoros(takenUp: Steady): Steady {
  return "partOfBoros" in takenUp ? { ...takenUp, partOfBoros: undefined } : takenUp;
}

function forgetTriesOfStopOutside(parked: Parked): Steady {
  const { at } = parked;
  const isStoppedOutside = stoppedFor(parked) === "blocked_outside" && "outsideTries" in at;
  return isStoppedOutside ? { ...at, outsideTries: NO_OUTSIDE_TRIES } : at;
}

function takeUpAsEventSays(parked: Parked, event: EventOf<"StreamResumed">): Steady | undefined {
  if (event.outsideTry !== undefined) return resumeForOutsideTry(parked, event.outsideTry);
  const at = forgetTriesOfStopOutside(parked);
  return resumeParkedStream({ ...parked, at }, event.repair === true);
}

function whereStreamStopped(state: Unfinished, reason: ParkReason): Steady {
  if (state.status === "stopping") return state.at;
  const isAtLadderEnd = state.status === "analyzing" && state.question === "ladder_end";
  return isAtLadderEnd && reason === "attempts_exhausted" ? whereLadderEnded(state) : state;
}

/**
 * A stream with work ahead of it may be parked at any moment: while work is under way, or when it
 * would need a run it cannot pay for. It keeps where it stopped. A parked stream that is cancelled
 * stays where it is, with the words of whoever cancelled it, and keeps why it had stopped: going on
 * means the same, and a change that was waiting for an authorization still needs one.
 */
export function afterParked(state: StreamState, event: EventOf<"StreamParked">): StreamState {
  if (state.status === "parked" && event.reason === "cancelled") {
    const { at } = state;
    return {
      status: "parked",
      reason: event.reason,
      detail: event.detail,
      at,
      cancelledFrom: stoppedFor(state),
    };
  }
  if (state.status === "parked" && state.reason === "after_ended" && event.reason === "after_ended") {
    return { ...state, detail: event.detail };
  }
  if (!isUnfinished(state)) return inconsistent(state, event);
  const { reason, detail, causeLiesIn, borosCommit, outsideCause } = event;
  const at = forgetRefusedRoundOfCutRun(keptAt(whereStreamStopped(state, reason)));
  return {
    status: "parked",
    reason,
    detail,
    at,
    ...(causeLiesIn === undefined ? {} : { causeLiesIn }),
    ...(borosCommit === undefined ? {} : { borosCommit }),
    ...(outsideCause === undefined ? {} : { outsideCause }),
  };
}

/** A stream that an agent works for is told to stop: it waits, under the same number, for the last word of that work. */
export function afterStopping(state: StreamState, event: EventOf<"StreamStopping">): StreamState {
  if (!isAtWork(state)) return inconsistent(state, event);
  const at = state.status === "running" ? state : { ...state, ...NOT_GIVING_PLACE };
  return { status: "stopping", why: event.why, at, ask: state.ask };
}

/**
 * The work that was told to stop said its last word. What it consumed is added to what the stream
 * spent, and a run leaves its session. The next event parks the stream where that work was.
 */
export function afterWorkStopped(state: StreamState, event: EventOf<"WorkStopped">): StreamState {
  return from(state, "stopping", event, ({ at }) => {
    const spentMicroUsd = at.spentMicroUsd + event.usage.costMicroUsd;
    if (at.status !== "running") {
      return { ...at, spentMicroUsd, sessionLeft: event.session ?? at.sessionLeft };
    }
    return { ...at, spentMicroUsd, session: event.session ?? at.session };
  });
}

/**
 * A parked stream goes on from where it stopped. Not one whose change is above what its request
 * lets in: no log may let a change in by taking its stream up again.
 */
export function afterResumed(state: StreamState, event: EventOf<"StreamResumed">): StreamState {
  return from(state, "parked", event, (parked) => {
    if (needsAuthorization(parked)) return inconsistent(parked, event);
    const at = forgetInvalidRequest(parked.at);
    const resumed = takeUpAsEventSays({ ...parked, at }, event);
    if (resumed === undefined) return inconsistent(parked, event);
    const takenUp = withoutNamedPartOfBoros(resumed);
    if (event.orderedToGoOn === undefined) return takenUp;
    return takenUp.status === "ready" ? { ...takenUp, orderToGoOn: "stands" } : inconsistent(parked, event);
  });
}

/**
 * The commit that was let in goes on to where it was going: nothing else was missing. The stream
 * keeps what was let in, when the event says it: a log written before boros kept it does not, and
 * that word holds for that commit alone.
 */
export function afterAuthorized(state: StreamState, event: EventOf<"StreamAuthorized">): StreamState {
  return from(state, "parked", event, (parked) => {
    const { at } = parked;
    if (parked.reason !== "needs_authorization" || !("head" in at) || at.head !== event.head) {
      return inconsistent(parked, event);
    }
    if (event.tier === undefined) return at;
    return { ...at, letIn: { head: event.head, tier: event.tier, judges: event.judges } };
  });
}

/**
 * The repair of a change that was let in goes on to the trunk under that word. It keeps what was
 * let in: should the trunk take other work first again, the next repair is compared with the change
 * that the owner looked at, and not with this one.
 */
export function afterAuthorizationHeld(state: StreamState, event: EventOf<"AuthorizationHeld">): StreamState {
  return from(state, "integrating", event, (integrating) => {
    const held = integrating.head === event.head && integrating.letIn?.head === event.from;
    return held ? integrating : inconsistent(integrating, event);
  });
}

export function afterNameReplaced(state: StreamState, event: EventOf<"AfterReplaced">): StreamState {
  return canWaitOnNamedStreams(state) ? state : inconsistent(state, event);
}

export function afterUrgency(
  state: StreamState,
  event: EventOf<"UrgencySaid" | "UrgencyTakenBack">,
): StreamState {
  return canUrgencyBeSaid(state) ? state : inconsistent(state, event);
}

export function copyUrgencyLastSaid({ urgent }: Pick<StreamState, "urgent">, event: StreamEvent) {
  const isUrgentNow = event.type === "UrgencySaid" || (urgent && event.type !== "UrgencyTakenBack");
  return isUrgentNow ? ({ urgent: true } as const) : {};
}
