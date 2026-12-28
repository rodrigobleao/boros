import { ActorIdSchema, MS_PER_MINUTE, StreamIdSchema } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import type { WorkStore } from "../../ports.ts";
import { CALLS_FROM_THE_TRUNK_ON, CALLS_OF_A_STEP, CALLS_OF_STARTING_BOROS } from "../../testing/calls.ts";
import { handClock } from "../../testing/clocks.ts";
import { callsIn, everyDeath, mortal } from "../../testing/deaths.ts";
import { type FakeEnding, TEST_PROJECT, testApplication } from "../../testing/fakes.ts";
import { MemoryStore } from "../../testing/memory-store.ts";
import { oneStep } from "../../testing/requests.ts";
import { RecordedTroubles } from "../../testing/troubles.ts";
import { handWakeTimers } from "../../testing/wake-timers.ts";
import { type Asker, askForWork, streamOf, WorkRequestSchema, workUntilTold } from "../front.ts";
import type { Passes } from "../run.ts";

const ana: Asker = { project: TEST_PROJECT, actor: { kind: "person", id: ActorIdSchema.parse("ana") } };
const books = StreamIdSchema.parse("books");
const request = WorkRequestSchema.parse({ intent: "Sell books in the shop.", stream: books, steps: oneStep });
const done: FakeEnding = { kind: "succeeded", summary: "done" };
const nothing = () => {};

/** What the hooks of the passes were told, in order, and a way to wait until they were told something. */
function watched() {
  const seen: string[] = [];
  let told = Promise.withResolvers<void>();
  const note = (what: string) => () => {
    seen.push(what);
    told.resolve();
    told = Promise.withResolvers();
  };
  const passes: Passes = { began: note("began"), ended: note("ended"), idle: note("idle") };
  const until = async (holds: () => boolean) => {
    while (!holds()) await told.promise;
  };
  return { seen, passes, until };
}

/** How many passes began and did not end. */
function openIn(seen: readonly string[]): number {
  return seen.filter((what) => what === "began").length - seen.filter((what) => what === "ended").length;
}

/**
 * Whether at least one pass began, and the passes began and ended in turn, starting with a beginning: no pass
 * inside another, and none ended twice.
 */
function inTurn(seen: readonly string[]): boolean {
  const passes = seen.filter((what) => what === "began" || what === "ended");
  return passes.length > 0 && passes.every((what, place) => what === (place % 2 === 0 ? "began" : "ended"));
}

/** A store that answers until it is told to stick, and then never answers again: work that is stuck. */
function sticking() {
  const memory = new MemoryStore();
  const state = { stuck: false };
  const asked = Promise.withResolvers<void>();
  const store: WorkStore = {
    close: nothing,
    transaction: (work) => {
      if (!state.stuck) return memory.transaction(work);
      asked.resolve();
      return new Promise(() => {});
    },
  };
  return { store, state, asked: asked.promise };
}

/** The calls to the outside world of a stream of one step that boros is given the steps of. */
const CALLS_OF_ONE_STEP = CALLS_OF_A_STEP + CALLS_FROM_THE_TRUNK_ON;
const CALLS_WITH_THE_START = CALLS_OF_STARTING_BOROS + CALLS_OF_ONE_STEP;
const DEATHS_IN_AN_EFFECT = everyDeath(CALLS_WITH_THE_START).filter(
  ({ atCall }) => atCall > CALLS_OF_STARTING_BOROS,
);

describe("the passes of the work, as an entry point that watches them is told", () => {
  it("begin and end in turn, and the work has nothing to do once the last one ended, before the wait", async () => {
    const app = testApplication({ clock: handClock(1_000) });
    await askForWork(app, ana, request);
    const { seen, passes } = watched();

    await workUntilTold(app, {
      before: nothing,
      passes,
      wait: () => {
        seen.push("wait");
        return seen.filter((what) => what === "wait").length < 2;
      },
    });

    expect(inTurn(seen)).toBe(true);
    // Each wait on the effects under way ends a pass, and the next look at the store begins another.
    expect(seen.filter((what) => what === "began").length).toBeGreaterThan(2);
    expect(seen.slice(0, 1)).toEqual(["began"]);
    expect(seen.slice(-3)).toEqual(["ended", "idle", "wait"]);
    expect(seen.filter((what) => what === "idle")).toHaveLength(2);
    expect(
      seen.flatMap((what, place) => (what === "idle" ? [seen[place - 1], seen[place + 1]] : [])),
    ).toEqual(["ended", "wait", "ended", "wait"]);
    expect((await streamOf(app, TEST_PROJECT, books))?.state.status).toBe("merged");
  });

  it("leave no pass open while an effect stays under way, for however long it lasts", async () => {
    const clock = handClock(1_000);
    const app = testApplication({ clock });
    const started = Promise.withResolvers<void>();
    const ending = Promise.withResolvers<FakeEnding>();
    app.world.onRun = () => {
      started.resolve();
      return ending.promise;
    };
    await askForWork(app, ana, request);
    const { seen, passes, until } = watched();
    const waits: unknown[] = [];

    const working = workUntilTold(app, { before: nothing, passes, wait: (ms) => waits.push(ms) < 1 });
    await started.promise;
    await until(() => openIn(seen) === 0);
    clock.advance(24 * 60 * MS_PER_MINUTE);

    expect(openIn(seen)).toBe(0);
    expect(seen.at(-1)).toBe("ended");
    expect(waits).toEqual([]);
    ending.resolve(done);
    await working;
    expect(inTurn(seen)).toBe(true);
    expect(seen.at(-1)).toBe("idle");
    expect((await streamOf(app, TEST_PROJECT, books))?.state.status).toBe("merged");
  });

  it("leave open a pass that never ends, and tell nothing more", async () => {
    const clock = handClock(1_000);
    const { store, state, asked } = sticking();
    const app = testApplication({ store, clock });
    const { seen, passes } = watched();

    void workUntilTold(app, {
      before: () => {
        state.stuck = true;
      },
      passes,
      wait: () => true,
    });
    await asked;
    clock.advance(24 * 60 * MS_PER_MINUTE);

    expect(seen).toEqual(["began"]);
  });

  it("end a pass that failed, and begin the next one, when the work goes on after a failure, which is not nothing to do", async () => {
    const memory = new MemoryStore();
    const state = { broken: false };
    const breaking: WorkStore = {
      close: nothing,
      transaction: (work) =>
        state.broken ? Promise.reject(new Error("The store is gone.")) : memory.transaction(work),
    };
    const app = testApplication({ store: breaking, troubles: new RecordedTroubles() });
    const { seen, passes } = watched();

    await workUntilTold(app, {
      before: () => {
        state.broken = true;
      },
      passes,
      wait: () => {
        seen.push("wait");
        state.broken = false;
        return seen.filter((what) => what === "wait").length < 2;
      },
      afterFailure: "goesOn",
    });

    // Work that failed may have left an effect going: only the round that ended well had nothing to do.
    expect(seen).toEqual(["began", "ended", "wait", "began", "ended", "idle", "wait"]);
  });

  it("end a pass that failed when the failure ends the work, and nothing left to do is never said", async () => {
    const memory = new MemoryStore();
    const state = { broken: false };
    const breaking: WorkStore = {
      close: nothing,
      transaction: (work) =>
        state.broken ? Promise.reject(new Error("The store is gone.")) : memory.transaction(work),
    };
    const app = testApplication({ store: breaking });
    const { seen, passes } = watched();

    const working = workUntilTold(app, {
      before: () => {
        state.broken = true;
      },
      passes,
      wait: () => true,
    });

    await expect(working).rejects.toThrow("The store is gone.");
    expect(seen).toEqual(["began", "ended"]);
  });
});

describe("the passes of the work, with the process stuck at any call to the outside world", () => {
  it("are stuck at every call that the work makes: none is left out", async () => {
    const calls = await callsIn(testApplication({}), async (app) => {
      await askForWork(app, ana, request);
      await workUntilTold(app, { before: nothing, wait: () => false });
    });
    expect(calls).toBe(CALLS_WITH_THE_START);
  });

  it.each(DEATHS_IN_AN_EFFECT)(
    "at call $atCall, $moment it took effect: the call is an effect under way, and leaves no pass open",
    async (death) => {
      const first = testApplication({ clock: handClock(1_000) });
      await askForWork(first, ana, request);
      const stuck = mortal(first, death);
      const { seen, passes, until } = watched();

      void workUntilTold(stuck.app, { before: nothing, passes, wait: () => false });
      await stuck.died;
      await stuck.atRest();
      await until(() => openIn(seen) === 0);

      expect(inTurn(seen)).toBe(true);
      expect(seen.at(-1)).toBe("ended");
      expect(seen).not.toContain("idle");
    },
  );

  it.each(DEATHS_IN_AN_EFFECT)(
    "at call $atCall, $moment it took effect: no pass is left open when a timer for the next wake is handed in",
    async (death) => {
      const clock = handClock(1_000);
      const first = testApplication({ clock });
      await askForWork(first, ana, request);
      const stuck = mortal(first, death);
      const { seen, passes, until } = watched();
      const { startWakeTimer } = handWakeTimers(clock);

      void workUntilTold(stuck.app, { before: nothing, passes, wait: () => false, startWakeTimer });
      await stuck.died;
      await stuck.atRest();
      await until(() => openIn(seen) === 0);

      expect(inTurn(seen)).toBe(true);
      expect(seen.at(-1)).toBe("ended");
      expect(seen).not.toContain("idle");
    },
  );
});
