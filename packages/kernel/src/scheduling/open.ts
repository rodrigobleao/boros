import { isUnfinished, isWaitingAfterMerge, type StreamState } from "../work/state.ts";
import { isPassing } from "./revisit.ts";

/**
 * Whether boros may still do something for a stream with no word from outside: start it, wait for
 * an answer of it, or take it up again. A stream with work ahead of it is open, and so is one that
 * stopped for a reason that passes. Every other stream moves only when a command reaches it, and
 * the scheduler finds nothing in it: it holds no place, keeps no runtime on hold and waits for no
 * start.
 *
 * The policy is not asked how many times a stopped stream is taken up again. The owner may raise
 * that number later, and the stream has to be found then.
 */
export function isOpen(state: StreamState): boolean {
  if (state.status === "parked") return isPassing(state.reason);
  return isUnfinished(state) || isWaitingAfterMerge(state);
}
