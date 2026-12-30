import type { StreamEvent } from "../state/events.ts";
import {
  isUnheldRoundAwaited,
  isUnheldRoundBesideChecks,
  leaveUnheldRoundAlone,
  type StateIn,
  type UnheldRoundBesideChecks,
} from "../state/evolution.ts";
import { lastNumberGiven, progressWithoutStatusFields } from "../state/progress.ts";
import { isInFlight, type StreamState } from "../state/state.ts";

export function openUnheldRoundBesideChecks(reverifying: StateIn<"reverifying">): StateIn<"reverifying"> {
  const ask = lastNumberGiven(reverifying) + 1;
  return { ...reverifying, lastAsk: ask, unheld: { ask, doubts: [], hasPassed: false } };
}

export function leaveChecksAlone(state: StateIn<"reverifying">): StateIn<"reverifying"> {
  const { head, awaits, doubts } = state;
  return { ...progressWithoutStatusFields(state), status: "reverifying", head, awaits, doubts };
}

export function waitForUnheldRoundOnly(state: UnheldRoundBesideChecks): StateIn<"proving"> {
  return { ...leaveUnheldRoundAlone(state), ask: state.unheld.ask, lastAsk: lastNumberGiven(state) };
}

function isUnheldRoundAskedAgain(event: StreamEvent): boolean {
  return event.type === "GatesAskedAgain" && event.purpose === "entry";
}

export function numberWhatIsAsked(state: StreamState, event: StreamEvent): StreamState {
  if (!isInFlight(state) || !("ask" in state)) return state;
  if (event.type === "EntryGatesAwaited" && isUnheldRoundBesideChecks(state)) return state;
  const isOtherRoundLeft = state.status === "proving" || isUnheldRoundBesideChecks(state);
  if (event.type === "GatesPassed" && isOtherRoundLeft) return state;
  const next = lastNumberGiven(state) + 1;
  if (isUnheldRoundBesideChecks(state) && isUnheldRoundAwaited(state)) {
    const { unheld } = state;
    if (isUnheldRoundAskedAgain(event)) return { ...state, lastAsk: next, unheld: { ...unheld, ask: next } };
    if (event.type === "StreamResumed") {
      return { ...state, ask: next, lastAsk: next + 1, unheld: { ...unheld, ask: next + 1 } };
    }
  }
  const { lastAsk: _lastAsk, ...asking } = state;
  return { ...asking, ask: next };
}
