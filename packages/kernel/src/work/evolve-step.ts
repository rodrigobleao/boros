import { type EventOf, from } from "./evolution.ts";
import { type Movement, movementAfterSeal, rememberRefusalOfStep } from "./movement.ts";
import { partNamedByReportOrBefore } from "./part-of-boros.ts";
import { type Progress, progressWithoutStatusFields } from "./progress.ts";
import { readWhatRefusalIsAbout } from "./refusal.ts";
import type { StepFailure } from "./run.ts";
import type { StreamState } from "./state.ts";

function outsideOfStepsAfterSeal(
  sealing: Progress,
  event: EventOf<"StepSealed">,
): Progress["outsideOfSteps"] {
  return sealing.plan.map((_, step) =>
    step === sealing.step ? event.outside : sealing.outsideOfSteps[step],
  );
}

type RunNotEnough = Extract<StepFailure, { readonly kind: "run_failed" | "past_limit" }>;

export function rememberRefusalOfRun(
  { movement, step }: Progress,
  feedback: RunNotEnough,
): Pick<Progress, "feedback" | "movement"> {
  return { feedback, movement: rememberRefusalOfStep(movement, readWhatRefusalIsAbout(feedback, step)) };
}

export function rememberClashWithTrunk(
  { movement, step }: Progress,
  { feedback }: EventOf<"StepRetryGranted" | "AnalystAskedAtLadderEnd">,
): Movement {
  if (feedback.kind !== "conflict") return movement;
  return rememberRefusalOfStep(movement, readWhatRefusalIsAbout(feedback, step));
}

export function afterRunWithoutTurn(state: StreamState, event: EventOf<"RunWithoutTurn">): StreamState {
  return from(state, "running", event, (running) => ({
    ...progressWithoutStatusFields(running),
    status: "ready",
    spentMicroUsd: running.spentMicroUsd + event.usage.costMicroUsd,
    session: undefined,
    partOfBoros: partNamedByReportOrBefore([event], running.partOfBoros),
    runsWithoutTurnInARow: running.runsWithoutTurnInARow + 1,
    hold: undefined,
  }));
}

export function afterRunBlockedOutside(state: StreamState, event: EventOf<"RunBlockedOutside">): StreamState {
  return from(state, "running", event, (running) => ({
    ...progressWithoutStatusFields(running),
    status: "ready",
    session: event.session ?? running.session,
    interrupted: false,
    faultOutside: event.why,
    runsWithoutTurnInARow: 0,
    hold: undefined,
  }));
}

export function afterSetupCouldNotRun(state: StreamState, event: EventOf<"SetupCouldNotRun">): StreamState {
  return from(state, "running", event, (running) => ({
    ...progressWithoutStatusFields(running),
    ...running.holdsBeforeStart,
    status: "ready",
  }));
}

export function progressOnceStepSealed(sealing: Progress, event: EventOf<"StepSealed">): Progress {
  return {
    ...sealing,
    outsideOfSteps: outsideOfStepsAfterSeal(sealing, event),
    movement: movementAfterSeal(sealing),
    passedTimeLimit: false,
    partOfBoros: sealing.allSealed ? sealing.partOfBoros : undefined,
  };
}
