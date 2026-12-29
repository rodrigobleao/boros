import type { Place } from "../plan/place.ts";
import { EffectIdSchema } from "../shared/ids.ts";
import type { StreamCommand } from "../state/commands.ts";
import type { StreamState } from "../state/state.ts";

const RECORD_PLACES_A_WALK_KNOWS = 2;

export function recordAt(turn: number): StreamCommand {
  const number = (turn % RECORD_PLACES_A_WALK_KNOWS) + 1;
  return { type: "RecordChange", record: { address: `https://forge.test/shop/pull/${number}`, number } };
}

const PROCESSES_LEFT_AT_MOST_IN_A_WALK = 3;

export function processesEndedAt(turn: number): StreamCommand {
  const count = (turn % PROCESSES_LEFT_AT_MOST_IN_A_WALK) + 1;
  const told = { type: "RecordProcessesEnded", count } as const;
  return turn % 2 === 0
    ? { ...told, work: "run", effect: EffectIdSchema.parse(`effect-${turn}`) }
    : { ...told, work: "gates", effect: EffectIdSchema.parse(`effect-${turn}-setup`) };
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
