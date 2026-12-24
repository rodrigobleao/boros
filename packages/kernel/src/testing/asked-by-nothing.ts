import type { StreamCommand } from "../work/commands.ts";
import type { StreamState } from "../work/state.ts";

/** What a walk tells a stream that answers no ask of it: where the record of its change is, and how the trunk read after it. */

/** A walk knows this many places for the record of a change: a stream is told the same one again, and another one. */
const RECORD_PLACES = 2;

/** Where whoever opened the record of the change says it is seen, decided by the turn. */
export function recordAt(turn: number): StreamCommand {
  const number = (turn % RECORD_PLACES) + 1;
  return { type: "RecordChange", record: { address: `https://forge.test/shop/pull/${number}`, number } };
}

/**
 * What the checks could say of the trunk after a merge, at the reading that the stream waits for:
 * it passed, a check refused it, or nothing judged it. A stream whose trunk was read waits for
 * nothing and gets none: what a report told again does to it is shown apart.
 */
export function trunkReports(
  state: Extract<StreamState, { status: "merged" }>,
  turn: number,
): StreamCommand[] {
  if (state.trunk.kind !== "asked") return [];
  const told = { type: "ReportTrunk", commit: state.commit, reading: state.trunk.reading } as const;
  return [
    { ...told, outcome: { kind: "passed" } },
    { ...told, outcome: { kind: "refused", gate: "tests", detail: `1 test failed at turn ${turn}` } },
    { ...told, outcome: { kind: "unread", why: "no check was started for it" } },
  ];
}
