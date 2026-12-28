import { describe, expect, it } from "vitest";
import type { Awaitable } from "../ports.ts";
import type { RehearsalTurns } from "../queue/rehearsal.ts";

export type RehearsalTurnsUnderTest = {
  readonly turns: RehearsalTurns;
  readonly turnsOfAnother: RehearsalTurns;
};

async function takeFreeTurn(turns: RehearsalTurns): Promise<() => void> {
  const turn = await turns.take();
  if (turn.status === "held") throw new Error("The turn is held, and the case needs it free.");
  return turn.release;
}

export function describeRehearsalTurns(name: string, make: () => Awaitable<RehearsalTurnsUnderTest>): void {
  describe(`${name}, as the turns to rehearse`, () => {
    it("gives the turn to one at a time, and answers whoever else asks that it is held, however often", async () => {
      const { turns, turnsOfAnother } = await make();
      await takeFreeTurn(turns);
      for (const others of [turns, turnsOfAnother, turnsOfAnother]) {
        expect(await others.take()).toMatchObject({ status: "held" });
      }
    });

    it("gives the turn to the next one that asks once it was given back", async () => {
      const { turns, turnsOfAnother } = await make();
      const giveBack = await takeFreeTurn(turns);
      giveBack();
      const giveBackOfAnother = await takeFreeTurn(turnsOfAnother);
      expect(await turns.take()).toMatchObject({ status: "held" });
      giveBackOfAnother();
      expect(await turns.take()).toMatchObject({ status: "taken" });
    });

    it("leaves the turn to the next one that took it, when it is given back twice", async () => {
      const { turns, turnsOfAnother } = await make();
      const giveBack = await takeFreeTurn(turns);
      giveBack();
      await takeFreeTurn(turnsOfAnother);
      giveBack();
      expect(await turns.take()).toMatchObject({ status: "held" });
    });
  });
}
