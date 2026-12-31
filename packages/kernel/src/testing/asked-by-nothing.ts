import type { Place } from "../plan/place.ts";
import { CommitIdSchema, NOTHING_ASKED, type PurposeReachingRemote } from "../plan/plan.ts";
import { EffectIdSchema } from "../shared/ids.ts";
import type { StreamCommand } from "../state/commands.ts";
import { findChecksAwaitedBy } from "../state/evolution.ts";
import type { StreamState, StreamStatus } from "../state/state.ts";

const RECORD_PLACES_A_WALK_KNOWS = 2;

export function recordAt(turn: number): StreamCommand {
  const number = (turn % RECORD_PLACES_A_WALK_KNOWS) + 1;
  return { type: "RecordChange", record: { address: `https://forge.test/shop/pull/${number}`, number } };
}

const URGENCY_IN_A_WALK_EVERY = 4;
const PROCESSES_LEFT_AT_MOST_IN_A_WALK = 3;

function processesEndedAt(turn: number): StreamCommand {
  const count = (turn % PROCESSES_LEFT_AT_MOST_IN_A_WALK) + 1;
  const told = { type: "RecordProcessesEnded", count } as const;
  return turn % 2 === 0
    ? { ...told, work: "run", effect: EffectIdSchema.parse(`effect-${turn}`) }
    : { ...told, work: "gates", effect: EffectIdSchema.parse(`effect-${turn}-setup`) };
}

const CHECKS_SENT_OUT_OF_PLACE_IN_A_WALK_EVERY = 8;
const COMMIT_SENT_IN_A_WALK = CommitIdSchema.parse("5e".repeat(20));
const PURPOSE_OF_CHECKS_WHILE: Partial<Record<StreamStatus, PurposeReachingRemote>> = {
  checking: "change",
  reverifying: "integration",
};

function sendChecksAt(turn: number, state: StreamState): StreamCommand {
  return {
    type: "RecordChecksSent",
    ask: "ask" in state ? state.ask : NOTHING_ASKED + 1,
    purpose: PURPOSE_OF_CHECKS_WHILE[state.status] ?? "step",
    commit: COMMIT_SENT_IN_A_WALK,
    round: EffectIdSchema.parse(`effect-${turn}`),
  };
}

export function besideWorkAt(turn: number, state: StreamState): StreamCommand {
  const isUrgencySaid = turn % URGENCY_IN_A_WALK_EVERY === 1;
  const isOutOfPlace = turn % CHECKS_SENT_OUT_OF_PLACE_IN_A_WALK_EVERY === 2;
  const areChecksSent = findChecksAwaitedBy(state) !== undefined || isOutOfPlace;
  if (!isUrgencySaid) return areChecksSent ? sendChecksAt(turn, state) : processesEndedAt(turn);
  return { type: "SayUrgency", urgent: Math.floor(turn / URGENCY_IN_A_WALK_EVERY) % 2 === 0 };
}

export function isToldBesideWork({ type }: StreamCommand): boolean {
  return type === "RecordProcessesEnded" || type === "RecordChecksSent" || type === "SayUrgency";
}

export function leaveOutUrgency({ urgent: _urgent, ...rest }: StreamState): StreamState {
  return rest;
}

function earlierRunAt(turn: number): Place {
  const number = turn + 1;
  return { address: `https://forge.test/shop/runs/${number}`, number };
}

export function trunkReports(
  state: Extract<StreamState, { status: "merged" }>,
  turn: number,
): StreamCommand[] {
  if (state.trunk.kind !== "asked") return [];
  const told = { type: "ReportTrunk", commit: state.commit, reading: state.trunk.reading } as const;
  return [
    { ...told, outcome: { kind: "passed" } },
    { ...told, outcome: { kind: "passed", standsOn: earlierRunAt(turn) } },
    { ...told, outcome: { kind: "refused", gate: "tests", detail: `1 test failed at turn ${turn}` } },
    { ...told, outcome: { kind: "unread", why: "no check was started for it" } },
  ];
}
