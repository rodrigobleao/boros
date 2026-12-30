import { MAX_GATE_DETAIL_CHARS } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import type { GateOfRound } from "../gates/gate-runner.ts";
import type { GateSpec } from "../project/project.ts";
import { LIMIT_MS, LIMIT_WITH_TIME_TO_PRINT_MS, type MakeGates, roundNamed } from "./gates-under-test.ts";

function judgingNoWork(gate: GateSpec): GateOfRound {
  return { ...gate, judgesNoWork: true };
}

function describeGatesThatJudgeNoWork(name: string, make: MakeGates): void {
  describe(`${name}, when a gate judges no work`, () => {
    it("says that one that ended with an exit code could not run, with that code first and then what it printed, and runs none after it", async () => {
      const under = await make();
      const install = judgingNoWork(under.refusing("install", "no registry\nno packages"));
      const gates = [judgingNoWork(under.passing("fetch")), install, judgingNoWork(under.passing("later"))];
      const asked = roundNamed("no-work-refused", under, gates);
      const outcome = await under.gates.runRound(asked);

      expect(outcome).toMatchObject({
        kind: "could_not_run",
        gate: "install",
        detail: "exit code 1\nno registry\nno packages",
        indexInRound: 1,
      });
      expect(await under.gates.runRound(asked)).toEqual(outcome);
      expect(await under.ran("install")).toBe(1);
      expect(await under.ran("later")).toBe(0);
    });

    it("says that one that ended with an exit code before it printed could not run, and that it printed nothing", async () => {
      const under = await make();
      const install = judgingNoWork(under.refusing("install", ""));

      expect(await under.gates.runRound(roundNamed("no-work-silent", under, [install]))).toMatchObject({
        kind: "could_not_run",
        gate: "install",
        detail: "exit code 1\nIt printed nothing.",
        indexInRound: 0,
      });
    });

    it("says the beginning of what one that ended with an exit code printed, cut at the end to the size of an event", async () => {
      const under = await make();
      const printed = `the beginning ${"x".repeat(MAX_GATE_DETAIL_CHARS * 3)} the end`;
      const install = judgingNoWork(under.refusing("install", printed));
      const outcome = await under.gates.runRound(roundNamed("no-work-long", under, [install]));

      if (outcome.kind !== "could_not_run")
        throw new Error("The gate was not told as one that could not run.");
      expect(outcome.detail).toMatch(/^exit code 1\nthe beginning x+$/);
      expect(outcome.detail).toHaveLength(MAX_GATE_DETAIL_CHARS);
    });

    it("says that one that printed and went on past its time limit could not run, with the limit first", async () => {
      const under = await make();
      const slow = under.lasting("install", LIMIT_WITH_TIME_TO_PRINT_MS, "still at the first package");

      expect(
        await under.gates.runRound(roundNamed("no-work-lasted", under, [judgingNoWork(slow)])),
      ).toMatchObject({
        kind: "could_not_run",
        gate: "install",
        detail: "stopped after 3000 ms\nstill at the first package",
        indexInRound: 0,
      });
    });

    it("goes on after one that passes, and has the gate after it refuse the work as any other", async () => {
      const under = await make();
      const gates = [judgingNoWork(under.passing("install")), under.refusing("tests", "1 test failed")];

      expect(await under.gates.runRound(roundNamed("no-work-passed", under, gates))).toMatchObject({
        kind: "failed",
        gate: "tests",
        detail: expect.stringContaining("1 test failed"),
        indexInRound: 1,
      });
    });
  });
}

export function describeGatesThatCouldNotRun(name: string, make: MakeGates): void {
  describeGatesThatJudgeNoWork(name, make);
  describe(`${name}, when a gate could not run`, () => {
    it("says that a gate ended by a signal could not run, with what it printed, and runs none after it", async () => {
      const under = await make();
      const gates = [
        under.passing("lint"),
        under.endedBySignal("tests", "1 test failed"),
        under.passing("later"),
      ];
      const outcome = await under.gates.runRound(roundNamed("with-what-it-printed", under, gates));

      expect(outcome).toMatchObject({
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

      expect(outcome).toMatchObject({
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

      expect(outcome).toMatchObject({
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
