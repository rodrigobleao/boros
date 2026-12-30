import type { GatePurpose } from "../plan/plan.ts";
import type { Feedback } from "../plan/run.ts";
import { type EventOf, from, inconsistent, isIn, type StateIn, towardsTheTrunk } from "../state/evolution.ts";
import {
  movementAfterEntryRoundPassed,
  movementAfterGatesOfMachine,
  movementAfterRefusal,
  movementAfterRoundPassed,
  movementAfterWholeRoundPassed,
  type PassThatSettlesRefusal,
  rememberRefusalOfStep,
} from "../state/movement.ts";
import { progressWithoutStatusFields } from "../state/progress.ts";
import { readWhatRefusalIsAbout } from "../state/refusal.ts";
import { recordRefusedRound } from "../state/refused-round.ts";
import type { StreamState, StreamStatus } from "../state/state.ts";

const STATUS_JUDGED_FOR = {
  step: "verifying",
  change: "checking",
  integration: "reverifying",
  entry: "proving",
} as const satisfies Record<GatePurpose, StreamStatus>;

const REFUSED_AS = {
  step: "gate_failed",
  change: "change_refused",
  integration: "broken_after_rebase",
  entry: "change_refused",
} as const satisfies Record<GatePurpose, Feedback["kind"]>;

type Judged = StateIn<"verifying" | "checking" | "reverifying" | "proving">;

function findPassThatSettlesRefusal(judged: Judged): PassThatSettlesRefusal {
  switch (judged.status) {
    case "verifying":
    case "reverifying":
      return judged.awaits;
    case "checking":
      return "checks";
    case "proving":
      return "entry";
  }
}

function afterEntryGatesAwaited(state: StreamState, event: EventOf<"EntryGatesAwaited">): StreamState {
  return from(state, "integrating", event, (integrating) => ({
    ...progressWithoutStatusFields(integrating),
    status: "proving",
    head: integrating.head,
    doubts: [],
  }));
}

export function afterStreamRebased(state: StreamState, event: EventOf<"StreamRebased">): StreamState {
  if (!isIn(state, "integrating") && !isIn(state, "proving")) return inconsistent(state, event);
  return {
    ...progressWithoutStatusFields(state),
    status: "reverifying",
    head: event.head,
    awaits: "gates",
    doubts: [],
  };
}

/** The gates of this machine passed: from here on the stream waits only for the checks at the remote. */
function afterChecksAwaited(state: StreamState, event: EventOf<"ChecksAwaited">): StreamState {
  if (event.purpose === "change") {
    return from(state, "assessing", event, (sealed) => ({
      ...progressWithoutStatusFields(sealed),
      status: "checking",
      head: sealed.head,
      doubts: [],
    }));
  }
  return from(state, STATUS_JUDGED_FOR[event.purpose], event, (judged) => ({
    ...judged,
    awaits: "checks",
    movement: movementAfterGatesOfMachine(judged.movement),
  }));
}

/**
 * The gates that fail say what the next run has to answer. Those of a stream that was rebased say
 * that the trunk moved under the work, so that a stream parked from there keeps what was wrong.
 */
function afterGatesFailed(state: StreamState, event: EventOf<"GatesFailed">): StreamState {
  const { purpose, gate, detail, writtenBySteps } = event;
  const steps = writtenBySteps === undefined ? {} : { writtenBySteps };
  const feedback = { kind: REFUSED_AS[purpose], gate, detail, ...steps };
  return from(state, STATUS_JUDGED_FOR[purpose], event, (judged) => {
    const awaits = findPassThatSettlesRefusal(judged);
    const movement = movementAfterRefusal(judged.movement, { gate, awaits });
    const refusal = readWhatRefusalIsAbout(feedback, judged.step);
    const refused = {
      ...judged,
      feedback,
      movement: rememberRefusalOfStep(movement, refusal),
      refusedRound: recordRefusedRound(judged, gate),
    };
    return purpose === "entry" ? { ...refused, reviewRound: 0, letIn: undefined } : refused;
  });
}

function afterGatesAskedAgain(state: StreamState, event: EventOf<"GatesAskedAgain">): StreamState {
  const doubt = { gate: event.gate, detail: event.detail };
  if (event.purpose === "change" || event.purpose === "entry") {
    return from(state, STATUS_JUDGED_FOR[event.purpose], event, (judged) => ({
      ...judged,
      doubts: [...judged.doubts, doubt],
    }));
  }
  return from(state, STATUS_JUDGED_FOR[event.purpose], event, (judged) => ({
    ...judged,
    awaits: "gates",
    doubts: [...judged.doubts, doubt],
  }));
}

function afterGatesCouldNotRun(state: StreamState, event: EventOf<"GatesCouldNotRun">): StreamState {
  return from(state, STATUS_JUDGED_FOR[event.purpose], event, (asBeforeTheRound) => asBeforeTheRound);
}

/**
 * Gates that pass after they refused the same work did not agree with themselves. The stream keeps
 * the refusal, for whoever reads its change to judge whether the change is behind it.
 */
function afterGatesPassed(state: StreamState, event: EventOf<"GatesPassed">): StreamState {
  switch (event.purpose) {
    case "step":
      return from(state, "verifying", event, (verifying) => ({
        ...progressWithoutStatusFields(verifying),
        status: "sealing",
        flaked: verifying.doubts.at(-1) ?? verifying.flaked,
        refusedRound: undefined,
        movement: movementAfterRoundPassed(verifying.movement, verifying.awaits),
      }));
    case "change":
      return from(state, "checking", event, (checking) => ({
        ...progressWithoutStatusFields(checking),
        status: "assessing",
        head: checking.head,
        flaked: checking.doubts.at(-1) ?? checking.flaked,
        refusedRound: undefined,
        movement: movementAfterWholeRoundPassed(checking.movement),
      }));
    case "integration":
      return from(state, "reverifying", event, (reverifying) =>
        towardsTheTrunk({
          ...reverifying,
          refusedRound: undefined,
          movement: movementAfterRoundPassed(reverifying.movement, reverifying.awaits),
        }),
      );
    case "entry":
      return from(state, "proving", event, (proving) =>
        towardsTheTrunk({
          ...proving,
          refusedRound: undefined,
          movement: movementAfterEntryRoundPassed(proving.movement),
        }),
      );
  }
}

/** What an event of a round of gates makes of the state. */
export function afterGates(
  state: StreamState,
  event: EventOf<
    | "ChecksAwaited"
    | "GatesPassed"
    | "GatesFailed"
    | "GatesAskedAgain"
    | "GatesCouldNotRun"
    | "EntryGatesAwaited"
  >,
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
    case "EntryGatesAwaited":
      return afterEntryGatesAwaited(state, event);
  }
}
