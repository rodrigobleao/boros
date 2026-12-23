import { EffectIdSchema, MAX_GATE_DETAIL_CHARS, StreamIdSchema } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { type GateRequest, type GateRunner, PATCH_VARIABLE, type WorkspaceRef } from "../ports.ts";
import type { GateSpec } from "../project.ts";

/** A runner of gates, a workspace to run them in, and the ways to make gates that behave in a given way. */
export type GatesUnderTest = {
  readonly gates: GateRunner;
  readonly workspace: WorkspaceRef;
  /** A gate of that name that passes. */
  passing(name: string): GateSpec;
  /** A gate of that name that prints the text and refuses the work. */
  refusing(name: string, printed: string): GateSpec;
  /** A gate of that name that goes on past the given time limit. */
  lasting(name: string, timeoutMs: number): GateSpec;
  /** A gate of that name that passes only if its command sees the variable with the value. */
  expecting(name: string, variable: string, value: string): GateSpec;
  /** A gate of that name that passes only if its command does not see the variable. */
  without(name: string, variable: string): GateSpec;
  /** How many times a gate of that name ran. */
  ran(name: string): number | Promise<number>;
};

/** Long enough for a few commands one after the other when the machine is busy, as in the tests of the adapter. */
const CONTRACT_TIMEOUT_MS = 30_000;

/** The shortest time limit a gate may have: the gate that goes on past it keeps the case short. */
const LIMIT_MS = 1_000;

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
    gates,
    environment: {},
    ...parts,
  });

  describe(`${name}, as the gates of a project`, { timeout: CONTRACT_TIMEOUT_MS }, () => {
    it("passes when every gate passes, and runs each once", async () => {
      const under = await make();
      const outcome = await under.gates.run(round(under, [under.passing("lint"), under.passing("tests")]));

      expect(outcome).toEqual({ kind: "passed" });
      expect(await under.ran("lint")).toBe(1);
      expect(await under.ran("tests")).toBe(1);
    });

    it("runs the gates in order and ends the round at the first that refuses, naming it", async () => {
      const under = await make();
      const gates = [under.passing("lint"), under.refusing("tests", "1 test failed"), under.passing("later")];
      const outcome = await under.gates.run(round(under, gates));

      expect(outcome).toMatchObject({
        kind: "failed",
        gate: "tests",
        detail: expect.stringContaining("1 test failed"),
      });
      expect(await under.ran("lint")).toBe(1);
      expect(await under.ran("tests")).toBe(1);
      expect(await under.ran("later")).toBe(0);
    });

    it("says the end of what a refusing gate printed, cut at the beginning to the size of an event", async () => {
      const under = await make();
      const printed = `the beginning ${"x".repeat(MAX_GATE_DETAIL_CHARS * 3)} expected 2, got 3`;
      const outcome = await under.gates.run(round(under, [under.refusing("tests", printed)]));

      if (outcome.kind !== "failed") throw new Error("The gate did not refuse.");
      expect(outcome.gate).toBe("tests");
      expect(outcome.detail).toContain("expected 2, got 3");
      expect(outcome.detail).not.toContain("the beginning");
      expect(outcome.detail.length).toBeLessThanOrEqual(MAX_GATE_DETAIL_CHARS);
    });

    it("fails a gate that goes on past its time limit, says the limit, and runs none after it", async () => {
      const under = await make();
      const gates = [under.passing("lint"), under.lasting("slow", LIMIT_MS), under.passing("later")];
      const outcome = await under.gates.run(round(under, gates));

      expect(outcome).toMatchObject({
        kind: "failed",
        gate: "slow",
        detail: expect.stringMatching(/stopped after 1000 ms/),
      });
      expect(await under.ran("slow")).toBe(1);
      expect(await under.ran("later")).toBe(0);
    });

    it("gives the same answer to a passing round asked again under the same name, and runs no gate again", async () => {
      const under = await make();
      const asked = round(under, [under.passing("lint"), under.passing("tests")]);
      const first = await under.gates.run(asked);

      expect(await under.gates.run(asked)).toEqual(first);
      expect(await under.ran("lint")).toBe(1);
      expect(await under.ran("tests")).toBe(1);
    });

    it("gives the same answer to a refused round asked again under the same name, and runs no gate again", async () => {
      const under = await make();
      const asked = round(under, [under.passing("lint"), under.refusing("tests", "1 test failed")]);
      const first = await under.gates.run(asked);

      expect(first.kind).toBe("failed");
      expect(await under.gates.run(asked)).toEqual(first);
      expect(await under.ran("lint")).toBe(1);
      expect(await under.ran("tests")).toBe(1);
    });

    it("answers a round asked again under the same name with other gates by the gates it now has", async () => {
      const under = await make();
      const asked = round(under, [under.passing("lint"), under.refusing("tests", "1 test failed")]);
      expect((await under.gates.run(asked)).kind).toBe("failed");

      const otherCommand = { ...asked, gates: [under.passing("lint"), under.passing("tests")] };
      expect(await under.gates.run(otherCommand)).toEqual({ kind: "passed" });
      const otherGate = { ...asked, gates: [under.passing("lint"), under.passing("quick")] };
      expect(await under.gates.run(otherGate)).toEqual({ kind: "passed" });

      expect(await under.ran("lint")).toBe(1);
      expect(await under.ran("tests")).toBe(2);
      expect(await under.ran("quick")).toBe(1);
    });

    it("runs anew a gate that is asked its earlier command again, after another under the same name", async () => {
      const under = await make();
      const asked = round(under, [under.refusing("tests", "1 test failed")]);
      const first = await under.gates.run(asked);
      expect(first.kind).toBe("failed");
      expect(await under.gates.run({ ...asked, gates: [under.passing("tests")] })).toEqual({
        kind: "passed",
      });

      expect(await under.gates.run(asked)).toEqual(first);
      expect(await under.ran("tests")).toBe(3);
    });

    it("does not run again a gate that ended, left the round and is asked the same when it comes back", async () => {
      const under = await make();
      const asked = round(under, [under.passing("old")]);
      await under.gates.run(asked);
      await under.gates.run({ ...asked, gates: [under.passing("new")] });

      expect(await under.gates.run(asked)).toEqual({ kind: "passed" });
      expect(await under.ran("old")).toBe(1);
      expect(await under.ran("new")).toBe(1);
    });

    it("runs the same gates again under another name, or under the same name in another stream", async () => {
      const under = await make();
      const asked = round(under, [under.passing("tests")]);
      await under.gates.run(asked);
      await under.gates.run(round(under, asked.gates));
      const elsewhere = { ...asked.ref, stream: StreamIdSchema.parse(`other-${asked.ref.stream}`) };
      await under.gates.run({ ...asked, ref: elsewhere });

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
      expect(await under.gates.run(round(under, gates, { environment }))).toEqual({ kind: "passed" });

      const otherwise = await under.gates.run(
        round(under, gates, { environment: { ...environment, TOOLS: "off" } }),
      );
      expect(otherwise).toMatchObject({ kind: "failed", gate: "second" });
    });

    it("tells every gate where the patch is, over a variable of the project of the same name", async () => {
      const under = await make();
      const patch = `${under.workspace.path}/stream.patch`;
      const gates = [
        under.expecting("first", PATCH_VARIABLE, patch),
        under.expecting("second", PATCH_VARIABLE, patch),
        under.expecting("kept", "STORE_DIR", "/caches/store"),
      ];
      const environment = { [PATCH_VARIABLE]: "/somewhere/else.patch", STORE_DIR: "/caches/store" };
      expect(await under.gates.run(round(under, gates, { environment, patch }))).toEqual({ kind: "passed" });

      const told = await under.gates.run(round(under, [under.without("unaware", PATCH_VARIABLE)], { patch }));
      expect(told).toMatchObject({ kind: "failed", gate: "unaware" });
    });

    it("tells no gate of a patch when there is none", async () => {
      const under = await make();
      const gates = [under.without("first", PATCH_VARIABLE), under.without("second", PATCH_VARIABLE)];
      const environment = { STORE_DIR: "/caches/store" };
      expect(await under.gates.run(round(under, gates, { environment }))).toEqual({ kind: "passed" });
    });
  });
}
