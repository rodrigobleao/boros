import type { CommitId } from "../plan/plan.ts";
import type { StreamCommand } from "../state/commands.ts";
import { roundAnsweredBy } from "../state/decision.ts";
import { isUnheldRoundAwaited, isUnheldRoundBesideChecks } from "../state/evolution.ts";
import { lastNumberGiven } from "../state/progress.ts";
import type { StreamState } from "../state/state.ts";
import { gatesReportsAt } from "./walk-conditions.ts";
import { lastGatesReportsAt, movedTrunkReportsAt } from "./walk-integration.ts";

type Reverifying = Extract<StreamState, { status: "reverifying" }>;
type CommitsOfTurn = { readonly commit: CommitId; readonly trunk: CommitId };

export function reverifyingReportsAt(
  turn: number,
  state: Reverifying,
  { commit, trunk }: CommitsOfTurn,
): StreamCommand[] {
  const { ask, awaits } = state;
  const move = { from: state.head, head: commit, trunk };
  const ofGates = gatesReportsAt(turn, ask, commit, awaits);
  const ofMovedTrunk = movedTrunkReportsAt(turn, ask, move);
  if (awaits === "gates") {
    const bothNext: StreamCommand = { type: "ReportLocalGatesPassed", ask, entryGatesNext: true };
    const [passed = bothNext, ...others] = [...ofGates, ...ofMovedTrunk];
    return turn % 2 === 0 ? [passed, ...others, bothNext] : [bothNext, ...others, passed];
  }
  const ofIntegration = [...ofGates, ...ofMovedTrunk];
  if (!isUnheldRoundBesideChecks(state) || !isUnheldRoundAwaited(state)) return ofIntegration;
  const ofEntry = lastGatesReportsAt(turn, state.unheld.ask, move);
  return turn % 2 === 0 ? [...ofIntegration, ...ofEntry] : [...ofEntry, ...ofIntegration];
}

export function numberNoLongerAwaited(state: StreamState): number | undefined {
  if (!("ask" in state)) return undefined;
  for (let ask = lastNumberGiven(state); ask > 0; ask -= 1) {
    if (roundAnsweredBy(state, ask) === undefined && ask !== state.ask) return ask;
  }
  return undefined;
}

export function stateWaitingOn(state: StreamState, ask: number): StreamState {
  if (!("ask" in state)) return state;
  if (!isUnheldRoundBesideChecks(state)) return { ...state, ask };
  return { ...state, ask, unheld: { ...state.unheld, ask, hasPassed: false } };
}

export function outOfPlaceForUnheldRound(state: StreamState): StreamCommand[] {
  if (!isUnheldRoundBesideChecks(state)) return [];
  const { ask } = state.unheld;
  return [
    { type: "ReportEffectFailure", ask, why: "the copy could not be written" },
    { type: "ReportGates", ask, outcome: { kind: "passed" } },
    { type: "ReportLocalGatesPassed", ask, entryGatesNext: true },
    { type: "ReportIntegration", ask, outcome: { kind: "gates_next" } },
  ];
}
