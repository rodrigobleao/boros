import {
  type EventOfTrunkComparison,
  joinToWhatWasCompared,
  type MayBeComparedWithTrunk,
} from "../comparison/compared-with-trunk.ts";
import { copyPartWhenGiven } from "../plan/part.ts";
import type { StreamEvent } from "../state/events.ts";
import {
  type EventOf,
  findPlannedWork,
  inconsistent,
  isWaitingWithNoSessionNext,
} from "../state/evolution.ts";
import { progressWithoutStatusFields } from "../state/progress.ts";
import type { StreamState } from "../state/state.ts";
import { copyUrgencyLastSaid } from "./evolve-steering.ts";

function afterStepRunForTrunkGranted(
  state: StreamState,
  event: EventOf<"StepRunForTrunkGranted">,
): StreamState {
  if (!isWaitingWithNoSessionNext(state)) return inconsistent(state, event);
  return {
    ...progressWithoutStatusFields(state),
    status: "ready",
    step: event.step,
    attempt: event.attempt,
    feedback: undefined,
    interrupted: true,
    startsClean: false,
    refusedRound: undefined,
    openMend: undefined,
    reviewRound: 0,
    hold: undefined,
  };
}

export function afterTrunkComparison(state: StreamState, event: EventOfTrunkComparison): StreamState {
  switch (event.type) {
    case "TrunkCompared":
      return findPlannedWork(state) === undefined ? inconsistent(state, event) : state;
    case "StepRunForTrunkGranted":
      return afterStepRunForTrunkGranted(state, event);
  }
}

function joinComparisonWhenSaid(
  { comparedWithTrunk: known }: MayBeComparedWithTrunk,
  event: StreamEvent,
): MayBeComparedWithTrunk {
  if (event.type === "TrunkCompared") return { comparedWithTrunk: joinToWhatWasCompared(known, event) };
  return known === undefined ? {} : { comparedWithTrunk: known };
}

export function copyWhatIsBesideWork(
  state: StreamState,
  event: StreamEvent,
): Pick<StreamState, "part" | "urgent" | "comparedWithTrunk"> {
  return {
    ...copyPartWhenGiven(state),
    ...copyUrgencyLastSaid(state, event),
    ...joinComparisonWhenSaid(state, event),
  };
}
