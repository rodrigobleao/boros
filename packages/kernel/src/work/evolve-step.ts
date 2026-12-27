import { type EventOf, from } from "./evolution.ts";
import { partNamedByReportOrBefore } from "./part-of-boros.ts";
import { type Progress, progressWithoutStatusFields } from "./progress.ts";
import type { StreamState } from "./state.ts";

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

function outsideOfStepsAfterSeal(
  sealing: Progress,
  event: EventOf<"StepSealed">,
): Progress["outsideOfSteps"] {
  return sealing.plan.map((_, step) =>
    step === sealing.step ? event.outside : sealing.outsideOfSteps[step],
  );
}

export function progressOnceStepSealed(sealing: Progress, event: EventOf<"StepSealed">): Progress {
  return {
    ...sealing,
    outsideOfSteps: outsideOfStepsAfterSeal(sealing, event),
    partOfBoros: sealing.allSealed ? sealing.partOfBoros : undefined,
  };
}
