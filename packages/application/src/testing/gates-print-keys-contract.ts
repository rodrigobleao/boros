import { MAX_GATE_DETAIL_CHARS } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { type MakeGates, roundNamed } from "./gates-under-test.ts";
import {
  holdsPartOfPrintedKey,
  MARK_OF_PRINTED_KEY,
  TEXT_WITH_KEY,
  TEXT_WITH_MARK,
  writeTextsWithKeyAtCut,
} from "./printed-keys.ts";

type EndingWithKey = {
  readonly how: string;
  readonly ending: "refusing" | "endedBySignal";
  readonly judgesNoWork: boolean;
};

const ENDINGS_WITH_KEY: readonly EndingWithKey[] = [
  { how: "refused the work", ending: "refusing", judgesNoWork: false },
  { how: "was ended by a signal", ending: "endedBySignal", judgesNoWork: false },
  { how: "judged no work and ended with an exit code", ending: "refusing", judgesNoWork: true },
];

async function readToldOfGate(
  under: Awaited<ReturnType<MakeGates>>,
  { ending, judgesNoWork }: EndingWithKey,
  printed: string,
  round: string,
) {
  const asked = roundNamed(round, under, [{ ...under[ending]("tests", printed), judgesNoWork }]);
  const outcome = await under.gates.runRound(asked);
  const evidence = await under.gates.evidenceOfFailedGate(asked);
  return { detail: outcome.kind === "passed" ? "" : outcome.detail, firstLines: evidence?.firstLines ?? "" };
}

export function describeGatesThatPrintKeys(name: string, make: MakeGates): void {
  describe.each(ENDINGS_WITH_KEY)(`${name}, when a gate that $how printed a key`, (ending) => {
    it("says a mark in place of its line, in the detail and in the first lines", async () => {
      const { detail, firstLines } = await readToldOfGate(await make(), ending, TEXT_WITH_KEY, "with-a-key");
      expect(detail).toContain(TEXT_WITH_MARK);
      expect(firstLines).toBe(TEXT_WITH_MARK);
      expect(holdsPartOfPrintedKey(detail)).toBe(false);
    });

    it("says no part of a key that is where what it printed is cut", async () => {
      const under = await make();
      for (const [index, printed] of writeTextsWithKeyAtCut(MAX_GATE_DETAIL_CHARS).entries()) {
        const { detail, firstLines } = await readToldOfGate(under, ending, printed, `key-at-cut-${index}`);
        expect(detail).toContain(MARK_OF_PRINTED_KEY);
        expect(firstLines).toContain(MARK_OF_PRINTED_KEY);
        expect(holdsPartOfPrintedKey(`${detail}\n${firstLines}`)).toBe(false);
      }
    });
  });
}
