import { decide } from "../decide/decide.ts";
import type { Policy } from "../policy/policy.ts";
import { type StreamCommand, StreamCommandSchema } from "../state/commands.ts";
import type { StreamState } from "../state/state.ts";
import { TEST_POLICY } from "./arbitraries.ts";
import { roundKeptBy } from "./refused-work.ts";
import {
  addressed,
  approved,
  clashed,
  gatesNext,
  passed,
  passedHere,
  passedHereWithEntryGatesNext,
  rebasedAs,
  refusedByGate,
  reviewing,
  told,
} from "./telling.ts";
import { apply, askOf, commitNumber, type Turn } from "./walk.ts";

export const HEAD_OF_BOTH_ROUNDS = commitNumber(8);

export type WithBothRounds = Extract<StreamState, { status: "reverifying" }> & {
  readonly unheld: NonNullable<Extract<StreamState, { status: "reverifying" }>["unheld"]>;
};

export function readBothRounds(state: StreamState): WithBothRounds {
  if (state.status !== "reverifying" || state.unheld === undefined) {
    throw new Error(`The stream is ${state.status} with no unheld gates beside the checks.`);
  }
  return { ...state, unheld: state.unheld };
}

export function reverifyingOnTop(limits: Policy = TEST_POLICY): StreamState {
  return told(limits, reviewing(limits), approved, rebasedAs(HEAD_OF_BOTH_ROUNDS)).after;
}

export function awaitingBothRounds(limits: Policy = TEST_POLICY): WithBothRounds {
  return readBothRounds(told(limits, reverifyingOnTop(limits), passedHereWithEntryGatesNext).after);
}

export const SIDES = ["checks", "unheld gates"] as const;
export type Side = (typeof SIDES)[number];

export function otherSideOf(side: Side): Side {
  return side === "checks" ? "unheld gates" : "checks";
}

export function addressedTo(side: Side, state: StreamState, command: object): StreamCommand {
  if (side === "checks" || state.status !== "reverifying" || state.unheld === undefined) {
    return addressed(state, command);
  }
  return StreamCommandSchema.parse({ ...command, ask: state.unheld.ask });
}

export function toldBy(side: Side, limits: Policy, state: StreamState, ...commands: object[]): Turn {
  const [first = refusedByGate, ...others] = commands;
  let turn = apply(state, addressedTo(side, state, first), limits);
  for (const command of others) turn = apply(turn.after, addressedTo(side, turn.after, command), limits);
  return turn;
}

export function numberOf(side: Side, state: StreamState): number {
  return side === "checks" ? askOf(state) : readBothRounds(state).unheld.ask;
}

const COMMANDS_THAT_LEAD_TO_THE_ROUND_OF = {
  checks: [passedHere],
  "unheld gates": [passedHere, passed, gatesNext],
};

export function awaitingOnly(side: Side, limits: Policy = TEST_POLICY): StreamState {
  return told(limits, reverifyingOnTop(limits), ...COMMANDS_THAT_LEAD_TO_THE_ROUND_OF[side]).after;
}

export function withoutNumbers(state: StreamState): object {
  return { ...state, ask: undefined };
}

export function withoutWordOfOtherRound(state: StreamState): object {
  const { unheldBeside: _beside, ...round } = { unheldBeside: undefined, ...roundKeptBy(state) };
  return { ...withoutNumbers(state), refusedRound: round };
}

export const couldNotRun = {
  type: "ReportGates",
  ask: 0,
  outcome: { kind: "could_not_run", gate: "tests", detail: "It said nothing." },
};
export const worldFailed = { type: "ReportEffectFailure", ask: 0, why: "The disk is full." };

const REPORTS_OF_EITHER_SIDE = [passed, refusedByGate, couldNotRun, worldFailed, passedHere, clashed];

export function reportsOfEitherSideTakenUnder(ask: number, state: StreamState): string[] {
  return REPORTS_OF_EITHER_SIDE.filter((command) => {
    const decision = decide(state, StreamCommandSchema.parse({ ...command, ask }), TEST_POLICY);
    return decision.ok || decision.refusal.reason !== "stale_report";
  }).map(({ type }) => type);
}
