import { ActorIdSchema, InstantSchema, StreamIdSchema } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import type { WorkStore } from "../../ports.ts";
import { handClock } from "../../testing/clocks.ts";
import { type FakeEnding, TEST_PROJECT, testApplication } from "../../testing/fakes.ts";
import { MemoryStore } from "../../testing/memory-store.ts";
import { oneStep } from "../../testing/requests.ts";
import { RecordedTroubles } from "../../testing/troubles.ts";
import { type Asker, askForWork, streamOf, WorkRequestSchema, workUntilTold } from "../front.ts";

const ana: Asker = { project: TEST_PROJECT, actor: { kind: "person", id: ActorIdSchema.parse("ana") } };
const books = StreamIdSchema.parse("books");
const request = WorkRequestSchema.parse({ intent: "Sell books in the shop.", stream: books, steps: oneStep });
const done: FakeEnding = { kind: "succeeded", summary: "done" };
const nothing = () => {};

describe("the idle moment of an entry point", () => {
  it("comes each time nothing is left to do, after the work and before the wait, which is no longer than the instant it answers", async () => {
    const clock = handClock(1_000);
    const app = testApplication({ clock });
    await askForWork(app, ana, request);
    const seen: string[] = [];

    await workUntilTold(app, {
      before: nothing,
      whenIdle: async () => {
        seen.push(`idle with books ${(await streamOf(app, TEST_PROJECT, books))?.state.status}`);
        // The first time it wants to come again in half a second, and then never.
        return seen.length === 1 ? InstantSchema.parse(clock.now() + 500) : undefined;
      },
      wait: (ms) => {
        seen.push(`wait ${ms}`);
        return seen.length < 4;
      },
    });

    expect(seen).toEqual(["idle with books merged", "wait 500", "idle with books merged", "wait undefined"]);
  });

  it("is waited for, or the work is, whichever is due first", async () => {
    const clock = handClock(1_000);
    const app = testApplication({ clock });
    const held: FakeEnding = { kind: "postponed", until: InstantSchema.parse(1_500), why: "Out of quota." };
    app.world.onRun = () => (clock.now() < 1_500 ? held : done);
    await askForWork(app, ana, request);
    const dues = [1_200, 9_000, 9_000];
    const waits: unknown[] = [];

    await workUntilTold(app, {
      before: nothing,
      whenIdle: () => InstantSchema.parse(dues[waits.length]),
      wait: (ms) => {
        waits.push(ms);
        clock.advance(typeof ms === "number" ? ms : 0);
        return waits.length < 3;
      },
    });

    // The idle moment first, then the runtime that takes work again, and then the idle moment alone.
    expect(waits).toEqual([200, 300, 7_500]);
    expect((await streamOf(app, TEST_PROJECT, books))?.state.status).toBe("merged");
  });

  it("is followed by work at once when a runtime on hold takes work again while it goes on", async () => {
    const clock = handClock(1_000);
    const app = testApplication({ clock });
    const held: FakeEnding = { kind: "postponed", until: InstantSchema.parse(1_500), why: "Out of quota." };
    app.world.onRun = () => (clock.now() < 1_500 ? held : done);
    await askForWork(app, ana, request);
    const waits: unknown[] = [];

    await workUntilTold(app, {
      before: nothing,
      // The first idle moment lasts until after the runtime takes work again.
      whenIdle: () => {
        if (clock.now() < 1_500) clock.advance(600);
        return undefined;
      },
      wait: (ms) => waits.push(ms) < 2,
    });

    // No wait for a word from outside, which may never come: the work goes on, and then nothing is left.
    expect(waits).toEqual([0, undefined]);
    expect((await streamOf(app, TEST_PROJECT, books))?.state.status).toBe("merged");
  });

  it("is followed by work at once when the next try of an effect that failed came due while it went on", async () => {
    const clock = handClock(1_000);
    const app = testApplication({ clock });
    const remote = { away: true };
    app.world.onIntegrate = () => {
      if (remote.away) throw new Error("The remote did not answer.");
      return undefined;
    };
    await askForWork(app, ana, request);
    const waits: unknown[] = [];

    await workUntilTold(app, {
      before: nothing,
      // The first idle moment lasts until after the instant of the next try, and the remote is back by then.
      whenIdle: async () => {
        const [pending] = await app.store.transaction((tx) => tx.pendingEffects());
        if (pending?.retryAt !== undefined) clock.advance(pending.retryAt - clock.now() + 1);
        remote.away = false;
        return undefined;
      },
      wait: (ms) => waits.push(ms) < 2,
    });

    expect(waits).toEqual([0, undefined]);
    expect((await streamOf(app, TEST_PROJECT, books))?.state.status).toBe("merged");
  });

  it("does not come after work that failed, which may have left an effect going", async () => {
    const store = new MemoryStore();
    const state = { broken: false };
    const breaking: WorkStore = {
      close: nothing,
      transaction: (work) =>
        state.broken ? Promise.reject(new Error("The store is gone.")) : store.transaction(work),
    };
    const app = testApplication({ store: breaking, troubles: new RecordedTroubles() });
    const seen: string[] = [];

    await workUntilTold(app, {
      before: () => {
        state.broken = true;
      },
      whenIdle: () => {
        seen.push("idle");
        return undefined;
      },
      wait: () => {
        seen.push("wait");
        const mended = state.broken;
        state.broken = false;
        return mended;
      },
      afterFailure: "goesOn",
    });

    expect(seen).toEqual(["wait", "idle", "wait"]);
  });

  it("that fails is a failure of the work: told as its trouble where the work goes on, and its end where it does not", async () => {
    const troubles = new RecordedTroubles();
    const app = testApplication({ troubles });
    const failing = () => {
      throw new Error("The folders could not be read.");
    };
    const waits: unknown[] = [];
    const wait = (ms: unknown) => waits.push(ms) < 0;

    await workUntilTold(app, { before: nothing, whenIdle: failing, wait, afterFailure: "goesOn" });
    expect(troubles.told).toEqual([{ about: "the work", wrong: ["The folders could not be read."] }]);
    expect(waits).toEqual([undefined]);

    await expect(workUntilTold(app, { before: nothing, whenIdle: failing, wait })).rejects.toThrow(
      "The folders could not be read.",
    );
    expect(waits).toEqual([undefined]);
  });
});
