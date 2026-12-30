import { ID_MAX_CHARS, MS_PER_DAY, NO_USAGE } from "@boros/kernel";
import { filled } from "@boros/kernel/testing";
import { describe, expect, it } from "vitest";
import { RunRequestSchema } from "../../agent/run-contract.ts";
import { looksCounted } from "../../reports/look.ts";
import { finding, HOUR_MS, looksRecordedIn, parkedStream } from "../../testing/daily-readings.ts";
import { historyToldBy } from "../../testing/signals.ts";
import { opened, parked } from "../../testing/stored.ts";
import {
  FIRST_RUN_OF_WEEK,
  findingOfWeek,
  isOfWeek,
  streamOfShape,
  WEEK_MS,
  WEEK_SINCE,
  WEEK_UNTIL,
  weekToRead,
} from "../../testing/weekly-readings.ts";
import { WEEK_JSON_SCHEMA } from "../week-answer.ts";
import golden from "./week-answer.golden.json" with { type: "json" };

const LONGEST_REQUEST_CHARS = 2_000;
const ALL_IS_WELL = { problems: [] };
const books = streamOfShape("books", { retried: true });
const quietWeek = (since: number, until: number) => ({ kind: "quiet", since, until });

describe("the form in which a week is answered", () => {
  it("is the one in week-answer.golden.json", () => {
    expect(JSON.parse(JSON.stringify(WEEK_JSON_SCHEMA))).toStrictEqual(golden);
  });
});

describe("the reading of a week", () => {
  it("is of the 7 days before the first one, and is recorded with what was given, found and consumed", async () => {
    const trends: object[] = [];
    const answer = { findings: [findingOfWeek()], unexplained: ["maps"], trends };
    const { app, read, asked } = await weekToRead([books, streamOfShape("maps")], answer);
    expect(await read()).toEqual(ALL_IS_WELL);
    expect(asked()).toMatchObject([
      { purpose: "propose", access: "read", attempt: 1, answer: WEEK_JSON_SCHEMA },
    ]);
    const looks = await looksRecordedIn(app);
    expect(looks.filter(({ week }) => week !== undefined)).toEqual([
      {
        run: FIRST_RUN_OF_WEEK,
        organization: "acme",
        project: "shop",
        recordedAt: WEEK_UNTIL,
        usage: app.world.usage,
        ending: "answered",
        opened: [],
        week: {
          kind: "read",
          since: WEEK_SINCE,
          until: WEEK_UNTIL,
          streams: 2,
          wentWorst: [{ stream: "books", timesTheMiddle: 1, personActs: 0 }],
          wentWell: [{ stream: "maps", timesTheMiddle: 1, personActs: 0 }],
          ...answer,
        },
      },
    ]);
    expect(await app.store.transaction((tx) => tx.streams())).toEqual(["books", "maps"]);
  });

  it("asks no agent for a week in which nothing happened, and is recorded as quiet, which counts as no run", async () => {
    const { app, read, asked, weeks } = await weekToRead([
      streamOfShape("old", { openedAt: WEEK_SINCE - WEEK_MS }),
    ]);
    expect(await read()).toEqual(ALL_IS_WELL);
    expect(asked()).toEqual([]);
    expect(await weeks()).toEqual([quietWeek(WEEK_SINCE, WEEK_UNTIL)]);
    const looks = await looksRecordedIn(app);
    expect(looks.map(({ run, usage }) => [run, usage])).toContainEqual([
      `propose-week-${WEEK_UNTIL}-quiet`,
      NO_USAGE,
    ]);
    expect(looksCounted(looks, () => true).runs).toBe(0);
  });

  it("may find nothing: an empty answer is a reading, and counts as a run", async () => {
    const { app, read, weeks } = await weekToRead([books]);
    expect(await read()).toEqual(ALL_IS_WELL);
    expect(await weeks()).toMatchObject([{ kind: "read", findings: [], unexplained: [], trends: [] }]);
    expect(looksCounted(await looksRecordedIn(app), () => true).runs).toBe(1);
  });

  it("comes once a week, at the hour and on the day that the project names", async () => {
    const improve = { zone: "Asia/Kolkata", at: "03:00", weekly: { day: "wednesday", at: "09:30" } };
    const { read, clock, weeks } = await weekToRead([], {}, { improve });
    const until = Date.parse("2026-12-23T04:00:00.000Z");
    await read();
    clock.advance(until + WEEK_MS - WEEK_UNTIL - 1);
    await read();
    expect(await weeks()).toEqual([quietWeek(until - WEEK_MS, until)]);
    clock.advance(1);
    await read();
    await read();
    expect(await weeks()).toEqual([quietWeek(until - WEEK_MS, until), quietWeek(until, until + WEEK_MS)]);
  });

  it("is at the hour of the daily one, on a Monday, when the project says no more", async () => {
    const { read, clock, weeks } = await weekToRead([], {}, { improve: { at: "05:30" } });
    clock.advance(3 * MS_PER_DAY);
    await read();
    const until = Date.parse("2026-12-28T05:30:00.000Z");
    expect(await weeks()).toEqual([quietWeek(until - WEEK_MS, until)]);
  });

  it.each([
    [1, WEEK_UNTIL],
    [2, WEEK_UNTIL],
    [3, WEEK_UNTIL + WEEK_MS],
  ])(
    "is one alone after %i weeks off, and begins at the last one, 14 days before at most",
    async (off, since) => {
      const { read, clock, tell, asked, weeks } = await weekToRead([]);
      await read();
      await tell(streamOfShape("books", { openedAt: WEEK_UNTIL + off * WEEK_MS - HOUR_MS }));
      clock.advance(off * WEEK_MS + 2 * MS_PER_DAY);
      await read();
      await read();
      expect(asked()).toHaveLength(1);
      expect((await weeks()).slice(1)).toMatchObject([
        { kind: "read", since, until: WEEK_UNTIL + off * WEEK_MS, streams: 1 },
      ]);
    },
  );

  it("is of no project that does not ask for it", async () => {
    const { read, asked, weeks } = await weekToRead([books], {}, { improve: { weekly: undefined } });
    await read();
    expect(asked()).toEqual([]);
    expect(await weeks()).toEqual([]);
  });
});

describe("what the reader of a week is told", () => {
  it("is the sums, the streams, the seven chosen with their requests, what the days found, and how to look", async () => {
    const openedAt = WEEK_SINCE - MS_PER_DAY;
    const parkedSince = historyToldBy("maps", [
      [openedAt, { ...opened, intent: "Sell maps." }],
      [openedAt + 1, parked("The first stop of all.", "effect_failed"), "boros"],
      [WEEK_SINCE + 1, parked("Not wanted.", "cancelled"), "boros"],
      [WEEK_UNTIL + 1, { type: "StreamResumed" }],
    ]);
    const { read, asked } = await weekToRead([books, streamOfShape("notes"), parkedSince]);
    await read();
    const [request] = asked();
    const opening = request?.brief.opening ?? "";
    expect(opening).toContain(`\n\n${request?.instructions}\n\n`);
    expect(request?.instructions).toMatch(
      /^Costs are in millionths of a dollar and times in milliseconds\.\n\n/,
    );
    expect(opening).toContain(
      '\nFrom 2026-12-21T07:00:00.000Z to 2026-12-28T07:00:00.000Z: {"streams":3,"merged":2,',
    );
    expect(opening).toContain(
      '\nFrom 2026-12-14T07:00:00.000Z to 2026-12-21T07:00:00.000Z: {"streams":1,"merged":0,',
    );
    expect(opening).toContain("\nbooks | merged | 1 | T1 |");
    expect(opening).toMatch(
      /\nWent worst, by [^:]*: (?:books, maps|maps, books)\.\nWent well, [^:]*: notes\.\n/,
    );
    expect(opening).toContain("\n\nThe daily readings of the week found nothing.\n\n");
    expect(opening).toMatch(
      /\n\nThe history of each stream that was chosen, those that went worst first, .*\n\nThe stream /,
    );
    expect(opening).toContain("\n\nThe request of maps:\nSell maps.\n\n");
    expect(opening).toContain("The check tests refused the work.");
    expect(opening).not.toContain("The first stop of all.");
    expect(opening).not.toContain("taken up again");
    expect(opening).toContain("`git log main` tells what entered it and when.");
    expect(opening).toContain(
      "\n\nSay what the week shows that no day shows.\n\nAnswer with 5 findings at most,",
    );
    expect(opening).toMatch(/and with 5 trends at most\. An answer with none of them is a good one [^\n]*$/);
  });

  it("says that none went well when none did", async () => {
    const { read, asked } = await weekToRead([books]);
    await read();
    expect(asked()[0]?.brief.opening).toMatch(/\nWent well, [^:]*: none\.\n/);
  });

  it("holds the findings of the days that the week holds, the newest first, and not those of another", async () => {
    const parks = (name: string, instant: number, words: string) => parkedStream(name, instant, words, name);
    const quoteOf = { lamp: "The lamp of the machine broke.", fan: "The fan of the machine broke." };
    const { app, clock, read, asked } = await weekToRead([
      parks("effect_failed", WEEK_SINCE - HOUR_MS, "The old wire of the machine broke."),
      parks("could_not_run", WEEK_SINCE + HOUR_MS, quoteOf.lamp),
      parks("out_of_reach", WEEK_UNTIL - HOUR_MS, quoteOf.fan),
    ]);
    app.world.onPropose = (request) => {
      if (isOfWeek(request)) return { findings: [], unexplained: [], trends: [] };
      const quote = /The [a-z ]+ of the machine broke\./.exec(request.instructions)?.[0];
      return { findings: [finding({ quote, happened: quote })], unexplained: [] };
    };
    clock.advance(-WEEK_MS);
    for (let day = 0; day < 8; day += 1) {
      await read();
      clock.advance(MS_PER_DAY);
    }
    const opening = asked().at(-1)?.brief.opening ?? "";
    const told = opening.split("\n").filter((line) => line.startsWith('{"toldAt"'));
    expect(told.map((line) => JSON.parse(line).happened)).toEqual([quoteOf.fan, quoteOf.lamp]);
  });

  it("is a request that a run may be given with every part of it as long as it may be", async () => {
    const intent = filled("Sell all the books of the shop. ", LONGEST_REQUEST_CHARS);
    const nameOf = (index: number) => filled(`stream-${index}-`, ID_MAX_CHARS - 12);
    const many = Array.from({ length: 400 }, (_, index) => {
      const history = streamOfShape(nameOf(index), {
        intent,
        retried: true,
        costMicroUsd: 1_000_000 + index * index,
        ending: [parked(filled("It stopped. ", 400), "effect_failed")],
      });
      return history;
    });
    const { app, clock, read, asked } = await weekToRead(many);
    app.world.onPropose = (request) =>
      isOfWeek(request)
        ? { findings: [], unexplained: [], trends: [] }
        : {
            findings: Array.from({ length: 3 }, () =>
              finding({
                quote: "It stopped. It stopped.",
                happened: "x".repeat(1_000),
                cause: "y".repeat(1_000),
              }),
            ),
            unexplained: [],
          };
    clock.advance(-3 * MS_PER_DAY);
    for (let day = 0; day < 4; day += 1) {
      await read();
      clock.advance(MS_PER_DAY);
    }
    const [request] = asked();
    expect(RunRequestSchema.safeParse(request).success).toBe(true);
    const opening = request?.brief.opening ?? "";
    expect(opening).toMatch(/\n\d+ more streams left out, the nearest to the middle, for these to fit\.\n/);
  });
});
