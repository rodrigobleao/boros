import { isUnfinished, type StreamState } from "../work/state.ts";
import { isParkedAsAfterEnded } from "./after.ts";
import { isPassing } from "./revisit.ts";

export function isOpen(state: StreamState): boolean {
  if (state.status !== "parked") return isUnfinished(state);
  // why: the owner may raise how many times a stopped stream is taken up again, and it has to be found then; held by "stays open when it stopped for a reason outside its work, also with no turn of the policy left"
  return isPassing(state.reason) || isParkedAsAfterEnded(state);
}
