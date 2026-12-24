import type { StreamCommand } from "../work/commands.ts";
import type { StreamState } from "../work/state.ts";
import { FIRST_READING } from "../work/trunk.ts";

/** What a walk tells a stream that answers no ask of it: where the record of its change is, and how the trunk read after it. */

/** A walk knows this many places for the record of a change: a stream is told the same one again, and another one. */
const RECORD_PLACES = 2;

/** Where whoever opened the record of the change says it is seen, decided by the turn. */
export function recordAt(turn: number): StreamCommand {
  const number = (turn % RECORD_PLACES) + 1;
  return { type: "RecordChange", record: { address: `https://forge.test/shop/pull/${number}`, number } };
}

/**
 * What the checks could say of the trunk after a merge, at a reading: it passed, a check refused it,
 * or nothing judged it. A stream whose trunk was read is told again what it was told at its first.
 */
export function trunkReports(
  state: Extract<StreamState, { status: "merged" }>,
  turn: number,
): StreamCommand[] {
  const reading = state.trunk.kind === "asked" ? state.trunk.reading : FIRST_READING;
  const told = { type: "ReportTrunk", commit: state.commit, reading } as const;
  return [
    { ...told, outcome: { kind: "passed" } },
    { ...told, outcome: { kind: "refused", gate: "tests", detail: `1 test failed at turn ${turn}` } },
    { ...told, outcome: { kind: "unread", why: "no check was started for it" } },
  ];
}
