import type { GatePurpose } from "../plan/plan.ts";
import type { Feedback } from "../plan/run.ts";
import type { RemoteChecksEvent } from "../state/events-beside-work.ts";
import {
  areBothRoundsAwaited,
  type EventOf,
  findChecksAwaitedBy,
  from,
  inconsistent,
  isIn,
  isJoiningJudgedByGates,
  isOwedRoundAwaited,
  isUnheldRoundAwaited,
  isUnheldRoundBesideChecks,
  leaveUnheldRoundAlone,
  towardsTheTrunk,
} from "../state/evolution.ts";
import {
  movementAfterEntryRoundPassed,
  movementAfterGatesOfMachine,
  movementAfterRefusal,
  movementAfterRoundPassed,
  movementAfterWholeRoundPassed,
  rememberRefusalOfStep,
} from "../state/movement.ts";
import { progressWithoutStatusFields } from "../state/progress.ts";
import { readWhatRefusalIsAbout } from "../state/refusal.ts";
import {
  findPassThatSettlesRefusal,
  type JudgedByGates,
  type OutsideTries,
  outsideTriesAfterPass,
  recordRefusedRound,
} from "../state/refused-round.ts";
import type { StreamState, StreamStatus } from "../state/state.ts";
import { closeOpenMend } from "./evolve-mend.ts";
import {
  leaveChecksAlone,
  openUnheldRoundBesideChecks,
  waitForUnheldRoundOnly,
} from "./evolve-unheld-round.ts";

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

function outsideTriesOncePassed(judged: JudgedByGates): OutsideTries {
  return outsideTriesAfterPass(judged.outsideTries, findPassThatSettlesRefusal(judged));
}

function afterEntryGatesAwaited(state: StreamState, event: EventOf<"EntryGatesAwaited">): StreamState {
  if (isIn(state, "reverifying") && state.awaits === "checks" && !isUnheldRoundBesideChecks(state)) {
    return openUnheldRoundBesideChecks(state);
  }
  return from(state, "integrating", event, (integrating) => ({
    ...progressWithoutStatusFields(integrating),
    status: "proving",
    head: integrating.head,
    doubts: [],
  }));
}

function afterOwedRoundAwaited(state: StreamState, event: EventOf<"OwedRoundAwaited">): StreamState {
  return from(state, "integrating", event, (integrating) => ({
    ...progressWithoutStatusFields(integrating),
    status: "checking",
    head: integrating.head,
    oncePassed: "trunk",
    doubts: [],
  }));
}

export function afterStreamRebased(
  state: StreamState,
  event: EventOf<"StreamRebased" | "ClashJoined">,
): StreamState {
  const isJudgedOnTop = isIn(state, "reverifying") || isIn(state, "proving") || isOwedRoundAwaited(state);
  if (!isIn(state, "integrating") && !isJudgedOnTop) return inconsistent(state, event);
  return {
    ...progressWithoutStatusFields(state),
    status: "reverifying",
    head: event.head,
    awaits: "gates",
    doubts: [],
    ...(isJoiningJudgedByGates(state) ? { joined: state.joined } : {}),
  };
}

/** The gates of this machine passed: from here on the stream waits only for the checks at the remote. */
function afterChecksAwaited(state: StreamState, event: EventOf<"ChecksAwaited">): StreamState {
  if (event.purpose === "change") {
    return from(state, "assessing", event, (sealed) => ({
      ...progressWithoutStatusFields(sealed),
      status: "checking",
      head: sealed.head,
      oncePassed: "assessment",
      doubts: [],
    }));
  }
  return from(state, STATUS_JUDGED_FOR[event.purpose], event, (judged) => ({
    ...judged,
    awaits: "checks",
    movement: movementAfterGatesOfMachine(judged.movement),
    outsideTries: outsideTriesAfterPass(judged.outsideTries, "gates"),
  }));
}

function findRoundThatRefused(state: StreamState, purpose: GatePurpose): StreamState {
  if (purpose === "entry" && isUnheldRoundAwaited(state)) return leaveUnheldRoundAlone(state);
  return purpose === "integration" && isIn(state, "reverifying") ? leaveChecksAlone(state) : state;
}

/**
 * The gates that fail say what the next run has to answer. Those of a stream that was rebased say
 * that the trunk moved under the work, so that a stream parked from there keeps what was wrong.
 */
function afterGatesFailed(state: StreamState, event: EventOf<"GatesFailed">): StreamState {
  const { purpose, gate, detail, writtenBySteps } = event;
  const steps = writtenBySteps === undefined ? {} : { writtenBySteps };
  const feedback = { kind: REFUSED_AS[purpose], gate, detail, ...steps };
  const besideChecks = areBothRoundsAwaited(state) ? { unheldBeside: state.unheld } : {};
  return from(findRoundThatRefused(state, purpose), STATUS_JUDGED_FOR[purpose], event, (judged) => {
    const awaits = findPassThatSettlesRefusal(judged);
    const movement = movementAfterRefusal(judged.movement, { gate, awaits });
    const refusal = readWhatRefusalIsAbout(feedback, judged.step);
    const refused = {
      ...judged,
      feedback,
      movement: rememberRefusalOfStep(movement, refusal),
      refusedRound: { ...recordRefusedRound(judged, gate), ...besideChecks },
      openMend: purpose === "step" ? judged.openMend : undefined,
    };
    const wasReadAlready = purpose === "entry" || isOwedRoundAwaited(judged);
    return wasReadAlready ? { ...refused, reviewRound: 0, letIn: undefined } : refused;
  });
}

function afterGatesAskedAgain(state: StreamState, event: EventOf<"GatesAskedAgain">): StreamState {
  const doubt = { gate: event.gate, detail: event.detail };
  if (event.purpose === "entry" && isUnheldRoundBesideChecks(state) && isUnheldRoundAwaited(state)) {
    const { unheld } = state;
    return { ...state, unheld: { ...unheld, doubts: [...unheld.doubts, doubt] } };
  }
  if (event.purpose === "change" || event.purpose === "entry") {
    return from(state, STATUS_JUDGED_FOR[event.purpose], event, (judged) => ({
      ...judged,
      doubts: [...judged.doubts, doubt],
    }));
  }
  return from(state, STATUS_JUDGED_FOR[event.purpose], event, (judged) => ({
    ...judged,
    awaits: isUnheldRoundBesideChecks(judged) ? "checks" : "gates",
    doubts: [...judged.doubts, doubt],
  }));
}

function afterGatesCouldNotRun(state: StreamState, event: EventOf<"GatesCouldNotRun">): StreamState {
  if (event.purpose === "entry" && isUnheldRoundAwaited(state)) return state;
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
        outsideTries: outsideTriesOncePassed(verifying),
        movement: movementAfterRoundPassed(verifying.movement, verifying.awaits),
      }));
    case "change":
      return from(state, "checking", event, (checking) => {
        const passed = {
          ...checking,
          flaked: checking.doubts.at(-1) ?? checking.flaked,
          refusedRound: undefined,
          outsideTries: outsideTriesOncePassed(checking),
          movement: movementAfterWholeRoundPassed(checking.movement),
        };
        if (isOwedRoundAwaited(passed)) return towardsTheTrunk(passed);
        return { ...progressWithoutStatusFields(passed), status: "assessing", head: passed.head };
      });
    case "integration":
      return from(state, "reverifying", event, (reverifying) => {
        if (isJoiningJudgedByGates(reverifying)) return reverifying;
        const passed = {
          ...reverifying,
          refusedRound: undefined,
          outsideTries: outsideTriesOncePassed(reverifying),
          movement: movementAfterRoundPassed(reverifying.movement, reverifying.awaits),
        };
        const isUnheldRoundLeft = isUnheldRoundBesideChecks(passed) && isUnheldRoundAwaited(passed);
        return isUnheldRoundLeft ? waitForUnheldRoundOnly(passed) : towardsTheTrunk(passed);
      });
    case "entry": {
      if (!isUnheldRoundAwaited(state)) return inconsistent(state, event);
      const settled = {
        refusedRound: undefined,
        outsideTries: outsideTriesAfterPass(state.outsideTries, "entry"),
        movement: movementAfterEntryRoundPassed(state.movement),
      };
      if (isIn(state, "proving")) return towardsTheTrunk({ ...state, ...settled });
      return { ...state, ...settled, unheld: { ...state.unheld, hasPassed: true } };
    }
  }
}

export function keepStateAwaitingRemoteChecks(state: StreamState, event: RemoteChecksEvent): StreamState {
  return findChecksAwaitedBy(state)?.purpose === event.purpose ? state : inconsistent(state, event);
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
    | "OwedRoundAwaited"
  >,
): StreamState {
  switch (event.type) {
    case "ChecksAwaited":
      return closeOpenMend(afterChecksAwaited(state, event));
    case "GatesPassed":
      return closeOpenMend(afterGatesPassed(state, event));
    case "GatesFailed":
      return afterGatesFailed(state, event);
    case "GatesAskedAgain":
      return afterGatesAskedAgain(state, event);
    case "GatesCouldNotRun":
      return afterGatesCouldNotRun(state, event);
    case "EntryGatesAwaited":
      return afterEntryGatesAwaited(state, event);
    case "OwedRoundAwaited":
      return afterOwedRoundAwaited(state, event);
  }
}
