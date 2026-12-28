import { ActorIdSchema, EffectIdSchema, InstantSchema, PolicySchema, StreamIdSchema } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import type { Application, Work, WorkStore } from "../../ports.ts";
import { handClock } from "../../testing/clocks.ts";
import { type FakeEnding, TEST_POLICY, TEST_PROJECT, testApplication } from "../../testing/fakes.ts";
import { FakeInbox, waitingRequest } from "../../testing/inbox.ts";
import { MemoryStore } from "../../testing/memory-store.ts";
import { oneStep, until } from "../../testing/requests.ts";
import { RecordedTroubles } from "../../testing/troubles.ts";
import { type Asker, askForWork, streamOf, tellStream, WorkRequestSchema, workUntilTold } from "../front.ts";
import { takeIn } from "../inbox.ts";

const ana: Asker = { project: TEST_PROJECT, actor: { kind: "person", id: ActorIdSchema.parse("ana") } };

const intent = "Sell books in the shop.";
const books = StreamIdSchema.parse("books");
const maps = StreamIdSchema.parse("maps");
const requestFor = (stream: string) => WorkRequestSchema.parse({ intent, stream, steps: oneStep });

const done: FakeEnding = { kind: "succeeded", summary: "done" };
const nothing = () => {};

const statusOf = async (app: Application, stream = books) =>
  (await streamOf(app, TEST_PROJECT, stream))?.state.status;

describe("working until told to stop", () => {
  it("ends what a boros that died left, gives the entry point its moment, and only then works", async () => {
    const inbox = new FakeInbox();
    const asked = waitingRequest(1, "Sell maps");
    inbox.ask(TEST_PROJECT, asked);
    const app = testApplication({ inbox });
    const stray: Work = { kind: "run", ref: { stream: maps, id: EffectIdSchema.parse("left-behind") } };
    app.world.left = [stray];
    await askForWork(app, ana, requestFor(books));
    const seen: string[] = [];

    await workUntilTold(app, {
      before: async () => {
        seen.push(`${app.world.stopped.length} stopped, ${app.world.log.length} done`);
        await takeIn(app, TEST_PROJECT);
      },
      wait: () => false,
    });

    expect(seen).toEqual(["1 stopped, 0 done"]);
    expect(app.world.stopped).toEqual([stray]);
    expect(await statusOf(app)).toBe("merged");
    expect(await statusOf(app, asked.stream)).toBe("merged");
  });

  it("works again each time the wait says so, and stops when it says no", async () => {
    const app = testApplication({});
    await askForWork(app, ana, requestFor(books));
    const waits: unknown[] = [];

    await workUntilTold(app, {
      before: nothing,
      wait: async (ms) => {
        waits.push(ms);
        if (waits.length > 1) return false;
        expect(await statusOf(app)).toBe("merged");
        await askForWork(app, ana, requestFor(maps));
        return true;
      },
    });

    expect(waits).toEqual([undefined, undefined]);
    expect(await statusOf(app, maps)).toBe("merged");
  });

  it("hands the wait the time until a runtime on hold takes work again, and none when nothing waits", async () => {
    const clock = handClock(1_000);
    const app = testApplication({ clock });
    const held: FakeEnding = { kind: "postponed", until: InstantSchema.parse(1_500), why: "Out of quota." };
    app.world.onRun = () => (app.world.requests.length === 1 ? held : done);
    await askForWork(app, ana, requestFor(books));
    const waits: unknown[] = [];

    await workUntilTold(app, {
      before: nothing,
      wait: (ms) => {
        waits.push(ms);
        clock.advance(500);
        return waits.length === 1;
      },
    });

    expect(waits).toEqual([500, undefined]);
    expect(await statusOf(app)).toBe("merged");
  });

  it("hands no time below zero when the hold ended between two readings of the clock", async () => {
    const waits: number[] = [];
    for (let late = 1; late < 200; late += 2) {
      let nowMs = 1_000;
      // A clock that is read on even instants only, while every hold of this test ends on an odd one.
      const clock = {
        now: () => {
          nowMs += 2;
          return InstantSchema.parse(nowMs);
        },
      };
      const app = testApplication({ clock });
      const until = InstantSchema.parse(1_000 + late);
      app.world.onRun = () =>
        app.world.requests.length === 1 ? { kind: "postponed", until, why: "Out of quota." } : done;
      await askForWork(app, ana, requestFor(books));
      let asked = 0;
      await workUntilTold(app, {
        before: nothing,
        wait: (ms) => {
          if (ms !== undefined) waits.push(ms);
          return ms !== undefined && ++asked < 3;
        },
      });
    }

    expect(Math.min(...waits)).toBe(0);
  });
});

/** An application whose store fails for as long as a test says it is broken, and the troubles it tells. */
function breakable(gone: unknown = new Error("The store is gone.")) {
  const store = new MemoryStore();
  const state = { broken: false };
  const breaking: WorkStore = {
    close: nothing,
    transaction: (work) => (state.broken ? Promise.reject(gone) : store.transaction(work)),
  };
  const troubles = new RecordedTroubles();
  return { app: testApplication({ store: breaking, troubles }), state, troubles };
}

describe("a failure of the work", () => {
  it.each([[undefined], ["ends" as const]])(
    "ends the work, with what failed, when it is not said to go on (%s): no trouble is told",
    async (afterFailure) => {
      const { app, state, troubles } = breakable();
      const waits: unknown[] = [];
      const working = workUntilTold(app, {
        before: () => {
          state.broken = true;
        },
        wait: (ms) => waits.push(ms) < 0,
        ...(afterFailure === undefined ? {} : { afterFailure }),
      });

      await expect(working).rejects.toThrow("The store is gone.");
      expect(waits).toEqual([]);
      expect(troubles.told).toEqual([]);
    },
  );

  it.each([
    ["an error", new Error("The store is gone."), "The store is gone."],
    ["something that is no error", "gone", "gone"],
  ])(
    "that is %s is told as a trouble of the work, which goes on to the next wait and works again when it is said to",
    async (_what, gone, heard) => {
      const { app, state, troubles } = breakable(gone);
      await askForWork(app, ana, requestFor(books));
      const waits: unknown[] = [];

      await workUntilTold(app, {
        before: () => {
          state.broken = true;
        },
        wait: (ms) => {
          waits.push(ms);
          const mended = state.broken;
          state.broken = false;
          return mended;
        },
        afterFailure: "goesOn",
      });

      // Both halves of the round failed, and the round that follows the mending says that all is well.
      expect(troubles.told).toEqual([
        { about: "the work", wrong: [heard, heard] },
        { about: "the work", wrong: [] },
      ]);
      expect(waits).toEqual([undefined, undefined]);
      expect(await statusOf(app)).toBe("merged");
    },
  );
});

/** A signal as an entry point hands one: what it answered settles each time it is raised. */
function signal() {
  let next = Promise.withResolvers<void>();
  return {
    asked: () => next.promise,
    raise: () => {
      next.resolve();
      next = Promise.withResolvers();
    },
  };
}

/** Lets everything go on that needs nothing from outside, for so long that what has not happened will not. */
async function settled(): Promise<void> {
  for (let turn = 0; turn < 2_000; turn++) await Promise.resolve();
}

const slow = StreamIdSchema.parse("slow");
const withReviewer = PolicySchema.parse({
  ...TEST_POLICY,
  routes: { ...TEST_POLICY.routes, review: { runtime: "other-family", model: "reader" } },
});

/**
 * A boros at work on the run of one stream, which goes on until the test ends it, while another
 * stream waits for someone to let its change into the trunk.
 */
async function withARunUnderWay() {
  const app = testApplication({ policy: withReviewer });
  app.world.onChange = (stream) =>
    stream === books ? { paths: [".env.production"], lines: 1 } : { paths: ["src/model.ts"], lines: 10 };
  await askForWork(app, ana, requestFor(books));
  await workUntilTold(app, { before: nothing, wait: () => false });
  expect(await streamOf(app, TEST_PROJECT, books)).toMatchObject({
    state: { status: "parked", reason: "needs_authorization" },
  });

  const run = Promise.withResolvers<FakeEnding>();
  app.world.onRun = (request) => (request.workspace.stream === slow ? run.promise : done);
  await askForWork(app, ana, requestFor(slow));
  const news = signal();
  const working = workUntilTold(app, { before: nothing, wait: () => false, asked: news.asked });
  await until(() => app.world.log.includes("run slow step 0 attempt 1"));
  const finish = async () => {
    run.resolve(done);
    await working;
  };
  return { app, news, finish };
}

describe("what is asked while the work of another stream is under way", () => {
  it("is carried out at once when the signal is raised, and the other work goes on", async () => {
    const { app, news, finish } = await withARunUnderWay();
    expect(await tellStream(app, ana, books, { type: "AuthorizeStream" })).toMatchObject({
      kind: "accepted",
    });
    await askForWork(app, ana, requestFor(maps));
    news.raise();

    await until(async () => (await statusOf(app)) === "merged" && (await statusOf(app, maps)) === "merged");
    expect(await statusOf(app, slow)).toBe("running");
    await finish();
    expect(await statusOf(app, slow)).toBe("merged");
  });

  it("waits for an effect to end when the signal is not raised", async () => {
    const { app, finish } = await withARunUnderWay();
    await tellStream(app, ana, books, { type: "AuthorizeStream" });
    await settled();

    expect(await statusOf(app)).toBe("integrating");
    await finish();
    expect(await statusOf(app)).toBe("merged");
  });

  it("starts nothing twice when the signal is raised twice, nor anything when nothing is pending", async () => {
    const { app, news, finish } = await withARunUnderWay();
    news.raise();
    await settled();
    expect(app.world.log.filter((line) => line.includes("slow"))).toEqual(["run slow step 0 attempt 1"]);

    await tellStream(app, ana, books, { type: "AuthorizeStream" });
    news.raise();
    news.raise();
    await until(async () => (await statusOf(app)) === "merged");
    news.raise();
    await settled();
    await finish();

    expect(app.world.log.filter((line) => line === "merge books")).toHaveLength(1);
    expect(app.world.requests.filter((request) => request.workspace.stream === slow)).toHaveLength(1);
  });
});
