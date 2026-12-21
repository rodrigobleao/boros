import type { StreamEvent } from "./events.ts";
import type { CommitId, ParkReason, Plan } from "./plan.ts";

/** Where a stream is in its plan: which step, and which attempt at it. */
export type Progress = {
  readonly plan: Plan;
  readonly step: number;
  readonly attempt: number;
};

/**
 * The state of a stream. Each status says what the stream is waiting for:
 * - `ready`: the scheduler, to start the step
 * - `running`: an agent, to finish the run
 * - `verifying`: the gates of the step
 * - `sealing`: the commit of the step
 * - `integrating`: the trunk, to take the stream
 * - `reverifying`: the gates again, because the stream was rebased
 * - `merged`, `parked`: nothing. The stream is over.
 * - `inconsistent`: nothing. Its log holds an event that could not follow the previous ones.
 */
export type StreamState =
  | { readonly status: "absent" }
  | ({ readonly status: "ready" } & Progress)
  | ({ readonly status: "running" } & Progress)
  | ({ readonly status: "verifying" } & Progress)
  | ({ readonly status: "sealing" } & Progress)
  | { readonly status: "integrating"; readonly plan: Plan; readonly head: CommitId }
  | { readonly status: "reverifying"; readonly plan: Plan; readonly head: CommitId }
  | { readonly status: "merged"; readonly commit: CommitId }
  | { readonly status: "parked"; readonly reason: ParkReason; readonly detail: string }
  | {
      readonly status: "inconsistent";
      readonly event: StreamEvent["type"];
      readonly previous: StreamStatus;
    };

export type StreamStatus = StreamState["status"];

/** The state of a stream that has no event yet. */
export const ABSENT: StreamState = { status: "absent" };

/** Statuses in which work is under way and holds one of the places the policy allows. */
const IN_FLIGHT: ReadonlySet<StreamStatus> = new Set([
  "running",
  "verifying",
  "sealing",
  "integrating",
  "reverifying",
]);

/** Statuses from which a stream never moves again. */
const OVER: ReadonlySet<StreamStatus> = new Set(["merged", "parked", "inconsistent"]);

export function isInFlight(state: StreamState): boolean {
  return IN_FLIGHT.has(state.status);
}

export function isOver(state: StreamState): boolean {
  return OVER.has(state.status);
}
