import { type EventOf, from, towardsTheTrunk } from "./evolution.ts";
import { progressWithoutStatusFields } from "./progress.ts";
import type { StreamState } from "./state.ts";

/** The gates of this machine passed: from here on the stream waits only for the checks at the remote. */
function afterChecksAwaited(state: StreamState, event: EventOf<"ChecksAwaited">): StreamState {
  if (event.purpose === "integration") {
    return from(state, "reverifying", event, (reverifying) => ({ ...reverifying, awaits: "checks" }));
  }
  return from(state, "verifying", event, (verifying) => ({ ...verifying, awaits: "checks" }));
}

/**
 * The gates that fail say what the next run has to answer. Those of a stream that was rebased say
 * that the trunk moved under the work, so that a stream parked from there keeps what was wrong.
 */
function afterGatesFailed(state: StreamState, event: EventOf<"GatesFailed">): StreamState {
  const { gate, detail } = event;
  if (event.purpose === "integration") {
    const feedback = { kind: "broken_after_rebase", gate, detail } as const;
    return from(state, "reverifying", event, (reverifying) => ({ ...reverifying, feedback }));
  }
  const feedback = { kind: "gate_failed", gate, detail } as const;
  return from(state, "verifying", event, (verifying) => ({ ...verifying, feedback }));
}

/**
 * A refusal that does not count yet is kept beside the work, and the gates are asked again: the
 * whole round, from the gates of this machine, whichever part of it refused. What the work is does
 * not change: nothing ran in between.
 */
function afterGatesAskedAgain(state: StreamState, event: EventOf<"GatesAskedAgain">): StreamState {
  const doubt = { gate: event.gate, detail: event.detail };
  if (event.purpose === "integration") {
    return from(state, "reverifying", event, (reverifying) => ({
      ...reverifying,
      awaits: "gates",
      doubts: [...reverifying.doubts, doubt],
    }));
  }
  return from(state, "verifying", event, (verifying) => ({
    ...verifying,
    awaits: "gates",
    doubts: [...verifying.doubts, doubt],
  }));
}

function afterGatesCouldNotRun(state: StreamState, event: EventOf<"GatesCouldNotRun">): StreamState {
  const judged = event.purpose === "integration" ? "reverifying" : "verifying";
  return from(state, judged, event, (asBeforeTheRound) => asBeforeTheRound);
}

/**
 * Gates that pass after they refused the same work did not agree with themselves. The stream keeps
 * the refusal, for whoever reads its change to judge whether the change is behind it.
 */
function afterGatesPassed(state: StreamState, event: EventOf<"GatesPassed">): StreamState {
  if (event.purpose === "step") {
    return from(state, "verifying", event, (verifying) => ({
      ...progressWithoutStatusFields(verifying),
      status: "sealing",
      flaked: verifying.doubts.at(-1) ?? verifying.flaked,
    }));
  }
  return from(state, "reverifying", event, towardsTheTrunk);
}

/** What an event of a round of gates makes of the state. */
export function afterGates(
  state: StreamState,
  event: EventOf<"ChecksAwaited" | "GatesPassed" | "GatesFailed" | "GatesAskedAgain" | "GatesCouldNotRun">,
): StreamState {
  switch (event.type) {
    case "ChecksAwaited":
      return afterChecksAwaited(state, event);
    case "GatesPassed":
      return afterGatesPassed(state, event);
    case "GatesFailed":
      return afterGatesFailed(state, event);
    case "GatesAskedAgain":
      return afterGatesAskedAgain(state, event);
    case "GatesCouldNotRun":
      return afterGatesCouldNotRun(state, event);
  }
}
