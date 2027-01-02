import { describe, expect, it } from "vitest";
import { settleWaitForTrunk } from "../../gates/wait-for-trunk.ts";
import { keepByHand, readKnown } from "../../testing/batches-kept.ts";
import { listStreamsThatBegan } from "../../testing/entering-batch.ts";
import { first, second } from "../../testing/entry-line.ts";
import type { TestApplication } from "../../testing/fakes.ts";
import { leaveStreamsInLine } from "../../testing/put-in-batch.ts";

function settleEveryTurn({ store }: TestApplication): Promise<void> {
  return store.transaction(async (tx) => {
    for (const pending of await tx.pendingEffects())
      await settleWaitForTrunk(tx, pending, { kind: "turn_ended" });
  });
}

describe("the end of the turn of a stream", () => {
  it.each([
    { stage: "entering", begun: [first, second] },
    { stage: "passed", begun: [] },
  ] as const)(
    "leaves as begun only those of a batch that enters, and no other of the line, when it is $stage",
    async ({ stage, begun }) => {
      const { app } = await leaveStreamsInLine();
      await keepByHand(app, { stage, standing: [first, second] });
      await settleEveryTurn(app);
      expect((await listStreamsThatBegan(app)).toSorted()).toEqual(begun);
    },
  );

  it("leaves nobody as begun when no batch is kept for the project", async () => {
    const { app } = await leaveStreamsInLine();
    expect(await readKnown(app)).toBeUndefined();
    await settleEveryTurn(app);
    expect(await listStreamsThatBegan(app)).toEqual([]);
  });
});
