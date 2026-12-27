import { describe, expect, it } from "vitest";
import { FakeRehearsalTurns } from "./rehearsal-turns.ts";
import { describeRehearsalTurns } from "./rehearsal-turns-contract.ts";

describeRehearsalTurns("the fake turns", () => {
  const turns = new FakeRehearsalTurns();
  return { turns, turnsOfAnother: turns };
});

describe("the fake turns", () => {
  it("are held while the test says that another process holds them, and fail while it says so", async () => {
    const turns = new FakeRehearsalTurns();
    turns.isHeldElsewhere = true;
    expect(await turns.take()).toEqual({ status: "held" });
    turns.isHeldElsewhere = false;
    turns.failing = "The data folder is gone.";
    await expect(turns.take()).rejects.toThrow("The data folder is gone.");
    turns.failing = undefined;
    expect(await turns.take()).toMatchObject({ status: "taken" });
    expect(turns.asks).toBe(3);
  });
});
