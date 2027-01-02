import { type MayNamePartOfBoros, partNamedByReportOrBefore } from "../plan/part-of-boros.ts";
import type { StepFailure } from "../plan/run.ts";
import { type EventOf, from, keptAtStart } from "../state/evolution.ts";
import { type Movement, movementAfterSeal, rememberRefusalOfStep } from "../state/movement.ts";
import {
  isRoundOwed,
  type OrderToGoOn,
  type Progress,
  progressWithoutStatusFields,
} from "../state/progress.ts";
import { readWhatRefusalIsAbout } from "../state/refusal.ts";
import { countOutsideTriesAnew } from "../state/refused-round.ts";
import type { StreamState } from "../state/state.ts";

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

export function afterRunStarted(state: StreamState, event: EventOf<"RunStarted">): StreamState {
  return from(state, "ready", event, (ready) => ({
    ...progressWithoutStatusFields(ready),
    status: "running",
    route: event.route,
    otherHolds: keptAtStart(ready, event.standsInFor),
    standsInFor: event.standsInFor,
    waitBeforeStart: {
      hold: ready.hold,
      otherHolds: ready.otherHolds,
      ...(ready.gavePlace === undefined ? {} : { gavePlace: ready.gavePlace }),
    },
    isToldToGivePlace: false,
  }));
}

type RunEnded = EventOf<"RunSucceeded" | "RunFailed" | "RunOutOfReach" | "RunPastLimit" | "RunPostponed">;

function orderOnceRunEnded({ orderToGoOn }: Progress, { type }: RunEnded): OrderToGoOn {
  return orderToGoOn === "stands" && type !== "RunPostponed" ? "carried_out" : orderToGoOn;
}

export function afterRun(progress: Progress, event: RunEnded & MayNamePartOfBoros): Progress {
  return {
    ...progressWithoutStatusFields(progress),
    spentMicroUsd: progress.spentMicroUsd + event.usage.costMicroUsd,
    orderToGoOn: orderOnceRunEnded(progress, event),
    session: event.session ?? progress.session,
    runsWithoutTurnInARow: event.type === "RunPostponed" ? progress.runsWithoutTurnInARow : 0,
    faultOutside: event.type === "RunPostponed" ? progress.faultOutside : undefined,
    partOfBoros: partNamedByReportOrBefore([event], progress.partOfBoros),
    refusedRound: event.type === "RunPostponed" ? progress.refusedRound : undefined,
  };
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
    ...running.waitBeforeStart,
    status: "ready",
  }));
}

export function progressOnceStepSealed(sealing: Progress, event: EventOf<"StepSealed">): Progress {
  return {
    ...sealing,
    outsideOfSteps: outsideOfStepsAfterSeal(sealing, event),
    movement: movementAfterSeal(sealing),
    passedTimeLimit: false,
    outsideTries: countOutsideTriesAnew(sealing.outsideTries),
    partOfBoros: sealing.allSealed ? sealing.partOfBoros : undefined,
    owedRound: isRoundOwed(sealing) ? "owed" : "none",
  };
}
