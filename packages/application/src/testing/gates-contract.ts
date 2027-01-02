import { EffectIdSchema, MAX_GATE_DETAIL_CHARS, StreamIdSchema } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { type GateRunner, PATCH_VARIABLE } from "../gates/gate-runner.ts";
import type { GateRequest, WorkspaceRef } from "../ports.ts";
import type { GateSpec } from "../project/project.ts";
import { describeEvidenceOfGates } from "./gate-evidence-contract.ts";
import { describeTimesOfGates } from "./gate-times-contract.ts";
import { describeGatesThatCouldNotRun } from "./gates-could-not-run-contract.ts";
import { describeGatesOfLostRun } from "./gates-of-lost-run-contract.ts";
import { describeGatesOutOfTime } from "./gates-out-of-time-contract.ts";
import { describeGatesThatPrintKeys } from "./gates-print-keys-contract.ts";
import { LIMIT_WITH_TIME_TO_PRINT_MS, sameEndingWithAnyTimes } from "./gates-under-test.ts";
import { describeGatesWithWaiterHeldUp } from "./gates-waiter-held-up-contract.ts";
import { TEST_PROJECT } from "./projects.ts";
import { describeGatesThatNothingHolds } from "./unheld-gates-contract.ts";

/** A runner of gates, a workspace to run them in, and the ways to make gates that behave in a given way. */
export type GatesUnderTest = {
  readonly gates: GateRunner;
  readonly workspace: WorkspaceRef;
  /** A gate of that name that passes. */
  passing(name: string): GateSpec;
  /** A gate of that name that prints the text and refuses the work. */
  refusing(name: string, printed: string): GateSpec;
  endedBySignal(name: string, printed: string): GateSpec;
  lasting(name: string, timeoutMs: number, printed: string): GateSpec;
  staying(name: string): GateSpec;
  /** A gate of that name that passes only if its command sees the variable with the value. */
  expecting(name: string, variable: string, value: string): GateSpec;
  /** A gate of that name that passes only if its command does not see the variable. */
  without(name: string, variable: string): GateSpec;
  /** How many times a gate of that name ran. */
  ran(name: string): number | Promise<number>;
  readonly waiterHeldUp?: {
    readonly gatesOfBorosStartedAnew: GateRunner;
    readonly outlastingTheHoldUp: (name: string) => GateSpec;
    readonly holdUpWhoeverWaits: () => Promise<void>;
  };
};

/**
 * What every runner of gates owes the application, whatever stands behind it. An adapter calls this
 * from its own tests, with commands that need no network.
 */
export function describeGateRunner(name: string, make: () => GatesUnderTest | Promise<GatesUnderTest>): void {
  let rounds = 0;
  /** A round under a name of its own, unless the case asks again under the same name. */
  const round = (
    { workspace }: GatesUnderTest,
    gates: readonly GateSpec[],
    parts: Partial<Omit<GateRequest, "gates" | "workspace">> = {},
  ): GateRequest => ({
    ref: { stream: workspace.stream, id: EffectIdSchema.parse(`round-${++rounds}`) },
    workspace,
    repository: TEST_PROJECT.repository,
    gates,
    environment: {},
    ...parts,
  });

  describe(`${name}, as the gates of a project`, () => {
    it("passes when every gate passes, and runs each once", async () => {
      const under = await make();
      const outcome = await under.gates.runRound(
        round(under, [under.passing("lint"), under.passing("tests")]),
      );

      expect(outcome).toMatchObject({ kind: "passed" });
      expect(await under.ran("lint")).toBe(1);
      expect(await under.ran("tests")).toBe(1);
    });

    it("runs the gates in order and ends the round at the first that refuses, naming it", async () => {
      const under = await make();
      const gates = [under.passing("lint"), under.refusing("tests", "1 test failed"), under.passing("later")];
      const outcome = await under.gates.runRound(round(under, gates));

      expect(outcome).toMatchObject({
        kind: "failed",
        gate: "tests",
        detail: expect.stringContaining("1 test failed"),
      });
      expect(await under.ran("lint")).toBe(1);
      expect(await under.ran("tests")).toBe(1);
      expect(await under.ran("later")).toBe(0);
    });

    it("says the place in the round of the gate that refused, which its name alone does not tell", async () => {
      const under = await make();
      const twoOfOneName = [under.passing("tests"), under.refusing("tests", "1 test failed")];
      const second = await under.gates.runRound(round(under, twoOfOneName));
      expect(second).toMatchObject({ kind: "failed", gate: "tests", indexInRound: 1 });

      const first = await under.gates.runRound(round(under, [...twoOfOneName].reverse()));
      expect(first).toMatchObject({ kind: "failed", gate: "tests", indexInRound: 0 });
      expect(await under.ran("tests")).toBe(3);
    });

    it("says the end of what a refusing gate printed, cut at the beginning to the size of an event", async () => {
      const under = await make();
      const printed = `the beginning ${"x".repeat(MAX_GATE_DETAIL_CHARS * 3)} expected 2, got 3`;
      const outcome = await under.gates.runRound(round(under, [under.refusing("tests", printed)]));

      if (outcome.kind !== "failed") throw new Error("The gate did not refuse.");
      expect(outcome.gate).toBe("tests");
      expect(outcome.detail).toContain("expected 2, got 3");
      expect(outcome.detail).not.toContain("the beginning");
      expect(outcome.detail.length).toBeLessThanOrEqual(MAX_GATE_DETAIL_CHARS);
    });

    it("fails a gate that ends with an ordinary exit code and prints nothing", async () => {
      const under = await make();
      const outcome = await under.gates.runRound(round(under, [under.refusing("tests", "")]));

      expect(outcome).toMatchObject({ kind: "failed", gate: "tests" });
    });

    it("fails a gate that printed and went on past its time limit, says the limit, and runs none after it", async () => {
      const under = await make();
      const gates = [
        under.passing("lint"),
        under.lasting("slow", LIMIT_WITH_TIME_TO_PRINT_MS, "still at the first test"),
        under.passing("later"),
      ];
      const outcome = await under.gates.runRound(round(under, gates));

      expect(outcome).toMatchObject({
        kind: "failed",
        gate: "slow",
        detail: "still at the first test\nstopped after 3000 ms",
        indexInRound: 1,
      });
      expect(await under.ran("slow")).toBe(1);
      expect(await under.ran("later")).toBe(0);
    });

    it("gives the same answer to a passing round asked again under the same name, and runs no gate again", async () => {
      const under = await make();
      const asked = round(under, [under.passing("lint"), under.passing("tests")]);
      const first = await under.gates.runRound(asked);

      expect(await under.gates.runRound(asked)).toEqual(first);
      expect(await under.ran("lint")).toBe(1);
      expect(await under.ran("tests")).toBe(1);
    });

    it("gives the same answer to a refused round asked again under the same name, and runs no gate again", async () => {
      const under = await make();
      const asked = round(under, [under.passing("lint"), under.refusing("tests", "1 test failed")]);
      const first = await under.gates.runRound(asked);

      expect(first.kind).toBe("failed");
      expect(await under.gates.runRound(asked)).toEqual(first);
      expect(await under.ran("lint")).toBe(1);
      expect(await under.ran("tests")).toBe(1);
    });

    it("answers a round asked again under the same name with other gates by the gates it now has", async () => {
      const under = await make();
      const asked = round(under, [under.passing("lint"), under.refusing("tests", "1 test failed")]);
      expect((await under.gates.runRound(asked)).kind).toBe("failed");

      const otherCommand = { ...asked, gates: [under.passing("lint"), under.passing("tests")] };
      expect(await under.gates.runRound(otherCommand)).toMatchObject({ kind: "passed" });
      const otherGate = { ...asked, gates: [under.passing("lint"), under.passing("quick")] };
      expect(await under.gates.runRound(otherGate)).toMatchObject({ kind: "passed" });

      expect(await under.ran("lint")).toBe(1);
      expect(await under.ran("tests")).toBe(2);
      expect(await under.ran("quick")).toBe(1);
    });

    it("runs anew a gate that is asked its earlier command again, after another under the same name", async () => {
      const under = await make();
      const asked = round(under, [under.refusing("tests", "1 test failed")]);
      const first = await under.gates.runRound(asked);
      expect(first.kind).toBe("failed");
      expect(await under.gates.runRound({ ...asked, gates: [under.passing("tests")] })).toMatchObject({
        kind: "passed",
      });

      expect(await under.gates.runRound(asked)).toEqual(sameEndingWithAnyTimes(first));
      expect(await under.ran("tests")).toBe(3);
    });

    it("does not run again a gate that ended, left the round and is asked the same when it comes back", async () => {
      const under = await make();
      const asked = round(under, [under.passing("old")]);
      await under.gates.runRound(asked);
      await under.gates.runRound({ ...asked, gates: [under.passing("new")] });

      expect(await under.gates.runRound(asked)).toMatchObject({ kind: "passed" });
      expect(await under.ran("old")).toBe(1);
      expect(await under.ran("new")).toBe(1);
    });

    it("runs the same gates again under another name, or under the same name in another stream", async () => {
      const under = await make();
      const asked = round(under, [under.passing("tests")]);
      await under.gates.runRound(asked);
      await under.gates.runRound(round(under, asked.gates));
      const elsewhere = { ...asked.ref, stream: StreamIdSchema.parse(`other-${asked.ref.stream}`) };
      await under.gates.runRound({ ...asked, ref: elsewhere });

      expect(await under.ran("tests")).toBe(3);
    });

    it("gives every gate of the round the variables of the project, not only the first", async () => {
      const under = await make();
      const gates = [
        under.expecting("first", "STORE_DIR", "/caches/store"),
        under.expecting("second", "TOOLS", "on"),
        under.expecting("third", "STORE_DIR", "/caches/store"),
      ];
      const environment = { STORE_DIR: "/caches/store", TOOLS: "on" };
      expect(await under.gates.runRound(round(under, gates, { environment }))).toMatchObject({
        kind: "passed",
      });

      const otherwise = await under.gates.runRound(
        round(under, gates, { environment: { ...environment, TOOLS: "off" } }),
      );
      expect(otherwise).toMatchObject({ kind: "failed", gate: "second" });
    });

    it("tells every held gate where the patch is, over a variable of the project of the same name", async () => {
      const under = await make();
      const patch = `${under.workspace.path}/stream.patch`;
      const gates = [
        under.expecting("first", PATCH_VARIABLE, patch),
        under.expecting("second", PATCH_VARIABLE, patch),
        under.expecting("kept", "STORE_DIR", "/caches/store"),
      ];
      const environment = { [PATCH_VARIABLE]: "/somewhere/else.patch", STORE_DIR: "/caches/store" };
      expect(await under.gates.runRound(round(under, gates, { environment, patch }))).toMatchObject({
        kind: "passed",
      });

      const told = await under.gates.runRound(
        round(under, [under.without("unaware", PATCH_VARIABLE)], { patch }),
      );
      expect(told).toMatchObject({ kind: "failed", gate: "unaware" });
    });

    it("tells no gate of a patch when there is none", async () => {
      const under = await make();
      const gates = [under.without("first", PATCH_VARIABLE), under.without("second", PATCH_VARIABLE)];
      const environment = { STORE_DIR: "/caches/store" };
      expect(await under.gates.runRound(round(under, gates, { environment }))).toMatchObject({
        kind: "passed",
      });
    });
  });

  describeGatesThatCouldNotRun(name, make);
  describeGatesThatPrintKeys(name, make);
  describeEvidenceOfGates(name, make);
  describeGatesThatNothingHolds(name, make);
  describeTimesOfGates(name, make);
  describeGatesWithWaiterHeldUp(name, make);
  describeGatesOfLostRun(name, make);
  describeGatesOutOfTime(name, make);
}
