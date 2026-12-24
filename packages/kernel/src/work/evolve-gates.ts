import { type EventOf, from, towardsTheTrunk } from "./evolution.ts";
import { progressWithoutStatusFields } from "./progress.ts";
import type { StreamState } from "./state.ts";

/** What becomes of a stream when its gates answer: they pass, they refuse, or they are asked again. */

/**
 * The gates that fail say what the next run has to answer. Those of a stream that was rebased say
 * that the trunk moved under the work, so that a stream parked from there keeps what was wrong.
 */
export function afterGatesFailed(state: StreamState, event: EventOf<"GatesFailed">): StreamState {
  const { gate, detail } = event;
  if (event.purpose === "integration") {
    const feedback = { kind: "broken_after_rebase", gate, detail } as const;
    return from(state, "reverifying", event, (reverifying) => ({ ...reverifying, feedback }));
  }
  const feedback = { kind: "gate_failed", gate, detail } as const;
  return from(state, "verifying", event, (verifying) => ({ ...verifying, feedback }));
}

/**
 * A refusal that does not count yet is kept beside the work, and the gates are asked again. What
 * the work is does not change: nothing ran in between.
 */
export function afterGatesAskedAgain(state: StreamState, event: EventOf<"GatesAskedAgain">): StreamState {
  const doubt = { gate: event.gate, detail: event.detail };
  if (event.purpose === "integration") {
    return from(state, "reverifying", event, (reverifying) => ({
      ...reverifying,
      doubts: [...reverifying.doubts, doubt],
    }));
  }
  return from(state, "verifying", event, (verifying) => ({
    ...verifying,
    doubts: [...verifying.doubts, doubt],
  }));
}

/**
 * Gates that pass after they refused the same work did not agree with themselves. The stream keeps
 * the refusal, for whoever reads its change to judge whether the change is behind it.
 */
export function afterGatesPassed(state: StreamState, event: EventOf<"GatesPassed">): StreamState {
  if (event.purpose === "step") {
    return from(state, "verifying", event, (verifying) => ({
      ...progressWithoutStatusFields(verifying),
      status: "sealing",
      flaked: verifying.doubts.at(-1) ?? verifying.flaked,
    }));
  }
  return from(state, "reverifying", event, towardsTheTrunk);
}
