import type { Place } from "../plan/place.ts";
import {
  CommitIdSchema,
  MAX_GATE_NAME_CHARS,
  NOTHING_ASKED,
  type PurposeReachingRemote,
} from "../plan/plan.ts";
import { EffectIdSchema, ID_MAX_CHARS } from "../shared/ids.ts";
import { InstantSchema } from "../shared/instant.ts";
import { MS_PER_SECOND } from "../shared/units.ts";
import { isToldOfRemoteChecks, type StreamCommand, type ToldOfRemoteChecks } from "../state/commands.ts";
import { findTrunkCommitAfterEntry } from "../state/events-trunk.ts";
import { findChecksAwaitedBy } from "../state/evolution.ts";
import type { StreamState, StreamStatus } from "../state/state.ts";
import { trunkComparedAt } from "./trunk-comparisons.ts";

const RECORD_PLACES_A_WALK_KNOWS = 2;

export function recordAt(turn: number): StreamCommand {
  const number = (turn % RECORD_PLACES_A_WALK_KNOWS) + 1;
  return { type: "RecordChange", record: { address: `https://forge.test/shop/pull/${number}`, number } };
}

const URGENCY_IN_A_WALK_EVERY = 4;
const BESIDE_WORK_IN_A_WALK_REPEATS_EVERY = 8;
const CHECKS_SENT_OUT_OF_PLACE_IN_A_WALK_EVERY = 16;
const FIRST_TURN_OF_CHECKS_SENT_OUT_OF_PLACE = 4;
const TURNS_THAT_LOSE_A_START: ReadonlySet<number> = new Set([2, 3, 6]);
const TRUNK_COMPARED_IN_A_WALK_EVERY = 16;
const FIRST_TURN_THAT_COMPARES_THE_TRUNK = 7;
const PROCESSES_LEFT_AT_MOST_IN_A_WALK = 3;

function processesEndedAt(turn: number): StreamCommand {
  const count = (turn % PROCESSES_LEFT_AT_MOST_IN_A_WALK) + 1;
  const told = { type: "RecordProcessesEnded", count } as const;
  return turn % 2 === 0
    ? { ...told, work: "run", effect: EffectIdSchema.parse(`effect-${turn}`) }
    : { ...told, work: "gates", effect: EffectIdSchema.parse(`effect-${turn}-setup`) };
}

const COMMIT_SENT_IN_A_WALK = CommitIdSchema.parse("5e".repeat(20));
const PURPOSE_OF_CHECKS_WHILE: Partial<Record<StreamStatus, PurposeReachingRemote>> = {
  checking: "change",
  reverifying: "integration",
};

function roundToldOfAt(turn: number, state: StreamState) {
  return {
    ask: "ask" in state ? state.ask : NOTHING_ASKED + 1,
    purpose: PURPOSE_OF_CHECKS_WHILE[state.status] ?? "step",
    round: EffectIdSchema.parse(`effect-${turn}`),
  };
}

function sendChecksAt(turn: number, state: StreamState): StreamCommand {
  return { type: "RecordChecksSent", ...roundToldOfAt(turn, state), commit: COMMIT_SENT_IN_A_WALK };
}

export function stuckChecksAt(turn: number, state: StreamState): StreamCommand[] {
  if (findChecksAwaitedBy(state) === undefined) return [];
  const told = roundToldOfAt(turn, state);
  const seen = { stuckJobs: ["verify", `mutation (${turn})`], jobsWaiting: 2, jobsRunning: 0 };
  return [
    { type: "RecordChecksToldStuck", ...told, commit: COMMIT_SENT_IN_A_WALK, ...seen },
    { type: "RecordStuckChecksWentOn", ...told },
  ];
}

export function fillToldOfRemoteChecks(command: ToldOfRemoteChecks): ToldOfRemoteChecks {
  const round = EffectIdSchema.parse(command.round.padEnd(ID_MAX_CHARS, "x"));
  if (command.type !== "RecordChecksToldStuck") return { ...command, round };
  const stuckJobs = command.stuckJobs.map((job) => job.padEnd(MAX_GATE_NAME_CHARS, "x"));
  return { ...command, round, stuckJobs };
}

type StartLost = Extract<StreamCommand, { type: "RecordWorkStartLost" }>;

const ENDINGS_OF_LOST_STARTS: readonly StartLost["ending"][] = [
  { kind: "not_known" },
  { kind: "exit_code", exitCode: 1 },
  { kind: "signal", signal: "SIGKILL" },
  { kind: "ended_by_boros" },
];

function workStartLostAt(turn: number): StreamCommand {
  const number = Math.floor(turn / BESIDE_WORK_IN_A_WALK_REPEATS_EVERY);
  const [ending = { kind: "not_known" }] = ENDINGS_OF_LOST_STARTS.slice(
    number % ENDINGS_OF_LOST_STARTS.length,
  );
  return {
    type: "RecordWorkStartLost",
    work: turn % 2 === 0 ? "run" : "gates",
    effect: EffectIdSchema.parse(`effect-${turn}`),
    ending,
    ...(turn % 3 === 0 ? {} : { lastAliveAt: InstantSchema.parse(turn * MS_PER_SECOND) }),
    ...(turn % 5 === 0 ? {} : { ranForMs: turn * MS_PER_SECOND }),
    ...(turn % 7 < 3 ? {} : { outputEnd: `the last line at turn ${turn}` }),
  };
}

export function besideWorkAt(turn: number, state: StreamState): StreamCommand {
  const isUrgencySaid = turn % URGENCY_IN_A_WALK_EVERY === 1;
  const isOutOfPlace =
    turn % CHECKS_SENT_OUT_OF_PLACE_IN_A_WALK_EVERY === FIRST_TURN_OF_CHECKS_SENT_OUT_OF_PLACE;
  if (turn % TRUNK_COMPARED_IN_A_WALK_EVERY === FIRST_TURN_THAT_COMPARES_THE_TRUNK)
    return trunkComparedAt(turn);
  const areChecksSent = findChecksAwaitedBy(state) !== undefined || isOutOfPlace;
  if (TURNS_THAT_LOSE_A_START.has(turn % BESIDE_WORK_IN_A_WALK_REPEATS_EVERY)) return workStartLostAt(turn);
  if (!isUrgencySaid) return areChecksSent ? sendChecksAt(turn, state) : processesEndedAt(turn);
  return { type: "SayUrgency", urgent: Math.floor(turn / URGENCY_IN_A_WALK_EVERY) % 2 === 0 };
}

export function isToldBesideWork(command: StreamCommand): boolean {
  if (isToldOfRemoteChecks(command)) return true;
  return ["RecordProcessesEnded", "RecordWorkStartLost", "RecordTrunkCompared", "SayUrgency"].includes(
    command.type,
  );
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
  const commit = findTrunkCommitAfterEntry(state);
  const told = { type: "ReportTrunk", commit, reading: state.trunk.reading } as const;
  return [
    { ...told, outcome: { kind: "passed" } },
    { ...told, outcome: { kind: "passed", standsOn: earlierRunAt(turn) } },
    { ...told, outcome: { kind: "refused", gate: "tests", detail: `1 test failed at turn ${turn}` } },
    { ...told, outcome: { kind: "unread", why: "no check was started for it" } },
  ];
}
