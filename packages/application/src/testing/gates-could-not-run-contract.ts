import { MAX_GATE_DETAIL_CHARS } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { LIMIT_MS, type MakeGates, roundNamed } from "./gates-under-test.ts";

export function describeGatesThatCouldNotRun(name: string, make: MakeGates): void {
  describe(`${name}, when a gate could not run`, () => {
    it("says that a gate ended by a signal could not run, with what it printed, and runs none after it", async () => {
      const under = await make();
      const gates = [
        under.passing("lint"),
        under.endedBySignal("tests", "1 test failed"),
        under.passing("later"),
      ];
      const outcome = await under.gates.runRound(roundNamed("with-what-it-printed", under, gates));

      expect(outcome).toEqual({
        kind: "could_not_run",
        gate: "tests",
        detail: expect.stringMatching(/^ended by a signal, with .+\n1 test failed$/),
        indexInRound: 1,
      });
      expect(await under.ran("lint")).toBe(1);
      expect(await under.ran("tests")).toBe(1);
      expect(await under.ran("later")).toBe(0);
    });

    it("says that a gate ended by a signal before it printed could not run, and that it printed nothing", async () => {
      const under = await make();
      const outcome = await under.gates.runRound(
        roundNamed("printed-nothing", under, [under.endedBySignal("tests", "")]),
      );

      expect(outcome).toEqual({
        kind: "could_not_run",
        gate: "tests",
        detail: expect.stringMatching(/^ended by a signal, with .+\nIt printed nothing\.$/),
        indexInRound: 0,
      });
    });

    it("says the beginning of what a gate that could not run printed, cut at the end to the size of an event", async () => {
      const under = await make();
      const printed = `the beginning ${"x".repeat(MAX_GATE_DETAIL_CHARS * 3)} the end`;
      const outcome = await under.gates.runRound(
        roundNamed("cut-at-the-end", under, [under.endedBySignal("tests", printed)]),
      );

      if (outcome.kind !== "could_not_run")
        throw new Error("The gate was not told as one that could not run.");
      expect(outcome.detail).toMatch(/^ended by a signal, with .+\nthe beginning x+$/);
      expect(outcome.detail).toHaveLength(MAX_GATE_DETAIL_CHARS);
    });

    it("says that a gate that went past its time limit and printed nothing could not run, and runs none after it", async () => {
      const under = await make();
      const gates = [under.passing("lint"), under.lasting("slow", LIMIT_MS, ""), under.passing("later")];
      const outcome = await under.gates.runRound(roundNamed("silent", under, gates));

      expect(outcome).toEqual({
        kind: "could_not_run",
        gate: "slow",
        detail: "stopped after 1000 ms\nIt printed nothing.",
        indexInRound: 1,
      });
      expect(await under.ran("slow")).toBe(1);
      expect(await under.ran("later")).toBe(0);
    });

    it("gives the same answer to a round that could not run asked again under the same name, and runs no gate again", async () => {
      const under = await make();
      for (const gate of [under.endedBySignal("aborted", ""), under.lasting("silent", LIMIT_MS, "")]) {
        const asked = roundNamed(gate.name, under, [under.passing("lint"), gate]);
        const ranLint = await under.ran("lint");
        const first = await under.gates.runRound(asked);

        expect(first.kind).toBe("could_not_run");
        expect(await under.gates.runRound(asked)).toEqual(first);
        expect(await under.ran("lint")).toBe(ranLint + 1);
        expect(await under.ran(gate.name)).toBe(1);
      }
    });
  });
}
