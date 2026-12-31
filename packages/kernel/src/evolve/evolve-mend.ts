import { type EventOf, inconsistent, isIn } from "../state/evolution.ts";
import type { StreamState } from "../state/state.ts";

export function closeOpenMend(state: StreamState): StreamState {
  return "openMend" in state ? { ...state, openMend: undefined } : state;
}

export function afterShortMendOpened(state: StreamState, event: EventOf<"ShortMendOpened">): StreamState {
  if (!isIn(state, "checking") && !isIn(state, "reverifying")) return inconsistent(state, event);
  const { commit, lines } = event;
  return { ...state, openMend: { commit, lines } };
}

export function afterMendWent(state: StreamState, event: EventOf<"MendWent">): StreamState {
  const isJudged = isIn(state, "verifying") || isIn(state, "checking") || isIn(state, "reverifying");
  if (!isJudged) return inconsistent(state, event);
  const owedRound = event.way.kind === "short" ? "put_off_at_next_seal" : state.owedRound;
  return closeOpenMend({ ...state, owedRound });
}
