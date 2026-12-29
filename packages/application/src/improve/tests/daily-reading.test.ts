import { MS_PER_DAY, NO_USAGE, PolicySchema } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import {
  DISK_FULL,
  finding,
  HOUR_MS,
  looksRecordedIn,
  parkedStream,
  projectToRead,
  SINCE_READ,
  UNTIL_READ,
} from "../../testing/daily-readings.ts";
import { TEST_POLICY, TEST_PROJECT, testApplication } from "../../testing/fakes.ts";
import { historyToldBy } from "../../testing/signals.ts";
import { opened } from "../../testing/stored.ts";
import { takeDailyReading } from "../daily-reading.ts";
import { READING_JSON_SCHEMA } from "../reading-answer.ts";

const NOTHING_WENT_WRONG = { problems: [] };
const FIRST_RUN = `propose-${UNTIL_READ}-1`;

const signalOf = (stream: string, firstWords = DISK_FULL) => ({
  kind: "parked_streams",
  streams: { count: 1, named: [stream] },
  reason: "effect_failed",
  firstWords,
  times: 1,
  parkedBehind: 0,
});

const quiet = (known = 0, days = { since: SINCE_READ, until: UNTIL_READ }) => ({
  run: `propose-${days.until}-quiet`,
  organization: "acme",
  project: "shop",
  recordedAt: days.until,
  usage: NO_USAGE,
  ending: "answered",
  opened: [],
  reading: { kind: "quiet", ...days, known },
});

describe("a day of a project in which nothing went wrong", () => {
  it("asks no agent, and is recorded as a quiet reading that consumed nothing", async () => {
    const { read, asked, looks } = await projectToRead([
      historyToldBy("books", [[SINCE_READ + HOUR_MS, opened]]),
    ]);
    expect(await read()).toEqual(NOTHING_WENT_WRONG);
    expect(asked()).toEqual([]);
    expect(await looks()).toEqual([quiet()]);
  });

  it("is read once, also in a project with no stream at all", async () => {
    const { read, clock, looks } = await projectToRead([]);
    await read();
    clock.advance(MS_PER_DAY - 1);
    await read();
    expect(await looks()).toEqual([quiet()]);
  });
});

describe("a day of a project in which something went wrong", () => {
  it("is read by one agent, whose findings are recorded with the days, the signals and what it consumed", async () => {
    const { app, read, looks } = await projectToRead([parkedStream("books")]);
    app.world.onPropose = () => ({ findings: [finding()], unexplained: [] });

    expect(await read()).toEqual(NOTHING_WENT_WRONG);
    const { signals: _numbers, ...told } = finding();
    expect(await looks()).toEqual([
      {
        run: FIRST_RUN,
        organization: "acme",
        project: "shop",
        recordedAt: UNTIL_READ,
        usage: app.world.usage,
        ending: "answered",
        opened: [],
        reading: {
          kind: "read",
          since: SINCE_READ,
          until: UNTIL_READ,
          known: 0,
          signals: [signalOf("books")],
          findings: [{ streams: ["books"], signals: [signalOf("books")], ...told }],
          unexplained: [],
        },
      },
    ]);
  });

  it("asks for a run that reads only, in the repository of the project, by the route of a proposer", async () => {
    const propose = { runtime: "fake", model: "the-reader" };
    const policy = PolicySchema.parse({ ...TEST_POLICY, routes: { ...TEST_POLICY.routes, propose } });
    const { read, asked } = await projectToRead([parkedStream("books")], [], { policy });
    await read();
    expect(asked()).toMatchObject([
      {
        run: { stream: "shop", id: FIRST_RUN },
        purpose: "propose",
        workspace: { stream: "shop", path: TEST_PROJECT.repository },
        step: 0,
        attempt: 1,
        route: propose,
        access: "read",
        answer: READING_JSON_SCHEMA,
        isolation: { protectedPaths: [TEST_PROJECT.repository] },
      },
    ]);
    const [request] = asked();
    expect(request?.brief.opening).toContain(`\n\n${request?.instructions}\n\n`);
    expect(request?.instructions).toMatch(/^The signals of the days from .*\nS1: \{"kind":"parked_streams"/);
  });

  it("asks nobody the second time that it is looked at in the same day", async () => {
    const { read, clock, asked, looks } = await projectToRead([parkedStream("books")], [finding()]);
    await read();
    const recorded = await looks();
    clock.advance(HOUR_MS);
    expect(await read()).toEqual(NOTHING_WENT_WRONG);
    clock.advance(MS_PER_DAY - HOUR_MS - 1);
    expect(await read()).toEqual(NOTHING_WENT_WRONG);
    expect(asked()).toHaveLength(1);
    expect(await looks()).toEqual(recorded);

    clock.advance(1);
    await read();
    expect(await looks()).toEqual([
      ...recorded,
      quiet(0, { since: UNTIL_READ, until: UNTIL_READ + MS_PER_DAY }),
    ]);
  });

  it("is read up to its hour, and nothing that came after it is told or judged", async () => {
    const late = "The remote of the project is away.";
    const { read, clock, asked, looks } = await projectToRead(
      [
        parkedStream("books"),
        parkedStream("maps", UNTIL_READ + 1, late),
        historyToldBy("notes", [[UNTIL_READ + 1, opened]]),
      ],
      [finding({ quote: late })],
    );
    clock.advance(2 * HOUR_MS);
    expect((await read()).problems).toHaveLength(1);
    const opening = asked()[0]?.brief.opening;
    expect(opening).toContain("The stream books.");
    expect(opening).not.toContain(late);
    expect(opening).toContain("- maps, under way: Sell the maps");
    expect(opening).not.toContain("- notes");
    expect(await looks()).toMatchObject([
      { recordedAt: UNTIL_READ + 2 * HOUR_MS, reading: { signals: [signalOf("books")], findings: [] } },
    ]);
  });

  it("is read at the hour and by the clock that the project names", async () => {
    const improve = { at: "09:30", zone: "Asia/Kolkata" };
    const { read, clock, looks } = await projectToRead([], [], { improve });
    await read();
    clock.advance(20 * HOUR_MS);
    await read();
    clock.advance(HOUR_MS);
    await read();
    const until = Date.parse("2026-12-27T04:00:00.000Z");
    expect((await looks()).map(({ reading }) => reading)).toEqual([
      { kind: "quiet", since: until - MS_PER_DAY, until, known: 0 },
      { kind: "quiet", since: until, until: until + MS_PER_DAY, known: 0 },
    ]);
  });
});

describe("days that nobody read, as of a machine that was off", () => {
  it("are read once and together when it is back", async () => {
    const { read, tell, clock, asked, looks } = await projectToRead([]);
    await read();
    await tell(
      parkedStream("books", UNTIL_READ + 5 * HOUR_MS),
      parkedStream("maps", UNTIL_READ + 2 * MS_PER_DAY, "The remote of the project is away."),
    );
    clock.advance(3 * MS_PER_DAY + 4 * HOUR_MS);
    await read();
    await read();

    expect(asked()).toHaveLength(1);
    expect((await looks()).map(({ reading }) => reading)).toMatchObject([
      { kind: "quiet", until: UNTIL_READ },
      {
        kind: "read",
        since: UNTIL_READ,
        until: UNTIL_READ + 3 * MS_PER_DAY,
        signals: [signalOf("books"), signalOf("maps", "The remote of the project is away.")],
      },
    ]);
  });
});

describe("a project whose days are not read now", () => {
  it("is one that does not say improve: nothing is asked and nothing recorded", async () => {
    const app = testApplication({});
    await app.store.transaction((tx) => tx.append(parkedStream("books")));
    expect(await takeDailyReading(app, TEST_PROJECT)).toEqual(NOTHING_WENT_WRONG);
    expect(app.world.requests).toEqual([]);
    expect(await looksRecordedIn(app)).toEqual([]);
  });

  it("is one that would ask an agent while the disk is short: it asks once there is room", async () => {
    const { app, read, asked, looks } = await projectToRead([parkedStream("books")]);
    const disk = { freeBytes: async () => 0 };
    expect(await takeDailyReading({ ...app, disk }, app.projects.all()[0] ?? TEST_PROJECT)).toEqual(
      NOTHING_WENT_WRONG,
    );
    expect(asked()).toEqual([]);
    expect(await looks()).toEqual([]);

    await read();
    expect(asked()).toHaveLength(1);
  });
});

describe("a look recorded before there were daily readings", () => {
  it("is no reading, so the day is read, and stays as it was recorded", async () => {
    const { app, read, asked, looks } = await projectToRead([parkedStream("books")]);
    const { reading: _none, ...before } = { ...quiet(), run: "propose-20449-0-1" };
    await app.store.transaction((tx) => tx.recordLook(JSON.parse(JSON.stringify(before))));
    await read();
    expect(asked()).toHaveLength(1);
    const [old, taken] = await looks();
    expect(old).toEqual(before);
    expect(taken?.reading).toMatchObject({ since: SINCE_READ, until: UNTIL_READ });
  });
});
