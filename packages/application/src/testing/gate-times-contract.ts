import { describe, expect, it } from "vitest";
import type { TimeOfGate } from "../gates/gate-runner.ts";
import type { GateSpec } from "../project/project.ts";
import { LIMIT_MS, LIMIT_WITH_TIME_TO_PRINT_MS, type MakeGates, roundNamed } from "./gates-under-test.ts";

function timeExpectedOf(gate: GateSpec, indexInRound: number): TimeOfGate {
  return { gate: gate.name, indexInRound, tookMs: expect.any(Number), limitMs: gate.timeoutMs };
}

export function describeTimesOfGates(name: string, make: MakeGates): void {
  describe(`${name}, how long its commands took`, () => {
    it("is told of each command of a round that passed, in order, by its name, its place and its limit", async () => {
      const under = await make();
      const install = { ...under.passing("install"), timeoutMs: 40_000 };
      const tests = { ...under.passing("tests"), timeoutMs: 50_000 };
      const outcome = await under.gates.runRound(
        roundNamed("times-passed", under, [install, tests, install]),
      );

      expect(outcome).toEqual({
        kind: "passed",
        times: [
          { gate: "install", indexInRound: 0, tookMs: expect.any(Number), limitMs: 40_000 },
          { gate: "tests", indexInRound: 1, tookMs: expect.any(Number), limitMs: 50_000 },
          { gate: "install", indexInRound: 2, tookMs: expect.any(Number), limitMs: 40_000 },
        ],
      });
    });

    it("is told of the one that refused and of those before it, and of none that never ran", async () => {
      const under = await make();
      const lint = under.passing("lint");
      const tests = under.refusing("tests", "1 test failed");
      const asked = roundNamed("times-refused", under, [lint, tests, under.passing("later")]);

      expect(await under.gates.runRound(asked)).toMatchObject({
        kind: "failed",
        gate: "tests",
        times: [timeExpectedOf(lint, 0), timeExpectedOf(tests, 1)],
      });
    });

    it("is told of one that went past its limit, whether it refused the work or could not run", async () => {
      const under = await make();
      const lint = under.passing("lint");
      for (const [kind, slow] of [
        ["failed", under.lasting("slow", LIMIT_WITH_TIME_TO_PRINT_MS, "still at the first test")],
        ["could_not_run", under.lasting("silent", LIMIT_MS, "")],
      ] as const) {
        const asked = roundNamed(`times-${kind}`, under, [lint, slow, under.passing("later")]);

        expect(await under.gates.runRound(asked)).toMatchObject({
          kind,
          gate: slow.name,
          times: [timeExpectedOf(lint, 0), timeExpectedOf(slow, 1)],
        });
      }
    });

    it("is told of one that a signal ended", async () => {
      const under = await make();
      const aborted = under.endedBySignal("aborted", "");

      expect(await under.gates.runRound(roundNamed("times-signal", under, [aborted]))).toMatchObject({
        kind: "could_not_run",
        times: [timeExpectedOf(aborted, 0)],
      });
    });

    it("is the same when a round is asked again under the same name, however it ended", async () => {
      const under = await make();
      for (const [id, last] of [
        ["times-again-passed", under.passing("tests")],
        ["times-again-refused", under.refusing("tests", "1 test failed")],
        ["times-again-signal", under.endedBySignal("tests", "")],
      ] as const) {
        const asked = roundNamed(id, under, [under.passing("lint"), last]);
        const { times } = await under.gates.runRound(asked);

        expect(times).toHaveLength(2);
        expect((await under.gates.runRound(asked)).times).toEqual(times);
      }
      expect(await under.ran("tests")).toBe(3);
    });
  });
}
