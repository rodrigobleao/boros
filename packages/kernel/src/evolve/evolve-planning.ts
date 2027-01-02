import { copyPartWhenGiven } from "../plan/part.ts";
import { FIRST_ATTEMPT, FIRST_STEP, NOTHING_ASKED } from "../plan/plan.ts";
import { type EventOf, from, holdOf, inconsistent, isIn, keptAtStart } from "../state/evolution.ts";
import { MOVEMENT_OF_NEW_PLAN } from "../state/movement.ts";
import { NOT_GIVING_PLACE } from "../state/progress.ts";
import { NO_OUTSIDE_TRIES } from "../state/refused-round.ts";
import type { StreamState } from "../state/state.ts";

/** What becomes of a stream when it is planned: its planning starts, gives its steps, or gives none. */

export function afterOpened(state: StreamState, event: EventOf<"StreamOpened">): StreamState {
  return from(state, "absent", event, () => ({
    status: "queued",
    intent: event.intent,
    spentMicroUsd: 0,
    failures: 0,
    wasRequestCalledInvalid: false,
    ask: NOTHING_ASKED,
    otherHolds: [],
    hold: undefined,
    sessionLeft: undefined,
  }));
}

/**
 * The planning of a stream starts, on the route of the planner or on the one that stands in for it.
 * A stream that starts on that one keeps aside the hold it waited for.
 */
export function afterPlanningStarted(state: StreamState, event: EventOf<"PlanningStarted">): StreamState {
  return from(state, "queued", event, (queued) => ({
    status: "planning",
    intent: queued.intent,
    spentMicroUsd: queued.spentMicroUsd,
    failures: queued.failures,
    wasRequestCalledInvalid: queued.wasRequestCalledInvalid,
    ask: queued.ask,
    otherHolds: keptAtStart(queued, event.standsInFor),
    route: event.route,
    standsInFor: event.standsInFor,
    sessionLeft: queued.sessionLeft,
    ...NOT_GIVING_PLACE,
  }));
}

/** The stream has its steps: the ones its author wrote, or the ones that boros planned from the intent. */
export function afterPlanned(state: StreamState, event: EventOf<"StreamPlanned">): StreamState {
  if (!isIn(state, "absent") && !isIn(state, "planning")) return inconsistent(state, event);
  const planned = isIn(state, "planning") ? state : { spentMicroUsd: 0, ask: NOTHING_ASKED, otherHolds: [] };
  return {
    ...copyPartWhenGiven(event),
    status: "ready",
    intent: event.intent,
    plan: event.plan,
    assumptions: event.assumptions ?? [],
    step: FIRST_STEP,
    attempt: FIRST_ATTEMPT,
    spentMicroUsd: planned.spentMicroUsd + (event.usage?.costMicroUsd ?? 0),
    forecast: event.forecast,
    orderToGoOn: "none",
    movement: MOVEMENT_OF_NEW_PLAN,
    session: undefined,
    feedback: undefined,
    interrupted: false,
    faultOutside: undefined,
    partOfBoros: undefined,
    rescued: false,
    reviewRound: 0,
    flaked: undefined,
    diagnosis: undefined,
    contender: undefined,
    startsClean: false,
    replans: 0,
    runsWithoutTurnInARow: 0,
    wasRequestCalledInvalid: false,
    passedTimeLimit: false,
    allSealed: false,
    outsideOfSteps: [],
    assessed: undefined,
    letIn: undefined,
    refusedRound: undefined,
    openMend: undefined,
    owedRound: "none",
    outsideTries: NO_OUTSIDE_TRIES,
    ask: planned.ask,
    otherHolds: planned.otherHolds,
    hold: undefined,
  };
}

export function afterDivided(state: StreamState, event: EventOf<"StreamDivided">): StreamState {
  return from(state, "ready", event, () => ({ status: "divided", parts: event.parts }));
}

/** A planning that gave no plan, or that its runtime could not take, puts the stream back in the queue. */
export function afterNoPlanBackInQueue(
  state: StreamState,
  event: EventOf<"PlanningFailed" | "PlanningPostponed">,
): StreamState {
  return from(state, "planning", event, (planning) => ({
    status: "queued",
    intent: planning.intent,
    spentMicroUsd: planning.spentMicroUsd + event.usage.costMicroUsd,
    failures: event.type === "PlanningFailed" ? planning.failures + 1 : planning.failures,
    wasRequestCalledInvalid: planning.wasRequestCalledInvalid,
    ask: planning.ask,
    otherHolds: planning.otherHolds,
    ...(event.type === "PlanningPostponed"
      ? { hold: holdOf(event), sessionLeft: planning.sessionLeft }
      : { hold: undefined, sessionLeft: undefined }),
  }));
}
