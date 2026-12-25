import { type EventOf, holdOf, inconsistent, isIn, type StateIn } from "./evolution.ts";
import type { CommitId } from "./plan.ts";
import type { SecondReadingVerdict } from "./run.ts";
import {
  isWaitingForDefectsReport,
  isWaitingForSecondReading,
  type MergedAndReadAgain,
  type StreamState,
  type TrunkReading,
} from "./state.ts";

export function mergedAt(
  integrating: StateIn<"integrating">,
  commit: CommitId,
  trunk: TrunkReading,
): StreamState {
  const { secondReading, intent, plan, assumptions, ask } = integrating;
  if (secondReading === undefined) return { status: "merged", commit, trunk };
  const read = { ...secondReading, intent, plan, assumptions };
  return { status: "merged", commit, trunk, secondReading: read, hold: undefined, ask };
}

function afterVerdict(
  { commit, trunk, secondReading, ask }: MergedAndReadAgain,
  verdict: SecondReadingVerdict,
): StreamState {
  if (verdict.kind !== "defects_found") return { status: "merged", commit, trunk };
  const { tier, route: readBy } = secondReading;
  return { status: "merged", commit, trunk, defects: { tier, readBy, findings: verdict.findings }, ask };
}

export function afterSecondReadingEvent(
  state: StreamState,
  event: EventOf<
    "SecondReadingAsked" | "SecondReadingPostponed" | "SecondReadingRecorded" | "DefectsReported"
  >,
): StreamState {
  switch (event.type) {
    case "SecondReadingAsked": {
      const { head, tier, route } = event;
      return isIn(state, "integrating")
        ? { ...state, secondReading: { head, tier, route } }
        : inconsistent(state, event);
    }
    case "SecondReadingPostponed":
      return isWaitingForSecondReading(state)
        ? { ...state, hold: holdOf(event) }
        : inconsistent(state, event);
    case "SecondReadingRecorded":
      if (isIn(state, "integrating")) return state;
      return isWaitingForSecondReading(state)
        ? afterVerdict(state, event.verdict)
        : inconsistent(state, event);
    case "DefectsReported":
      return isWaitingForDefectsReport(state)
        ? { status: "merged", commit: state.commit, trunk: state.trunk }
        : inconsistent(state, event);
  }
}
