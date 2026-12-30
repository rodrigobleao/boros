import {
  type Application,
  type ProjectConfig,
  ProjectConfigSchema,
  type WorkStore,
  type WorkTransaction,
} from "@boros/application";
import {
  directoryOf,
  finding,
  openOwn,
  parkedStream,
  projectToRead,
  RecordedTroubles,
} from "@boros/application/testing";
import { MS_PER_DAY, StreamIdSchema } from "@boros/kernel";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DAILY_READING_LOOK_EVERY_MS, DailyReadings } from "../daily-readings.ts";
import { ReadingsInTurn } from "../readings-in-turn.ts";

const HOUR_READ = Date.parse("2026-12-27T07:00:00.000Z");
const MS_PER_HOUR = 3_600_000;
const DAY_READ = { since: HOUR_READ - MS_PER_DAY, until: HOUR_READ };
const WEEK_READ = { since: HOUR_READ - 7 * MS_PER_DAY, until: HOUR_READ };
const START_OF_RUN_OF_WEEK = "propose-week-";
const UNSAID = "Nobody ever said these words.";

const OF_SHOP = "the daily reading of the project shop";
const OF_BLOG = "the daily reading of the project blog";
const ALL_IS_WELL = [
  { about: OF_SHOP, wrong: [] },
  { about: OF_BLOG, wrong: [] },
];

function notingStore(store: WorkStore): { store: WorkStore; asked: string[] } {
  const asked: string[] = [];
  const noteCallsOf = (target: WorkTransaction, name: string | symbol): unknown => {
    const member: unknown = Reflect.get(target, name);
    if (typeof member !== "function") return member;
    return (...given: unknown[]) => {
      asked.push(String(name));
      return member.apply(target, given);
    };
  };
  const noting = (tx: WorkTransaction): WorkTransaction =>
    new Proxy(tx, { get: (target, name) => noteCallsOf(target, name) });
  return {
    asked,
    store: { transaction: (work) => store.transaction((tx) => work(noting(tx))), close: () => store.close() },
  };
}

async function shopAndBlogToRead(findings: readonly unknown[] = [finding()], improve: object = {}) {
  const { app: ofShop, asked, clock } = await projectToRead([parkedStream("books")], findings, { improve });
  const shop = ProjectConfigSchema.parse(ofShop.projects.all()[0]);
  const blog = ProjectConfigSchema.parse({ ...shop, id: "blog" });
  const troubles = new RecordedTroubles();
  const { store, asked: askedOfStore } = notingStore(ofShop.store);
  const app = { ...ofShop, store, troubles, projects: directoryOf(shop, blog) };
  return {
    app,
    asked,
    askedOfStore,
    clock,
    troubles,
    shop,
    blog,
    readings: new DailyReadings(app, new ReadingsInTurn(app)),
  };
}

function listReadingsOf(app: Application, { organization, id }: ProjectConfig) {
  return app.store.transaction(async (tx) =>
    (await tx.looksOf({ organization, project: id })).map(({ reading }) => reading),
  );
}

function listWeeksOf(app: Application, { organization, id }: ProjectConfig) {
  return app.store.transaction(async (tx) =>
    (await tx.looksOf({ organization, project: id })).map(({ week }) => week),
  );
}

describe("the daily readings of the projects of one boros", () => {
  it("are taken for each project where one is due, and open no stream", async () => {
    const { app, asked, troubles, shop, blog, readings } = await shopAndBlogToRead();
    expect(await readings.takeDueReadings()).toBe(0);
    expect(asked()).toHaveLength(1);
    expect(await listReadingsOf(app, shop)).toMatchObject([
      { kind: "read", ...DAY_READ, findings: [{ streams: ["books"] }] },
    ]);
    expect(await listReadingsOf(app, blog)).toEqual([{ kind: "quiet", ...DAY_READ, known: 0 }]);
    expect(await app.store.transaction((tx) => tx.streams())).toEqual(["books"]);
    expect(troubles.told).toEqual(ALL_IS_WELL);
  });

  it("are followed by the weekly one of a project that asks for it at the same hour", async () => {
    const { app, asked, troubles, shop, blog, readings } = await shopAndBlogToRead([], {
      weekly: { day: "sunday" },
    });
    app.world.onPropose = ({ run }) => ({
      findings: [],
      unexplained: [],
      ...(run.id.startsWith(START_OF_RUN_OF_WEEK) ? { trends: [] } : {}),
    });
    await readings.takeDueReadings();
    expect(asked().map(({ run }) => run.id)).toEqual([
      `propose-${HOUR_READ}-1`,
      `${START_OF_RUN_OF_WEEK}${HOUR_READ}-1`,
    ]);
    expect(await listWeeksOf(app, shop)).toMatchObject([
      undefined,
      { kind: "read", ...WEEK_READ, streams: 1 },
    ]);
    expect(await listWeeksOf(app, blog)).toEqual([undefined, { kind: "quiet", ...WEEK_READ }]);
    expect(troubles.told).toEqual(ALL_IS_WELL);
  });

  it("tell as a trouble what a reading dropped", async () => {
    const { troubles, readings } = await shopAndBlogToRead([finding({ quote: UNSAID })]);
    await readings.takeDueReadings();
    expect(troubles.told).toEqual([
      {
        about: OF_SHOP,
        wrong: [
          'In the project shop: The finding "A stream was parked." was dropped: its quote is not in the history of a stream that its signals name.',
        ],
      },
      { about: OF_BLOG, wrong: [] },
    ]);
  });

  it.each([
    ["an error", new Error("The run cannot start."), "The run cannot start."],
    ["something that is no error", "stopped", "stopped"],
  ])("tell one that failed with %s as a trouble, and read the next project", async (_what, thrown, heard) => {
    const { app, troubles, blog, readings } = await shopAndBlogToRead();
    app.world.onPropose = () => {
      throw thrown;
    };
    await readings.takeDueReadings();
    expect(troubles.told).toEqual([
      { about: OF_SHOP, wrong: [`In the project shop: The days were not read. ${heard}`] },
      { about: OF_BLOG, wrong: [] },
    ]);
    expect(await listReadingsOf(app, blog)).toMatchObject([{ kind: "quiet" }]);
  });
});

describe("a project whose file was written before the daily reading", () => {
  it("is read at the default hour when its file says only perDay and open, which bind nothing", async () => {
    const { app, clock, shop, readings } = await shopAndBlogToRead([finding()], { perDay: 1, open: 1 });
    await openOwn(app, StreamIdSchema.parse("improve-tests"), ["a fact"]);
    clock.advance(3 * MS_PER_HOUR);
    await readings.takeDueReadings();
    expect(await listReadingsOf(app, shop)).toMatchObject([{ kind: "read", ...DAY_READ }]);
  });
});

describe("a look for a daily reading that is due", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("reads the looks and no log of a stream when no reading is due", async () => {
    const { asked, askedOfStore, clock, readings } = await shopAndBlogToRead();
    await readings.takeDueReadings();
    expect(askedOfStore).toContain("eventsOf");

    askedOfStore.length = 0;
    clock.advance(MS_PER_DAY - 1);
    await readings.takeDueReadings();
    expect(askedOfStore).toEqual(["looksOf", "looksOf"]);
    expect(asked()).toHaveLength(1);
  });

  it("comes at once and again each time its pace has passed, until it is stopped", async () => {
    const { app, asked, clock, troubles, blog, readings } = await shopAndBlogToRead();
    const looks = readings.lookEvery(1_000);
    await vi.advanceTimersByTimeAsync(0);
    expect(asked()).toHaveLength(1);
    expect(troubles.told).toEqual([
      ...ALL_IS_WELL,
      { about: "the looks for a daily reading that is due", wrong: [] },
    ]);

    clock.advance(MS_PER_DAY);
    await vi.advanceTimersByTimeAsync(999);
    expect(await listReadingsOf(app, blog)).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(await listReadingsOf(app, blog)).toHaveLength(2);

    void looks.stop();
    clock.advance(MS_PER_DAY);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(await listReadingsOf(app, blog)).toHaveLength(2);
  });

  it("comes every five minutes when boros serves", () => {
    expect(DAILY_READING_LOOK_EVERY_MS).toBe(300_000);
  });
});
