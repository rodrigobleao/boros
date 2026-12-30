import { describe, expect, it } from "vitest";
import type { GateOfRound } from "../gates/gate-runner.ts";
import { type GateRequest, PATCH_VARIABLE } from "../ports.ts";
import { ContainerSchema, type GateSpec } from "../project/project.ts";
import { type MakeGates, roundNamed, sameEndingWithAnyTimes } from "./gates-under-test.ts";

function withNothingHolding(gate: GateSpec): GateOfRound {
  return { ...gate, unheld: true };
}

function withOnlyGate(request: GateRequest, gate: GateOfRound): GateRequest {
  return { ...request, gates: [gate] };
}

export function describeGatesThatNothingHolds(name: string, make: MakeGates): void {
  describe(`${name}, asked for a gate that nothing holds`, () => {
    it("runs it at its place among the others, once, and gives the same answer when asked again", async () => {
      const under = await make();
      const gates = [
        under.passing("install"),
        withNothingHolding(under.passing("machine")),
        withNothingHolding(under.refusing("tests", "1 test failed")),
        under.passing("later"),
      ];
      const asked = roundNamed("unheld-among-others", under, gates);
      const first = await under.gates.runRound(asked);

      expect(first).toMatchObject({
        kind: "failed",
        gate: "tests",
        detail: expect.stringContaining("1 test failed"),
        indexInRound: 2,
      });
      expect(await under.gates.runRound(asked)).toEqual(first);
      for (const ranOnce of ["install", "machine", "tests"]) expect(await under.ran(ranOnce)).toBe(1);
      expect(await under.ran("later")).toBe(0);
    });

    it("tells it the variables of the project and of no patch, and the held gates beside it of both", async () => {
      const under = await make();
      const patch = `${under.workspace.path}/stream.patch`;
      const gates = [
        under.expecting("held-before", PATCH_VARIABLE, patch),
        withNothingHolding(under.expecting("variables", "STORE_DIR", "/caches/store")),
        withNothingHolding(under.without("patch", PATCH_VARIABLE)),
        under.expecting("held-after", PATCH_VARIABLE, patch),
      ];
      const environment = { STORE_DIR: "/caches/store" };
      const asked = { ...roundNamed("unheld-told", under, gates), environment, patch };

      expect(await under.gates.runRound(asked)).toMatchObject({ kind: "passed" });
    });

    it.each(["HOME", "TMPDIR"])(
      "gives it a %s of its own, over a variable of the project of the same name, which a held gate is told",
      async (variable) => {
        const under = await make();
        const gates = [
          under.expecting("held", variable, "/of/the/project"),
          withNothingHolding(under.expecting("unheld", variable, "/of/the/project")),
        ];
        const environment = { [variable]: "/of/the/project" };
        const asked = { ...roundNamed(`unheld-own-${variable}`, under, gates), environment };

        expect(await under.gates.runRound(asked)).toMatchObject({ kind: "failed", gate: "unheld" });
        const missing = { ...roundNamed(`unheld-has-${variable}`, under, []), environment: {} };
        const looksForNone = withNothingHolding(under.without("unheld", variable));
        const answer = await under.gates.runRound(withOnlyGate(missing, looksForNone));
        expect(answer).toMatchObject({ kind: "failed", gate: "unheld" });
      },
    );

    it("never takes the answer of a held gate for that of one that nothing holds, nor the other way", async () => {
      const under = await make();
      const held = under.refusing("tests", "1 test failed");
      const unheld = withNothingHolding(held);
      for (const [round, first, second] of [
        ["held-first", held, unheld],
        ["unheld-first", unheld, held],
      ] as const) {
        const before = await under.ran("tests");
        const asked = roundNamed(round, under, [first]);
        await under.gates.runRound(asked);
        const otherwise = withOnlyGate(asked, second);
        expect(await under.gates.evidenceOfFailedGate(otherwise)).toBeUndefined();

        expect(await under.gates.runRound(otherwise)).toMatchObject({ kind: "failed", gate: "tests" });
        expect(await under.ran("tests")).toBe(before + 2);
        expect(await under.gates.evidenceOfFailedGate(asked)).toBeUndefined();
      }
    });

    it("takes a gate that says it is not unheld for one that says nothing, and does not run it again", async () => {
      const under = await make();
      const gate = under.passing("tests");
      const asked = roundNamed("not-unheld", under, [gate]);
      await under.gates.runRound(asked);

      const saidSo = withOnlyGate(asked, { ...gate, unheld: false });
      expect(await under.gates.runRound(saidSo)).toMatchObject({ kind: "passed" });
      expect(await under.ran("tests")).toBe(1);
    });

    it("has the evidence of one that failed, until the round is forgotten and runs anew", async () => {
      const under = await make();
      const gate = withNothingHolding(under.refusing("tests", "1 test failed"));
      const asked = roundNamed("unheld-evidence", under, [gate]);
      const first = await under.gates.runRound(asked);

      expect(await under.gates.evidenceOfFailedGate(asked)).toEqual({
        kind: "failed",
        gate: "tests",
        ending: { kind: "exited", exitCode: 1 },
        firstLines: "1 test failed",
      });
      await under.gates.forgetRound(asked.ref);
      expect(await under.gates.evidenceOfFailedGate(asked)).toBeUndefined();
      expect(await under.gates.runRound(asked)).toEqual(sameEndingWithAnyTimes(first));
      expect(await under.ran("tests")).toBe(2);
    });

    it("refuses a round that also has a container, says so, and starts none of its gates", async () => {
      const under = await make();
      const gates = [under.passing("lint"), withNothingHolding(under.passing("tests"))];
      const inContainer = { container: ContainerSchema.parse({ image: "tools:1" }), tree: "/tree" };
      const asked = { ...roundNamed("unheld-in-container", under, gates), inContainer };

      await expect(under.gates.runRound(asked)).rejects.toThrow(
        /^The gate tests is to run with nothing holding it, and its round runs in a container\. No gate of the round was started\.$/,
      );
      expect(await under.ran("lint")).toBe(0);
      expect(await under.ran("tests")).toBe(0);
    });
  });
}
