import { MS_PER_MINUTE, PolicySchema, type StreamId, StreamIdSchema } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { runUntilIdle } from "../service/run.ts";
import { handClock } from "../testing/clocks.ts";
import { TEST_POLICY, type TestApplication, testApplication } from "../testing/fakes.ts";
import { MemoryStore } from "../testing/memory-store.ts";
import { historyOf, oneStep, plan, statusOf, tell, until } from "../testing/requests.ts";
import { ABORTED, abortGatesOf, holdRoundsOfStreams, readStopsOf } from "../testing/stopped-queues.ts";

const PACE_MS = 10 * MS_PER_MINUTE;
const NO_REVISITS = PolicySchema.parse({ ...TEST_POLICY, maxConcurrentStreams: 1, revisit: { times: 0 } });
const books = StreamIdSchema.parse("books");
const maps = StreamIdSchema.parse("maps");
const games = StreamIdSchema.parse("games");
const pens = StreamIdSchema.parse("pens");

class StoreCountingReadingsOfProjectLog extends MemoryStore {
  readonly readings: { readonly after: number; readonly limit: number }[] = [];

  override transaction: MemoryStore["transaction"] = (work) =>
    super.transaction((tx) =>
      work({
        ...tx,
        eventsAfter: (origin, after, limit) => {
          this.readings.push({ after, limit });
          return tx.eventsAfter(origin, after, limit);
        },
      }),
    );
}

class StoreRefusingToRecordStop extends MemoryStore {
  refusals = 1;

  override transaction: MemoryStore["transaction"] = (work) =>
    super.transaction((tx) =>
      work({
        ...tx,
        recordQueueStop: (stop) => {
          if (this.refusals-- > 0) throw new Error("The process died.");
          return tx.recordQueueStop(stop);
        },
      }),
    );
}

function shopWhereOnlyTrunkPasses(store = new MemoryStore()) {
  const clock = handClock();
  const app = testApplication({ clock, policy: NO_REVISITS, store });
  abortGatesOf(app, (id) => !id.startsWith("rehearsal-"));
  const planAndFail = async (...streams: StreamId[]) => {
    for (const id of streams) await plan(app, id, oneStep);
    await runUntilIdle(app);
    for (const id of streams)
      expect(await statusOf(app, id)).toMatchObject({ status: "parked", reason: "could_not_run" });
  };
  const passRehearsal = async () => {
    clock.advance(PACE_MS);
    await runUntilIdle(app);
  };
  return { app, planAndFail, passRehearsal };
}

async function listStreamsOfStops(app: TestApplication) {
  return (await readStopsOf(app)).map(({ streams, ended }) => ({ streams, isOver: ended !== undefined }));
}

async function countFailuresOf(app: TestApplication, id: StreamId): Promise<number> {
  return (await historyOf(app, id)).filter(({ body }) => body.type === "GatesCouldNotRun").length;
}

const FIRST_STOP_OVER = { streams: [books, maps], isOver: true };

describe("a failure from before the end of the last stop of the project", () => {
  it("makes no stop with the first failure that comes after it, which needs one more of its own", async () => {
    const { app, planAndFail, passRehearsal } = shopWhereOnlyTrunkPasses();
    await planAndFail(books, maps);
    for (const id of [books, maps]) await tell(app, id, { type: "CancelStream" });
    await passRehearsal();
    expect(await readStopsOf(app)).toMatchObject([{ streams: [books, maps], ended: { resumed: [] } }]);

    await planAndFail(games);
    expect(await listStreamsOfStops(app)).toEqual([FIRST_STOP_OVER]);
    await planAndFail(pens);
    expect(await listStreamsOfStops(app)).toEqual([
      FIRST_STOP_OVER,
      { streams: [games, pens], isOver: false },
    ]);
  });
});

describe("a stream that a passing rehearsal took up and that failed for the same cause again", () => {
  async function failAgainAfterRehearsal() {
    const shop = shopWhereOnlyTrunkPasses();
    await shop.planAndFail(books, maps);
    await shop.passRehearsal();
    for (const id of [books, maps]) expect(await countFailuresOf(shop.app, id)).toBe(2);
    expect(await listStreamsOfStops(shop.app)).toEqual([FIRST_STOP_OVER]);
    return shop;
  }

  it("counts towards no stop with no progress since: not with another like it, nor with a new one", async () => {
    const { app, planAndFail, passRehearsal } = await failAgainAfterRehearsal();
    await planAndFail(games);
    expect(await listStreamsOfStops(app)).toEqual([FIRST_STOP_OVER]);
    await planAndFail(pens);
    const ofOthers = { streams: [games, pens], isOver: false };
    expect(await listStreamsOfStops(app)).toEqual([FIRST_STOP_OVER, ofOthers]);

    await passRehearsal();
    for (const id of [books, maps, games, pens]) expect(await countFailuresOf(app, id)).toBe(2);
    expect(await listStreamsOfStops(app)).toEqual([FIRST_STOP_OVER, { ...ofOthers, isOver: true }]);
  });

  it("counts when it fails once more after its owner took it up, which is progress", async () => {
    const { app } = await failAgainAfterRehearsal();
    await tell(app, maps, { type: "ResumeStream" });
    await runUntilIdle(app);
    expect(await listStreamsOfStops(app)).toEqual([FIRST_STOP_OVER]);
    await tell(app, books, { type: "ResumeStream" });
    await runUntilIdle(app);
    expect(await listStreamsOfStops(app)).toEqual([
      FIRST_STOP_OVER,
      { streams: [maps, books], isOver: false },
    ]);
  });

  it("does not count by what came after that failure, as its owner taking it up and then cancelling it", async () => {
    const { app, planAndFail } = await failAgainAfterRehearsal();
    await tell(app, maps, { type: "ResumeStream" });
    await tell(app, maps, { type: "CancelStream" });
    await planAndFail(games);
    expect(await statusOf(app, maps)).toMatchObject({ status: "parked", reason: "cancelled" });
    expect(await countFailuresOf(app, maps)).toBe(2);
    expect(await listStreamsOfStops(app)).toEqual([FIRST_STOP_OVER]);
  });

  it("counts when what it met after it was taken up is another cause", async () => {
    const { app, planAndFail, passRehearsal } = shopWhereOnlyTrunkPasses();
    await planAndFail(books, maps);
    app.world.onGate = (_gate, _seen, { workspace }) =>
      workspace.stream.startsWith("rehearsal-") ? { kind: "passed" } : { ...ABORTED, exitCode: 137 };
    await passRehearsal();
    expect(await listStreamsOfStops(app)).toEqual([
      FIRST_STOP_OVER,
      { streams: [books, maps], isOver: false },
    ]);
  });
});

describe("the log of a project", () => {
  it("is read when a setup or a gate could not run and at no other moment, and not while a stop stands", async () => {
    const store = new StoreCountingReadingsOfProjectLog();
    const { app, planAndFail } = shopWhereOnlyTrunkPasses(store);
    app.world.onGate = () => ({ kind: "passed" });
    await plan(app, pens, oneStep);
    await runUntilIdle(app);
    expect((await statusOf(app, pens)).status).toBe("merged");
    expect(store.readings).toEqual([]);

    abortGatesOf(app, () => true);
    await planAndFail(books);
    const whole = { after: 0, limit: store.allEvents().length };
    expect(store.readings).toEqual([whole]);
    await planAndFail(maps);
    const wholeOnceMore = { after: 0, limit: store.allEvents().length };
    expect(store.readings).toEqual([whole, wholeOnceMore]);
    await runUntilIdle(app);
    expect(store.readings).toEqual([whole, wholeOnceMore]);
    expect(await listStreamsOfStops(app)).toEqual([{ streams: [books, maps], isOver: false }]);
  });

  it("is not read for a failure that is reported while a stop stands", async () => {
    const store = new StoreCountingReadingsOfProjectLog();
    const policy = PolicySchema.parse({ ...NO_REVISITS, maxConcurrentStreams: 3 });
    const app = testApplication({ store, policy });
    const { rounds, abortRoundOf } = holdRoundsOfStreams(app);
    for (const id of [books, maps, games]) await plan(app, id, oneStep);
    const working = runUntilIdle(app);
    await until(() => rounds.size === 3);
    for (const id of [books, maps]) abortRoundOf(id);
    await until(async () => (await readStopsOf(app)).length === 1);
    expect(store.readings).toHaveLength(2);
    abortRoundOf(games);
    await working;
    expect(await countFailuresOf(app, games)).toBe(1);
    expect(store.readings).toHaveLength(2);
  });
});

describe("a project that was taken out of the installation while its gates ran", () => {
  it("still has its failures recorded, and the stop that they make", async () => {
    const { app: registered } = shopWhereOnlyTrunkPasses();
    let isRegistered = true;
    const find: TestApplication["projects"]["find"] = (id) =>
      isRegistered ? registered.projects.find(id) : undefined;
    const app: TestApplication = { ...registered, projects: { ...registered.projects, find } };
    await plan(app, books, oneStep);
    await runUntilIdle(app);
    await plan(app, maps, oneStep);
    app.world.onGate = () => {
      isRegistered = false;
      return ABORTED;
    };
    await runUntilIdle(app);
    expect(await countFailuresOf(app, maps)).toBe(1);
    expect(await listStreamsOfStops(app)).toEqual([{ streams: [books, maps], isOver: false }]);
  });
});

describe("a stop that could not be recorded", () => {
  it("leaves the failure that made it out of the log too, and the next process records both", async () => {
    const store = new StoreRefusingToRecordStop();
    const { app } = shopWhereOnlyTrunkPasses(store);
    for (const id of [books, maps, games]) await plan(app, id, oneStep);
    await expect(runUntilIdle(app)).rejects.toThrow("The process died.");
    expect([await countFailuresOf(app, books), await countFailuresOf(app, maps)]).toEqual([1, 0]);
    expect((await statusOf(app, maps)).status).toBe("verifying");
    expect(await readStopsOf(app)).toEqual([]);

    await runUntilIdle({ ...app });
    expect(await countFailuresOf(app, maps)).toBe(1);
    expect((await statusOf(app, games)).status).toBe("ready");
    expect(await listStreamsOfStops(app)).toEqual([{ streams: [books, maps], isOver: false }]);
  });
});
