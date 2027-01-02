import { describe, expect, it } from "vitest";
import type { GateOfRound } from "../gates/gate-runner.ts";
import type { GatesUnderTest } from "./gates-contract.ts";
import { LIMIT_MS, LIMIT_WITH_TIME_TO_PRINT_MS, type MakeGates, roundNamed } from "./gates-under-test.ts";

type CaseOfEnding = {
  readonly id: string;
  readonly that: string;
  readonly kind: "failed" | "could_not_run";
  readonly ranOutOfTime: boolean;
  readonly gate: (under: GatesUnderTest) => GateOfRound;
};

const CASES: readonly CaseOfEnding[] = [
  {
    id: "time-lasted",
    that: "is true of one that printed and went past its limit",
    kind: "failed",
    ranOutOfTime: true,
    gate: (under) => under.lasting("slow", LIMIT_WITH_TIME_TO_PRINT_MS, "still at the first test"),
  },
  {
    id: "time-silent",
    that: "is true of one that went past its limit in silence",
    kind: "could_not_run",
    ranOutOfTime: true,
    gate: (under) => under.lasting("silent", LIMIT_MS, ""),
  },
  {
    id: "time-no-work",
    that: "is true of one that judges no work, printed and went past its limit",
    kind: "could_not_run",
    ranOutOfTime: true,
    gate: (under) => ({
      ...under.lasting("install", LIMIT_WITH_TIME_TO_PRINT_MS, "still at the first package"),
      judgesNoWork: true,
    }),
  },
  {
    id: "time-refused",
    that: "is false of one that refused the work, though it printed that something was stopped",
    kind: "failed",
    ranOutOfTime: false,
    gate: (under) => under.refusing("tests", "stopped after 1000 ms"),
  },
  {
    id: "time-no-work-refused",
    that: "is false of one that judges no work and ended with an exit code",
    kind: "could_not_run",
    ranOutOfTime: false,
    gate: (under) => ({ ...under.refusing("fetch", "no registry"), judgesNoWork: true }),
  },
  {
    id: "time-signal",
    that: "is false of one that a signal ended",
    kind: "could_not_run",
    ranOutOfTime: false,
    gate: (under) => under.endedBySignal("aborted", ""),
  },
];

export function describeGatesOutOfTime(name: string, make: MakeGates): void {
  describe(`${name}, whether the gate that ended a round was stopped at its time limit`, () => {
    it.each(CASES)("$that, also when the round is asked again", async ({ id, kind, ranOutOfTime, gate }) => {
      const under = await make();
      const last = gate(under);
      const asked = roundNamed(id, under, [under.passing("lint"), last]);
      const first = await under.gates.runRound(asked);

      expect(first).toMatchObject({ kind, gate: last.name, indexInRound: 1, ranOutOfTime });
      expect(await under.gates.runRound(asked)).toEqual(first);
      expect(await under.ran(last.name)).toBe(1);
    });
  });
}
