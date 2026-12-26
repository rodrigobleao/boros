import type { StreamCommand } from "../work/commands.ts";
import type { Place } from "../work/place.ts";
import type { StreamState } from "../work/state.ts";

const RECORD_PLACES_A_WALK_KNOWS = 2;

export function recordAt(turn: number): StreamCommand {
  const number = (turn % RECORD_PLACES_A_WALK_KNOWS) + 1;
  return { type: "RecordChange", record: { address: `https://forge.test/shop/pull/${number}`, number } };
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
