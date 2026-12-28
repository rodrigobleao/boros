import { afterPutOff, type EventOf, inconsistent, isIn, type StateIn } from "./evolution.ts";
import { FIRST_ATTEMPT, MAX_ASSUMPTIONS } from "./plan.ts";
import { type Diagnosed, type Progress, progressWithoutStatusFields } from "./progress.ts";
import type { Feedback } from "./run.ts";
import type { Hold, StreamState } from "./state.ts";

/** What becomes of a stream on each rung of the ladder that its step climbs when it keeps failing. */

type DiagnosisEnded = EventOf<"StepDiagnosed" | "DiagnosisFailed" | "DiagnosisPostponed">;
type ReplanningEnded = EventOf<"StreamReplanned" | "ReplanningFailed" | "ReplanningPostponed">;

/** The events of the two rungs that only ask: a diagnosis, and a new plan of what is left. */
export type RungEvent = EventOf<"DiagnosisStarted" | "ReplanningStarted"> | DiagnosisEnded | ReplanningEnded;

/**
 * The step waits for whoever says why it keeps failing, with the failure it could not get past.
 * From here on the step was asked about: its diagnosis is missing until one is found, and the
 * ladder does not come back to this rung.
 */
function afterDiagnosisStarted(state: StreamState, event: EventOf<"DiagnosisStarted">): StreamState {
  if (!isIn(state, "running") && !isIn(state, "verifying")) return inconsistent(state, event);
  return {
    ...progressWithoutStatusFields(state),
    status: "diagnosing",
    route: event.route,
    standsInFor: undefined,
    failure: event.feedback,
    diagnosis: { kind: "missing" },
    hold: undefined,
  };
}

/** The diagnosis of a step once its diagnosis ended: the one that was found, or still none. */
function diagnosedBy(event: DiagnosisEnded, before: Diagnosed | undefined): Diagnosed | undefined {
  if (event.type !== "StepDiagnosed") return before;
  const { cause, evidence, advice } = event;
  return { kind: "found", cause, evidence, advice };
}

/**
 * A diagnosis costs like a run does. One that was put off is asked again, not before the instant
 * its runtime gave. One that was found is kept, and the next event says which rung comes.
 */
function afterDiagnosis(state: StreamState, event: DiagnosisEnded): StreamState {
  if (!isIn(state, "diagnosing")) return inconsistent(state, event);
  const spentMicroUsd = state.spentMicroUsd + event.usage.costMicroUsd;
  const diagnosis = diagnosedBy(event, state.diagnosis);
  if (event.type !== "DiagnosisPostponed") {
    const partOfBoros = event.type === "StepDiagnosed" ? event.partOfBoros : state.partOfBoros;
    return { ...state, spentMicroUsd, diagnosis, partOfBoros, hold: undefined };
  }
  const { asked = state.route, ...after } = afterPutOff(state.otherHolds, event);
  return { ...state, spentMicroUsd, route: asked, ...after };
}

function replanningAskedBy(
  { step, route, feedback }: EventOf<"ReplanningStarted">,
  progress: Progress,
  holdOfRun?: Hold,
): StateIn<"replanning"> {
  return {
    ...progressWithoutStatusFields(progress),
    status: "replanning",
    step,
    route,
    standsInFor: undefined,
    failure: feedback,
    hold: undefined,
    holdOfRun,
  };
}

function afterReplanningStarted(state: StreamState, event: EventOf<"ReplanningStarted">): StreamState {
  if (isIn(state, "analyzing")) return replanningAskedBy(event, state, state.holdOfRun);
  const failed = isIn(state, "running") || isIn(state, "verifying") || isIn(state, "diagnosing");
  if (!failed && !isIn(state, "reviewing")) return inconsistent(state, event);
  return replanningAskedBy(event, state);
}

function isAskedByLadder({ kind }: Feedback): boolean {
  return kind !== "asked_by_analyst";
}

function stepLeftWithoutNewPlan({ allSealed, plan, step }: Progress): number {
  return allSealed ? plan.length - 1 : step;
}

/**
 * A planning again costs like a run does. With a new plan the stream goes on at the same step,
 * which is now the first of the new ones, and that step starts as a first step does: nothing of the
 * ladder it climbed is carried into it, except that the stream was planned again, and nothing that
 * was let in, since its change will be another. What the new plan
 * takes for granted comes after what the earlier ones did, which are kept first. Without one the
 * stream stays where it is: it waits for the planner, or the next event parks it.
 */
function afterReplanning(state: StreamState, event: ReplanningEnded): StreamState {
  if (!isIn(state, "replanning")) return inconsistent(state, event);
  const spentMicroUsd = state.spentMicroUsd + event.usage.costMicroUsd;
  if (event.type === "ReplanningFailed") {
    return { ...state, step: stepLeftWithoutNewPlan(state), spentMicroUsd, hold: undefined };
  }
  if (event.type === "ReplanningPostponed") {
    const { asked = state.route, ...after } = afterPutOff(state.otherHolds, event, state.holdOfRun);
    return { ...state, spentMicroUsd, route: asked, ...after };
  }
  return {
    ...progressWithoutStatusFields(state),
    status: "ready",
    plan: [...state.plan.slice(0, event.step), ...event.steps],
    assumptions: [...state.assumptions, ...event.assumptions].slice(0, MAX_ASSUMPTIONS),
    attempt: FIRST_ATTEMPT,
    spentMicroUsd,
    forecast: event.forecast,
    session: undefined,
    feedback: undefined,
    interrupted: false,
    faultOutside: undefined,
    partOfBoros: undefined,
    runsWithoutTurnInARow: 0,
    rescued: false,
    diagnosis: undefined,
    contender: undefined,
    startsClean: false,
    replans: isAskedByLadder(state.failure) ? state.replans + 1 : state.replans,
    passedTimeLimit: false,
    reviewRound: 0,
    allSealed: false,
    outsideOfSteps: state.outsideOfSteps.slice(0, event.step),
    letIn: undefined,
    hold: state.holdOfRun,
  };
}

/** What an event of one of those two rungs makes of the state. */
export function afterRung(state: StreamState, event: RungEvent): StreamState {
  switch (event.type) {
    case "DiagnosisStarted":
      return afterDiagnosisStarted(state, event);
    case "ReplanningStarted":
      return afterReplanningStarted(state, event);
    case "StepDiagnosed":
    case "DiagnosisFailed":
    case "DiagnosisPostponed":
      return afterDiagnosis(state, event);
    case "StreamReplanned":
    case "ReplanningFailed":
    case "ReplanningPostponed":
      return afterReplanning(state, event);
  }
}
