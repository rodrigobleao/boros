import { describe, expect, it } from "vitest";
import { type MakeGates, roundNamed } from "./gates-under-test.ts";

const LONGEST_START_OF_GATE_MS = 20_000;

export function describeGatesWithWaiterHeldUp(name: string, make: MakeGates): void {
  describe(`${name}, when whoever waits for a round is held up for longer than a look may take`, () => {
    it("waits for the gate that is alive, runs it once and passes the round", async () => {
      const under = await make();
      if (under.waiterHeldUp === undefined) return;
      const { gatesOfBorosStartedAnew, outlastingTheHoldUp, holdUpWhoeverWaits } = under.waiterHeldUp;
      const asked = roundNamed("held-up", under, [outlastingTheHoldUp("held-up")]);
      const started = under.gates.runRound(asked);
      await expect.poll(() => under.ran("held-up"), { timeout: LONGEST_START_OF_GATE_MS }).toBe(1);

      const takenUp = gatesOfBorosStartedAnew.runRound(asked);
      await holdUpWhoeverWaits();

      const ending = await takenUp;
      expect(ending).toMatchObject({ kind: "passed" });
      expect(await started).toEqual(ending);
      expect(await under.ran("held-up")).toBe(1);
    });
  });
}
