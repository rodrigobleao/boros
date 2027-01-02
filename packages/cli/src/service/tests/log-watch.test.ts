import { giveOrderToDrain, giveOrderToGoOn, giveOrderToPause, type WorkStore } from "@boros/application";
import { MemoryStore, RecordedTroubles, TEST_PROJECT, testApplication } from "@boros/application/testing";
import { describe, expect, it } from "vitest";
import { RequestSchema, submit } from "../../commands/commands.ts";
import { waitOnTheClockUntil } from "../../testing/clock-wait.ts";
import { afterAPaceOf } from "../../testing/witness.ts";
import { watchTheLog } from "../log-watch.ts";

/** How often the watch of these tests reads, and how often a test looks whether something happened. */
const POLL_MS = 10;

/** A store that counts its transactions, and fails them while it is broken. */
function counted(): { store: WorkStore; state: { broken: boolean; transactions: number } } {
  const inner = new MemoryStore();
  const state = { broken: false, transactions: 0 };
  const store: WorkStore = {
    close: () => {},
    transaction: (work) => {
      state.transactions += 1;
      return state.broken ? Promise.reject(new Error("The store is gone.")) : inner.transaction(work);
    },
  };
  return { store, state };
}

/** Writes to the store as a command of the command line does, from another process. */
function order(app: Parameters<typeof submit>[0], stream: string): Promise<unknown> {
  return submit(app, TEST_PROJECT, RequestSchema.parse({ intent: "Sell maps.", stream }));
}

describe("the watch of the end of the log", () => {
  it("tells once each time the log grew, and neither for where it started nor while it stays", async () => {
    const app = testApplication({});
    await order(app, "books");
    let moved = 0;
    const watch = watchTheLog(app, POLL_MS, () => {
      moved += 1;
    });
    try {
      await afterAPaceOf(POLL_MS, waitOnTheClockUntil);
      expect(moved).toBe(0);

      await order(app, "maps");
      await waitOnTheClockUntil(() => moved === 1);
      await afterAPaceOf(POLL_MS, waitOnTheClockUntil);
      expect(moved).toBe(1);

      await order(app, "pens");
      await waitOnTheClockUntil(() => moved === 2);
    } finally {
      await watch.stop();
    }
  });

  it.each([
    ["the installation", { kind: "installation" } as const],
    [
      "the project",
      {
        kind: "project",
        origin: { organization: TEST_PROJECT.organization, project: TEST_PROJECT.id },
      } as const,
    ],
  ])("tells once of an order of %s that another process gave, changed and lifted", async (_what, scope) => {
    const app = testApplication({});
    await order(app, "books");
    const other = testApplication({ store: app.store });
    let moved = 0;
    const watch = watchTheLog(app, POLL_MS, () => {
      moved += 1;
    });
    try {
      await afterAPaceOf(POLL_MS, waitOnTheClockUntil);
      const giveEachOrder = [
        () => giveOrderToPause(other, scope),
        () => giveOrderToDrain(other, scope, []),
        () => giveOrderToGoOn(other, scope),
      ];
      for (const [before, give] of giveEachOrder.entries()) {
        expect(moved).toBe(before);
        await give();
        await waitOnTheClockUntil(() => moved === before + 1);
        await afterAPaceOf(POLL_MS, waitOnTheClockUntil);
      }
      expect(moved).toBe(giveEachOrder.length);
    } finally {
      await watch.stop();
    }
  });

  it("tells a reading that failed as a trouble of its own, and reads again all the same", async () => {
    const { store, state } = counted();
    const troubles = new RecordedTroubles();
    const app = testApplication({ store, troubles });
    let moved = 0;
    state.broken = true;
    const watch = watchTheLog(app, POLL_MS, () => {
      moved += 1;
    });
    try {
      const failed = { about: "the watch of the end of the log", wrong: ["The store is gone."] };
      await waitOnTheClockUntil(() => troubles.told.length > 0);
      expect(troubles.told[0]).toEqual(failed);
      state.broken = false;
      await waitOnTheClockUntil(() => troubles.told.at(-1)?.wrong.length === 0);

      await order(app, "maps");
      await waitOnTheClockUntil(() => moved === 1);
    } finally {
      await watch.stop();
    }
  });

  it("reads the store no more once it is stopped", async () => {
    const { store, state } = counted();
    const app = testApplication({ store });
    let moved = 0;
    const watch = watchTheLog(app, POLL_MS, () => {
      moved += 1;
    });
    await waitOnTheClockUntil(() => state.transactions > 1);

    await watch.stop();
    await order(app, "maps");
    const read = state.transactions;
    await afterAPaceOf(POLL_MS, waitOnTheClockUntil);
    expect(state.transactions).toBe(read);
    expect(moved).toBe(0);
  });
});
