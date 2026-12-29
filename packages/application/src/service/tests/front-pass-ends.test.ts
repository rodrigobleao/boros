import { ActorIdSchema, StreamIdSchema } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { Closing, giveUpLongWaitsOnClosing } from "../../agent/closing.ts";
import type { WorkStore } from "../../ports.ts";
import { handClock } from "../../testing/clocks.ts";
import { waitForEver } from "../../testing/closing-boros.ts";
import { type FakeEnding, TEST_PROJECT, testApplication } from "../../testing/fakes.ts";
import { MemoryStore } from "../../testing/memory-store.ts";
import { oneStep, until } from "../../testing/requests.ts";
import { leaveRunAskedByDeadProcess } from "../../testing/stopped-queues.ts";
import { RecordedTroubles } from "../../testing/troubles.ts";
import { type Asker, askForWork, WorkRequestSchema, workUntilTold } from "../front.ts";
import type { Passes } from "../run.ts";

const ana: Asker = { project: TEST_PROJECT, actor: { kind: "person", id: ActorIdSchema.parse("ana") } };
const books = StreamIdSchema.parse("books");
const request = WorkRequestSchema.parse({ intent: "Sell books in the shop.", stream: books, steps: oneStep });
const nothing = () => {};

function listenToPasses() {
  const heard: string[] = [];
  const passes: Passes = {
    began: nothing,
    ended: (end) => heard.push(end),
    idle: () => heard.push("idle"),
  };
  return { heard, passes };
}

function storeThatBreaks() {
  const memory = new MemoryStore();
  const state = { broken: false };
  const store: WorkStore = {
    close: nothing,
    transaction: (work) =>
      state.broken ? Promise.reject(new Error("The store is gone.")) : memory.transaction(work),
  };
  return { store, state };
}

describe("the end of a pass, as an entry point that watches the work is told", () => {
  it("is well when the work found nothing to do", async () => {
    const { heard, passes } = listenToPasses();

    await workUntilTold(testApplication({}), { before: nothing, passes, wait: () => false });

    expect(heard).toEqual(["well", "idle"]);
  });

  it("is well when the pass ends to wait on a run that goes on, before anything is idle", async () => {
    const app = testApplication({ clock: handClock(1_000) });
    const running = Promise.withResolvers<FakeEnding>();
    const started = Promise.withResolvers<void>();
    app.world.onRun = () => {
      started.resolve();
      return running.promise;
    };
    await askForWork(app, ana, request);
    const { heard, passes } = listenToPasses();

    const working = workUntilTold(app, { before: nothing, passes, wait: () => false });
    await started.promise;
    await until(() => heard.length > 0);

    expect(new Set(heard)).toEqual(new Set(["well"]));
    running.resolve({ kind: "succeeded", summary: "done" });
    await working;
    expect(heard.slice(-2)).toEqual(["well", "idle"]);
  });

  it("is failed at each pass whose work failed, and well at the first one that did not", async () => {
    const { store, state } = storeThatBreaks();
    const { heard, passes } = listenToPasses();
    let waits = 0;

    await workUntilTold(testApplication({ store, troubles: new RecordedTroubles() }), {
      before: () => {
        state.broken = true;
      },
      passes,
      wait: () => {
        waits += 1;
        state.broken = waits < 2;
        return waits < 3;
      },
      afterFailure: "goesOn",
    });

    expect(heard).toEqual(["failed", "failed", "well", "idle"]);
  });

  it("is failed when the failure ends the work", async () => {
    const { store, state } = storeThatBreaks();
    const { heard, passes } = listenToPasses();

    const working = workUntilTold(testApplication({ store }), {
      before: () => {
        state.broken = true;
      },
      passes,
      wait: () => false,
    });

    await expect(working).rejects.toThrow("The store is gone.");
    expect(heard).toEqual(["failed"]);
  });

  it("is failed when only the idle moment failed, though nothing was left to do", async () => {
    const { heard, passes } = listenToPasses();

    await workUntilTold(testApplication({ troubles: new RecordedTroubles() }), {
      before: nothing,
      passes,
      whenIdle: () => {
        throw new Error("The folders could not be read.");
      },
      wait: () => false,
      afterFailure: "goesOn",
    });

    expect(heard).toEqual(["failed", "idle"]);
  });

  it("is failed when only the reading of the next wake failed, though nothing was left to do", async () => {
    const { store, state } = storeThatBreaks();
    const troubles = new RecordedTroubles();
    const { heard, passes } = listenToPasses();

    await workUntilTold(testApplication({ store, troubles }), {
      before: nothing,
      passes,
      whenIdle: () => {
        state.broken = true;
        return undefined;
      },
      wait: () => false,
      afterFailure: "goesOn",
    });

    expect(troubles.told).toEqual([{ about: "the work", wrong: ["The store is gone."] }]);
    expect(heard).toEqual(["failed", "idle"]);
  });

  it("is never well when boros is told to close before its first pass, or in the middle of it", async () => {
    const heardWhenClosed = async (closeBy: "before" | "asked") => {
      const app = testApplication({});
      await leaveRunAskedByDeadProcess(app);
      const { heard, passes } = listenToPasses();
      const closing = new Closing();
      const closeNow = () => {
        closing.beginClosing();
        return waitForEver();
      };
      const before = () => {
        if (closeBy === "before") void closeNow();
      };
      const asked = closeNow;
      await workUntilTold(giveUpLongWaitsOnClosing(app, closing), {
        before,
        asked,
        passes,
        wait: () => false,
      });
      return heard;
    };

    expect(await heardWhenClosed("before")).toEqual(["closing"]);
    expect(await heardWhenClosed("asked")).toEqual(["closing", "closing", "closing"]);
  });
});
