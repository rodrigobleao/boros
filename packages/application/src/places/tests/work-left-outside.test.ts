import { describe, expect, it } from "vitest";
import type { WorkStore } from "../../ports.ts";
import { nextWake, runUntilIdle } from "../../service/run.ts";
import type { TestApplication } from "../../testing/fakes.ts";
import { MemoryStore } from "../../testing/memory-store.ts";
import { ON_BLOG } from "../../testing/orders-to-hold-back.ts";
import { pauseOn } from "../../testing/pauses-given.ts";
import { letWorkSettle, oneStep, plan } from "../../testing/requests.ts";
import { leaveGatesOfBlogOutside, withBlogBesideShop } from "../../testing/stopped-queues.ts";
import {
  appWithPlaces,
  askUrgent,
  holdFirstSessionsOf,
  second,
  startWork,
  urgent,
} from "../../testing/urgent-places.ts";
import { WorkLeftOutside } from "../work-left-outside.ts";

function benchNotingListings(places: number) {
  const memory = new MemoryStore();
  let openTransactions = 0;
  const store: WorkStore = {
    transaction: (work) =>
      memory.transaction(async (tx) => {
        openTransactions += 1;
        try {
          return await work(tx);
        } finally {
          openTransactions -= 1;
        }
      }),
    close: () => memory.close(),
  };
  const bench = appWithPlaces(places, { store });
  const app: TestApplication = withBlogBesideShop(bench.app);
  const { list } = app.world;
  const listings: number[] = [];
  app.world.list = async () => {
    listings.push(openTransactions);
    return list();
  };
  return { app, clock: bench.clock, listings };
}

describe("the work outside", () => {
  it("lists the work outside while no transaction is open", async () => {
    const { app, listings } = benchNotingListings(1);
    await askUrgent(app);
    await runUntilIdle(app);
    expect(listings).toEqual([0]);
  });

  it("is never listed when no stream is urgent, or none is any more", async () => {
    const { app, listings } = benchNotingListings(1);
    await askUrgent(app);
    await runUntilIdle(app);
    listings.length = 0;
    await plan(app, second, oneStep);
    await runUntilIdle(app);
    expect(await nextWake(app)).toBeUndefined();
    expect(listings).toEqual([]);
  });

  it("is listed once while all of it is carried out here", async () => {
    const { app, clock, listings } = benchNotingListings(2);
    const sessions = holdFirstSessionsOf(app.world, second, urgent);
    await plan(app, second, oneStep);
    const work = startWork({ app, clock });
    await letWorkSettle();
    expect(listings).toEqual([]);
    await askUrgent(app);
    for (let looks = 0; looks < 3; looks++) await work.lookAgain();
    expect(listings).toEqual([0]);
    for (const id of [second, urgent]) sessions.endByItself(id);
    await work.working;
  });

  it("is listed once by each pass while some of it is carried out by nobody, and no more once it ended", async () => {
    const { app, clock, listings } = benchNotingListings(2);
    await leaveGatesOfBlogOutside(app, clock);
    await pauseOn(app, ON_BLOG);
    const sessions = holdFirstSessionsOf(app.world, urgent);
    await askUrgent(app);
    const work = startWork({ app, clock });
    await letWorkSettle();
    const passes = work.countLooks();
    expect(listings).toHaveLength(passes);
    await work.lookAgain();
    expect(listings).toHaveLength(passes + 1);

    app.world.left = [];
    listings.length = 0;
    for (let looks = 0; looks < 3; looks++) await work.lookAgain();
    expect(listings).toEqual([0]);
    sessions.endByItself(urgent);
    await work.working;
  });

  it("is not listed for a store that failed, whose failure is the answer", async () => {
    const { app, listings } = benchNotingListings(1);
    const outside = new WorkLeftOutside(app, new Set());
    let readings = 0;
    const reading = outside.readStoreKnowingIt(async () => {
      readings += 1;
      throw new Error("The store is busy.");
    });
    await expect(reading).rejects.toThrow("The store is busy.");
    expect(readings).toBe(1);
    expect(listings).toEqual([]);
  });
});
