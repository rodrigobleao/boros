import { MS_PER_MINUTE, StreamIdSchema } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { ProjectConfigSchema } from "../../project/project.ts";
import { nextWake, runUntilIdle } from "../../service/run.ts";
import { handNews } from "../../testing/beside-lasting-run.ts";
import { FakeDisk } from "../../testing/disk.ts";
import { directoryOf, TEST_PROJECT } from "../../testing/fakes.ts";
import { MemoryStore } from "../../testing/memory-store.ts";
import { letWorkSettle, oneStep, plan, statusOf, until } from "../../testing/requests.ts";
import { NOTICE, shopThatTells } from "../../testing/shop-that-tells.ts";
import {
  abortGatesOf,
  BLOG,
  CAUSE_ABORTED,
  endStopOfQueue,
  holdRoundsOfStreams,
  ofBlog,
  planInBlog,
  readStopsOf,
  stopQueue,
  withBlogBesideShop,
} from "../../testing/stopped-queues.ts";

const PACE_MS = 10 * MS_PER_MINUTE;
const SHOP_WITH_NO_ADDRESS = ProjectConfigSchema.parse({ ...TEST_PROJECT, notices: undefined });
const books = StreamIdSchema.parse("books");
const maps = StreamIdSchema.parse("maps");
const games = StreamIdSchema.parse("games");

const QUEUE = "the queue of the project shop";
const STOPPED =
  "The queue of the project shop has been stopped since 1970-01-01T00:00:01.000Z: the command install could not run for two streams in a row. What needs it waits, and goes on by itself when a rehearsal of the trunk passes.";

describe("a stop of the queue of a project", () => {
  it("is told once: not again at the failure of a third stream under way, at a rehearsal that fails, nor by a boros that starts again", async () => {
    const { app, clock } = shopThatTells();
    const { rounds, abortRoundOf } = holdRoundsOfStreams(app);
    app.world.onRun = ({ workspace }) => ({ kind: "succeeded", summary: `Sold ${workspace.stream}.` });
    for (const id of [books, maps, games]) await plan(app, id, oneStep);
    const working = runUntilIdle(app);
    await until(() => rounds.size === 3);
    abortRoundOf(books);
    await until(async () => (await statusOf(app, books)).status === "parked");
    expect(app.world.noticesOfQueueStops).toEqual([]);
    abortRoundOf(maps);
    await until(async () => (await readStopsOf(app))[0]?.ownerToldAt !== undefined);
    abortRoundOf(games);
    await working;

    const [stop] = await readStopsOf(app);
    const notice = {
      kind: "queue_stopped",
      id: stop?.id,
      organization: "acme",
      project: "shop",
      since: clock.now(),
      ...CAUSE_ABORTED,
      streams: [
        { stream: books, lastRun: { kind: "answered", answer: "Sold books." } },
        { stream: maps, lastRun: { kind: "answered", answer: "Sold maps." } },
      ],
    };
    expect(app.world.noticesOfQueueStops).toEqual([notice]);
    expect(stop?.ownerToldAt).toBe(clock.now());
    expect(app.world.notices.map(({ stream, reason }) => [stream, reason])).toEqual(
      [books, maps, games].map((id) => [id, "could_not_run"]),
    );

    app.world.onGates = () => ({
      kind: "could_not_run",
      gate: CAUSE_ABORTED.gate,
      detail: CAUSE_ABORTED.firstLines,
    });
    clock.advance(PACE_MS);
    await runUntilIdle({ ...app });
    expect(await readStopsOf(app)).toMatchObject([
      { lastRehearsalNotPassedAt: clock.now(), ownerToldAt: stop?.ownerToldAt },
    ]);
    expect(app.world.noticesOfQueueStops).toEqual([notice]);
  });

  it("is told of each project that is stopped, at the address of that project, with a full disk too", async () => {
    const { app: alone, stopUntold } = shopThatTells({ disk: new FakeDisk(0) });
    const app = withBlogBesideShop(alone);
    await stopUntold(TEST_PROJECT, "stop-of-shop");
    await stopUntold(BLOG, "stop-of-blog");
    const addresses: [string, string][] = [];
    const announce = app.world.announce.bind(app.world);
    app.world.announce = (project, notice) => {
      addresses.push([project.id, notice.id]);
      return announce(project, notice);
    };
    await runUntilIdle(app);
    expect(addresses).toEqual([
      ["shop", "stop-of-shop"],
      ["blog", "stop-of-blog"],
    ]);
  });
});

describe("a notice of a stopped queue that is on its way", () => {
  it("is sent once though the notice of another project was taken before it", async () => {
    const { app: alone, stopUntold } = shopThatTells();
    const app = withBlogBesideShop(alone);
    await stopUntold(TEST_PROJECT, "stop-of-shop");
    await stopUntold(BLOG, "stop-of-blog");
    const receiverOfShop = Promise.withResolvers<void>();
    const tried: string[] = [];
    app.world.onNoticeOfQueueStop = ({ id }) => {
      tried.push(id);
      return id === "stop-of-shop" ? receiverOfShop.promise : undefined;
    };
    const working = runUntilIdle(app);
    await until(async () => (await readStopsOf(app, BLOG))[0]?.ownerToldAt !== undefined);
    await letWorkSettle();
    receiverOfShop.resolve();
    await working;
    expect(tried).toEqual(["stop-of-shop", "stop-of-blog"]);
  });

  it("is waited for, and the work does not look at the store again until it ends", async () => {
    const { app, stopUntold } = shopThatTells();
    const receiver = Promise.withResolvers<void>();
    let tries = 0;
    app.world.onNoticeOfQueueStop = () => {
      tries++;
      return receiver.promise;
    };
    await stopUntold();
    let looksAgain = 0;
    const looks = { began: () => looksAgain++, ended: () => {} };
    const working = runUntilIdle(app, undefined, looks);
    await until(() => tries === 1);
    await letWorkSettle();
    const looksWhileItWasOnItsWay = looksAgain;
    receiver.resolve();
    await working;
    expect(looksWhileItWasOnItsWay).toBe(0);
    expect(looksAgain).toBeGreaterThan(0);
    expect(app.world.noticesOfQueueStops).toHaveLength(1);
  });

  it("holds up no pass and is sent once, and its instant is kept though the stop ended meanwhile", async () => {
    const { app: alone, clock, stopUntold } = shopThatTells();
    const app = withBlogBesideShop(alone);
    const receiver = Promise.withResolvers<void>();
    let tries = 0;
    app.world.onNoticeOfQueueStop = () => {
      tries++;
      return receiver.promise;
    };
    await stopQueue(app);
    await endStopOfQueue(app);
    const [endedBefore] = await readStopsOf(app);
    await stopUntold();
    const { asked, raise } = handNews();
    const passes = { begun: 1, ended: 0 };
    const looks = { began: () => passes.begun++, ended: () => passes.ended++ };
    const working = runUntilIdle(app, asked, looks);
    await until(() => tries === 1 && passes.ended === passes.begun);

    await planInBlog(app);
    raise();
    await until(async () => (await statusOf(app, ofBlog)).status === "merged");
    clock.advance(PACE_MS);
    raise();
    await until(async () => (await readStopsOf(app))[1]?.ended !== undefined);
    await until(() => passes.ended === passes.begun);
    const endedAt = clock.now();
    clock.advance(1);
    receiver.resolve();
    await working;
    expect(tries).toBe(1);
    const [first, second] = await readStopsOf(app);
    expect(first).toEqual(endedBefore);
    expect(second).toMatchObject({ id: "stop-1", ended: { at: endedAt }, ownerToldAt: endedAt + 1 });
  });
});

class StoreRefusingToKeepNotices extends MemoryStore {
  override transaction: MemoryStore["transaction"] = (work) =>
    super.transaction((tx) =>
      work({
        ...tx,
        replaceQueueStop: () => {
          throw new Error("The database is locked.");
        },
      }),
    );
}

describe("a notice of a stopped queue that was taken and cannot be recorded", () => {
  it("is sent once, and ends no work, when nothing of it can be recorded", async () => {
    const { app: alone, lastToldOf, stopUntold } = shopThatTells({ store: new StoreRefusingToKeepNotices() });
    const app = withBlogBesideShop(alone);
    await stopUntold();
    await planInBlog(app);
    await runUntilIdle(app);
    expect((await statusOf(app, ofBlog)).status).toBe("merged");
    expect(app.world.noticesOfQueueStops).toHaveLength(1);
    expect(lastToldOf(NOTICE)).toEqual([
      "The queue of the project shop was stopped, so its owner was to be told. What came of it could not be recorded. The database is locked.",
    ]);
  });
});

describe("a stop of the queue, among the troubles", () => {
  it("is told in the same words while it stands, and as over when it ends, also for a project that names no address, whose notice waits for one", async () => {
    const { app, clock, troubles, stopUntold } = shopThatTells({ project: SHOP_WITH_NO_ADDRESS });
    const tellingsOfQueue = () =>
      troubles.ofQueues
        .splice(0)
        .filter(({ about }) => about === QUEUE)
        .map(({ wrong }) => wrong);
    await runUntilIdle(app);
    expect(tellingsOfQueue()).toEqual([[]]);

    await stopUntold();
    abortGatesOf(app, () => true);
    await runUntilIdle(app);
    expect(await nextWake(app)).toBe(clock.now() + PACE_MS);
    clock.advance(PACE_MS);
    await runUntilIdle({ ...app });
    const whileItStands = tellingsOfQueue();
    expect(whileItStands.length).toBeGreaterThan(1);
    expect(new Set(whileItStands.flat())).toEqual(new Set([STOPPED]));
    expect(whileItStands.every((wrong) => wrong.length === 1)).toBe(true);
    expect((await readStopsOf(app))[0]).not.toHaveProperty("lastNoticeNotTakenAt");
    expect((await readStopsOf(app))[0]?.ownerToldAt).toBeUndefined();

    await runUntilIdle({ ...app, projects: directoryOf(TEST_PROJECT) });
    expect(app.world.noticesOfQueueStops).toHaveLength(1);
    abortGatesOf(app, () => false);
    clock.advance(PACE_MS);
    await runUntilIdle(app);
    expect(tellingsOfQueue().at(-1)).toEqual([]);
  });
});
