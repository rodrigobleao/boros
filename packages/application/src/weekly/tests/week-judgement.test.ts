import { InstantSchema, MS_PER_DAY, MS_PER_MINUTE, StreamIdSchema } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import type { StoredEvent } from "../../ports.ts";
import { FindingOfReadingSchema } from "../../readings/reading.ts";
import { WeekReadSchema } from "../../readings/week-reading.ts";
import { finding } from "../../testing/daily-readings.ts";
import { historyToldBy } from "../../testing/signals.ts";
import { opened, parked } from "../../testing/stored.ts";
import {
  findingOfWeek,
  isOfWeek,
  type ShapeOfStream,
  streamOfShape,
  WEEK_SINCE,
  WEEK_UNTIL,
  weekToRead,
} from "../../testing/weekly-readings.ts";
import { WeekAnswerSchema } from "../week-answer.ts";
import { judgeWeekAnswer } from "../week-judgement.ts";
import { tabulateWeek } from "../week-table.ts";

const NOT_IN_HISTORY =
  "its quote is not in the history of a stream that it names and whose history was given";
const books = streamOfShape("books", { retried: true, intent: "Sell books to all who ask." });

async function judged(answer: object, histories: StoredEvent[][] = [books]) {
  const { read, weeks } = await weekToRead(histories, {
    findings: [],
    unexplained: [],
    trends: [],
    ...answer,
  });
  const { problems } = await read();
  const [week] = await weeks();
  return { problems, week };
}

const DAYS = { since: InstantSchema.parse(WEEK_SINCE), until: InstantSchema.parse(WEEK_UNTIL) };

const dropped = (why: string) => [`The finding "The tests refused the first try." was dropped: ${why}.`];

describe("a finding of a week", () => {
  it("is kept with the streams of the table that it names, and without the ones that are not there", async () => {
    const { problems, week } = await judged({ findings: [findingOfWeek({ streams: ["maps", "books"] })] });
    expect(problems).toEqual([]);
    expect(week).toMatchObject({ kind: "read", findings: [findingOfWeek()] });
  });

  it("may quote the request of a stream that was given", async () => {
    const quote = "Sell books to all who ask.";
    expect(await judged({ findings: [findingOfWeek({ quote })] })).toMatchObject({
      problems: [],
      week: { findings: [{ quote }] },
    });
  });

  it.each<[string, object, string]>([
    ["names no stream of the table", { streams: ["maps"] }, "it names no stream of the table"],
    ["quotes what no history says", { quote: "Nobody ever said this." }, NOT_IN_HISTORY],
    ["quotes too little", { quote: "The tests" }, "its quote is shorter than 12 characters"],
  ])("is dropped, and that is told, when it %s", async (_what, told, why) => {
    const { problems, week } = await judged({ findings: [findingOfWeek(told)] });
    expect(problems).toEqual(dropped(why));
    expect(week).toMatchObject({ kind: "read", findings: [] });
  });

  it("is dropped when its quote is of a stream of the table whose history was not given", async () => {
    const shape = (index: number): ShapeOfStream => ({ retried: true, costMicroUsd: 1_000 * (index + 1) });
    const names = ["a", "b", "c", "d", "e", "f"];
    const all = names.map((name, index) => streamOfShape(name, shape(index)));
    const other = { streams: ["a"], quote: "The check tests refused the work." };
    const { problems, week } = await judged({ findings: [findingOfWeek(other)] }, all);
    expect(week).toMatchObject({ streams: 6, wentWell: [] });
    const { wentWorst } = WeekReadSchema.parse(week);
    expect(wentWorst.map(({ stream }) => stream)).toEqual(["f", "e", "d", "c", "b"]);
    expect(problems).toEqual(dropped(NOT_IN_HISTORY));
  });

  it("is one of five at most, and the ones left out are told", async () => {
    const six = Array.from({ length: 6 }, (_, index) => findingOfWeek({ happened: `Case ${index}.` }));
    const { problems, week } = await judged({ findings: six });
    expect(week).toMatchObject({ findings: six.slice(0, 5) });
    expect(problems).toEqual(['The finding "Case 5." was left out: a reading keeps 5 at most.']);
  });

  it("loses its proposal when a stream of the table mends it, and its mend when that is no stream there", async () => {
    const mending = findingOfWeek({ mended: { kind: "stream", stream: "books" } });
    const { proposal: _gone, ...mended } = mending;
    const wrong = findingOfWeek({ mended: { kind: "stream", stream: "maps" } });
    expect(await judged({ findings: [mending, wrong] })).toMatchObject({
      week: { findings: [mended, findingOfWeek()] },
    });
    const { week } = await judged({ findings: [mending] });
    expect(week).not.toHaveProperty("findings.0.proposal");
  });

  it("says of which streams, among those given, the course was not explained", async () => {
    const { week } = await judged({ unexplained: ["maps", "books"] });
    expect(week).toMatchObject({ unexplained: ["books"] });
  });
});

describe("a finding that a daily reading of the week told", () => {
  const DISK_FULL = "The disk of the machine is full.";
  const toldAt = WEEK_UNTIL - MS_PER_DAY;
  const date = (instant: number) => new Date(instant).toISOString();
  const known = (told: object) =>
    findingOfWeek({ happened: "The disk was full.", quote: DISK_FULL, ...told });

  const maps = streamOfShape("maps", { openedAt: WEEK_UNTIL - 2 * MS_PER_MINUTE, minutes: 1 });

  async function judgedAfterDays(
    told: object,
    later: readonly (readonly [number, object, "boros"])[] = [],
    others: readonly StoredEvent[][] = [],
  ) {
    const stopped = [
      [toldAt - 2, { ...opened, intent: "Sell the books" }],
      [toldAt - 1, parked(DISK_FULL, "effect_failed"), "boros"],
    ] as const;
    const { app, clock, read, weeks, asked } = await weekToRead([
      historyToldBy("books", [...stopped, ...later]),
      ...others,
    ]);
    app.world.onPropose = (request) =>
      isOfWeek(request)
        ? { findings: [known(told)], unexplained: [], trends: [] }
        : { findings: [finding()], unexplained: [] };
    clock.advance(-MS_PER_DAY);
    await read();
    clock.advance(MS_PER_DAY);
    const { problems } = await read();
    return { problems, week: (await weeks()).at(-1), opening: asked().at(-1)?.brief.opening };
  }
  const after = [[WEEK_UNTIL, { type: "StreamResumed" }, "boros"]] as const;
  const was = (why: string) => [`The finding "The disk was full." was dropped: ${why}.`];

  it("is given to the reader as it was shown, with the end of the reading that told it", async () => {
    const { opening } = await judgedAfterDays({ knownFrom: date(toldAt) });
    const { signals: _counted, ...shown } = finding();
    expect(opening).toContain(`\n{"toldAt":"${date(toldAt)}","streams":["books"],`);
    for (const [field, said] of Object.entries(shown)) {
      expect(opening).toContain(`${JSON.stringify(field)}:${JSON.stringify(said)}`);
    }
  });

  it.each([DISK_FULL, "disk of the machine", `parked as effect_failed: ${DISK_FULL}`])(
    "is dropped when it is told again with no word of that, by the quote %j",
    async (quote) => {
      const { problems } = await judgedAfterDays({ quote }, after);
      expect(problems).toEqual(was("a daily reading told it, and it does not say that it came back"));
    },
  );

  it("is kept with the end of that reading when it came back after it", async () => {
    const { problems, week } = await judgedAfterDays({ knownFrom: ` ${date(toldAt)}\n` }, after, [maps]);
    expect(problems).toEqual([]);
    expect(week).toMatchObject({ findings: [{ streams: ["books"], knownFrom: toldAt }] });
  });

  it.each<[string, object, string[]]>([
    ["that word alone", { knownFrom: date(toldAt) }, ["knownFrom"]],
    ["that word and its question", { knownFrom: date(toldAt), question: "How?" }, ["knownFrom", "question"]],
    ["no field for either when it is new and asks nothing", { quote: "Nobody swept it." }, []],
  ])("holds %s", (_what, told, fields) => {
    const stream = StreamIdSchema.parse("books");
    const answer = { findings: [known(told)], unexplained: [], trends: [] };
    const { findings, problems } = judgeWeekAnswer(WeekAnswerSchema.parse(answer), {
      table: tabulateWeek([historyToldBy("books", [[toldAt + 1, opened]])], DAYS),
      foundByDays: [
        {
          toldAt: InstantSchema.parse(toldAt),
          finding: FindingOfReadingSchema.parse({ ...known({}), signals: [] }),
        },
      ],
      histories: [{ stream, text: `${DISK_FULL} Nobody swept it.` }],
      lately: [stream],
    });
    expect(problems).toEqual([]);
    expect(findings).toHaveLength(1);
    expect(["knownFrom", "question"].filter((field) => Object.hasOwn(findings[0] ?? {}, field))).toEqual(
      fields,
    );
  });

  it("is dropped when what happened since the reading was at its very end, or in a stream that it does not name", async () => {
    const atItsEnd = [[toldAt, { type: "StreamResumed" }, "boros"]] as const;
    const why = was("nothing happened in its streams after the daily reading that told it");
    expect((await judgedAfterDays({ knownFrom: date(toldAt) }, atItsEnd)).problems).toEqual(why);
    expect((await judgedAfterDays({ knownFrom: date(toldAt) }, [], [maps])).problems).toEqual(why);
  });

  it("is dropped when nothing happened in its streams since, or the reading that it names is none", async () => {
    expect((await judgedAfterDays({ knownFrom: date(toldAt) })).problems).toEqual(
      was("nothing happened in its streams after the daily reading that told it"),
    );
    expect((await judgedAfterDays({ knownFrom: date(toldAt + 1) }, after)).problems).toEqual(
      was("no daily reading of the week that found something ended when it says"),
    );
  });
});

describe("a trend of a week", () => {
  const before = streamOfShape("maps", { openedAt: WEEK_SINCE - 1_000_000, costMicroUsd: 30 });
  const older = streamOfShape("notes", { openedAt: WEEK_SINCE - 8 * MS_PER_DAY, costMicroUsd: 70 });
  const all = [streamOfShape("books", { costMicroUsd: 50 }), before, older];
  const cost = (told: object = {}) => ({ number: "costMicroUsd", went: "worse", was: 30, is: 50, ...told });
  const trendsOf = async (...trends: object[]) => {
    const { problems, week } = await judged({ trends }, all);
    return { problems, week };
  };

  it("is kept with the end of the newest week before that had its number", async () => {
    const { problems, week } = await trendsOf(cost(), cost({ was: 70, went: "better" }));
    expect(problems).toEqual([]);
    expect(week).toMatchObject({
      trends: [
        { ...cost(), wasUntil: WEEK_SINCE },
        { ...cost({ was: 70, went: "better" }), wasUntil: WEEK_SINCE - 7 * MS_PER_DAY },
      ],
    });
  });

  it.each([
    ["was", cost({ was: 31 }), "costMicroUsd", 31, 50],
    ["is", cost({ is: 51 }), "costMicroUsd", 30, 51],
    ["name", cost({ number: "kindness" }), "kindness", 30, 50],
    ["change", cost({ number: "merged", was: 1, is: 1 }), "merged", 1, 1],
  ])(
    "is dropped, and that is told, when the sums do not have its %s",
    async (_what, trend, number, was, is) => {
      expect(await trendsOf(trend)).toMatchObject({
        problems: [
          `The trend of "${number}" was dropped: the sums do not say that it was ${was} and is ${is}.`,
        ],
        week: { kind: "read", trends: [] },
      });
    },
  );

  it("is named by its first words when what it names is long", async () => {
    const { problems } = await trendsOf(cost({ number: `a\n${"b".repeat(100)}` }));
    expect(problems[0]).toMatch(/^The trend of "a b{52} \[cut\]" was dropped/);
  });

  it("is one of five at most, and how many are left out is told", async () => {
    const five = Array.from({ length: 5 }, () => cost());
    expect(await trendsOf(...five)).toMatchObject({ problems: [], week: { trends: five } });
    const { problems, week } = await trendsOf(...five, cost(), cost());
    expect(week).toHaveProperty("trends.length", 5);
    expect(problems).toEqual(["2 more trends left out: a reading keeps 5 at most."]);
  });
});
