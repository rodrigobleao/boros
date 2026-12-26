import { EffectIdSchema, StreamIdSchema } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { MAX_FIRST_LINES_OF_GATE, MAX_FIRST_LINES_OF_GATE_CHARS, RoundCutShort } from "../gate-runner.ts";
import type { GateRequest } from "../ports.ts";
import type { GateSpec } from "../project.ts";
import type { GatesUnderTest } from "./gates-contract.ts";

type MakeGates = () => GatesUnderTest | Promise<GatesUnderTest>;

const LIMIT_MS = 1_000;

const GATE_STARTS_WITHIN_MS = 20_000;

function roundNamed(id: string, { workspace }: GatesUnderTest, gates: readonly GateSpec[]): GateRequest {
  const ref = { stream: workspace.stream, id: EffectIdSchema.parse(id) };
  return { ref, workspace, gates, environment: {} };
}

function linesUpTo(count: number): string[] {
  return Array.from({ length: count }, (_, index) => `line ${index + 1}`);
}

function describeEvidence(name: string, make: MakeGates): void {
  describe(`${name}, asked for the evidence of the gate that did not pass`, () => {
    it("says that a gate that refused ran and failed, with its exit code and what it printed", async () => {
      const under = await make();
      const gates = [under.passing("lint"), under.refusing("tests", "1 test failed"), under.passing("later")];
      const asked = roundNamed("refused", under, gates);
      await under.gates.run(asked);

      const evidence = {
        kind: "failed",
        gate: "tests",
        ending: { kind: "exited", exitCode: 1 },
        firstLines: "1 test failed",
      };
      expect(await under.gates.evidenceOfFailedGate(asked)).toEqual(evidence);
      expect(await under.gates.evidenceOfFailedGate(asked)).toEqual(evidence);
      expect(await under.ran("tests")).toBe(1);
      expect(await under.ran("later")).toBe(0);
    });

    it("says that a gate past its time limit ran and was stopped there, with no exit code", async () => {
      const under = await make();
      const gates = [under.lasting("slow", LIMIT_MS), under.passing("later")];
      const asked = roundNamed("lasted", under, gates);
      await under.gates.run(asked);

      expect(await under.gates.evidenceOfFailedGate(asked)).toEqual({
        kind: "failed",
        gate: "slow",
        ending: { kind: "timed_out" },
        firstLines: "",
      });
      expect(await under.ran("slow")).toBe(1);
    });

    const limitOfLines: [string, number, number][] = [
      ["one line under the limit", MAX_FIRST_LINES_OF_GATE - 1, MAX_FIRST_LINES_OF_GATE - 1],
      ["as many lines as the limit", MAX_FIRST_LINES_OF_GATE, MAX_FIRST_LINES_OF_GATE],
      ["one line over the limit", MAX_FIRST_LINES_OF_GATE + 1, MAX_FIRST_LINES_OF_GATE],
    ];
    it.each(limitOfLines)("tells the first lines and not the last of %s", async (_, printed, told) => {
      const under = await make();
      const gates = [under.refusing("tests", `${linesUpTo(printed).join("\n")}\n`)];
      const asked = roundNamed("lines", under, gates);
      await under.gates.run(asked);

      const firstLines = linesUpTo(told).join("\n");
      expect(await under.gates.evidenceOfFailedGate(asked)).toMatchObject({ firstLines });
    });

    const full = "é".repeat(MAX_FIRST_LINES_OF_GATE_CHARS);
    const limitOfChars: [string, string, string][] = [
      ["one character under the limit", full.slice(1), full.slice(1)],
      ["as many characters as the limit", full, full],
      ["more characters than the limit", `${full}the end`, full],
    ];
    it.each(limitOfChars)("tells no more than the start of a line of %s", async (_, printed, firstLines) => {
      const under = await make();
      const asked = roundNamed("characters", under, [under.refusing("tests", printed)]);
      await under.gates.run(asked);

      expect(await under.gates.evidenceOfFailedGate(asked)).toMatchObject({ firstLines });
    });

    it("has none for a round that passed, one that never ran, and one asked for gates that did not run in it", async () => {
      const under = await make();
      const passed = roundNamed("passed", under, [under.passing("lint")]);
      await under.gates.run(passed);
      expect(await under.gates.evidenceOfFailedGate(passed)).toBeUndefined();

      const refused = [under.refusing("tests", "1 test failed")];
      expect(await under.gates.evidenceOfFailedGate(roundNamed("never", under, refused))).toBeUndefined();

      const asked = roundNamed("refused", under, refused);
      await under.gates.run(asked);
      const otherwise = { ...asked, gates: [under.refusing("tests", "2 tests failed")] };
      expect(await under.gates.evidenceOfFailedGate(otherwise)).toBeUndefined();
      expect(await under.gates.evidenceOfFailedGate(asked)).toMatchObject({ gate: "tests" });
    });
  });
}

function describeForgetting(name: string, make: MakeGates): void {
  describe(`${name}, told to forget a round`, () => {
    it("has no evidence of it, asked twice, and runs its gates anew when it is asked for again", async () => {
      const under = await make();
      const gates = [under.passing("lint"), under.refusing("tests", "1 test failed")];
      const asked = roundNamed("forgotten", under, gates);
      const first = await under.gates.run(asked);
      for (const _time of ["first", "second"]) {
        await under.gates.forgetRound(asked.ref);
        expect(await under.gates.evidenceOfFailedGate(asked)).toBeUndefined();
      }

      expect(await under.gates.run(asked)).toEqual(first);
      expect(await under.ran("lint")).toBe(2);
      expect(await under.ran("tests")).toBe(2);
      expect(await under.gates.evidenceOfFailedGate(asked)).toMatchObject({ gate: "tests" });
    });

    it("succeeds for a round that never was, which then runs as any other", async () => {
      const under = await make();
      const asked = roundNamed("never-was", under, [under.passing("lint")]);
      await under.gates.forgetRound(asked.ref);

      expect(await under.gates.run(asked)).toEqual({ kind: "passed" });
      expect(await under.ran("lint")).toBe(1);
    });

    it("ends the gate that is under way, starts none after it, and has the round say that it was cut short", async () => {
      const under = await make();
      const asked = roundNamed("under-way", under, [under.staying("slow"), under.passing("later")]);
      const ended = expect(under.gates.run(asked)).rejects.toBeInstanceOf(RoundCutShort);
      await expect.poll(() => under.ran("slow"), { timeout: GATE_STARTS_WITHIN_MS }).toBe(1);

      await under.gates.forgetRound(asked.ref);
      await ended;
      expect(await under.ran("later")).toBe(0);
    });

    it("leaves as they were the other rounds of the stream, and the round of that name in another stream", async () => {
      const under = await make();
      const asked = roundNamed("round", under, [under.refusing("tests", "1 test failed")]);
      const longer = { ...asked, ref: roundNamed("round-2", under, []).ref };
      const stream = StreamIdSchema.parse(`other-${asked.ref.stream}`);
      const elsewhere = { ...asked, ref: { ...asked.ref, stream } };
      for (const each of [asked, longer, elsewhere]) await under.gates.run(each);
      await under.gates.forgetRound(asked.ref);

      for (const kept of [longer, elsewhere]) {
        expect(await under.gates.evidenceOfFailedGate(kept)).toMatchObject({ gate: "tests" });
        await under.gates.run(kept);
      }
      expect(await under.ran("tests")).toBe(3);
    });
  });
}

export function describeEvidenceOfGates(name: string, make: MakeGates): void {
  describeEvidence(name, make);
  describeForgetting(name, make);
}
