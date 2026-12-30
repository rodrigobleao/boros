import { EffectIdSchema, MS_PER_DAY, StreamIdSchema } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import type { Work } from "../../ports.ts";
import { DISK_FULL, finding, HOUR_MS, looksRecordedIn, parkedStream } from "../../testing/daily-readings.ts";
import {
  FIRST_RUN_OF_WEEK,
  isOfWeek,
  NOTHING_FOUND_IN_WEEK,
  WEEK_UNTIL,
  weekToRead,
} from "../../testing/weekly-readings.ts";
import { takeReadingsDue } from "../readings-due.ts";

const RUN_OF_DAY = `propose-${WEEK_UNTIL}-1`;
const SECOND_RUN_OF_DAY = `propose-${WEEK_UNTIL}-2`;
const FOUND_BY_DAY = { findings: [finding()], unexplained: [] };
const BROKE = { kind: "failed", why: "It broke." };
const DAYS_NOT_READ = "The days were not read. It broke.";

async function bothDue(answerOfDay: unknown = FOUND_BY_DAY, improve: object = {}) {
  const both = await weekToRead([parkedStream("books", WEEK_UNTIL - HOUR_MS)], {}, { improve });
  both.app.world.onPropose = (request) => (isOfWeek(request) ? NOTHING_FOUND_IN_WEEK : answerOfDay);
  return { ...both, runs: () => both.app.world.requests.map(({ run }) => run.id) };
}

describe("a daily and a weekly reading due at the same moment", () => {
  it("are taken in that order by one look, and the week holds what the day found", async () => {
    const { app, read, runs, asked } = await bothDue();
    expect(await read()).toEqual({ problems: [] });
    expect(runs()).toEqual([RUN_OF_DAY, FIRST_RUN_OF_WEEK]);
    expect(asked()[0]?.brief.opening).toContain(`"quote":"${DISK_FULL}"`);
    const looks = await looksRecordedIn(app);
    expect(looks.map(({ reading, week }) => [reading?.kind, week?.kind])).toEqual([
      ["read", undefined],
      [undefined, "read"],
    ]);
  });

  it("leave the week waiting while the day is asked about again, and no longer once its runs are spent", async () => {
    const { read, runs } = await bothDue(BROKE);
    expect(await read()).toEqual({ problems: [DAYS_NOT_READ] });
    expect(runs()).toEqual([RUN_OF_DAY]);
    expect(await read()).toEqual({ problems: [DAYS_NOT_READ] });
    expect(runs()).toEqual([RUN_OF_DAY, SECOND_RUN_OF_DAY, FIRST_RUN_OF_WEEK]);
  });

  it("leave the week waiting for a day whose hour came after its own, which it holds all the same", async () => {
    const { clock, read, runs, asked } = await bothDue();
    clock.advance(-MS_PER_DAY);
    await read();
    expect(runs()).toEqual([]);
    clock.advance(2 * MS_PER_DAY + HOUR_MS);
    await read();
    expect(runs()).toEqual([`propose-${WEEK_UNTIL + MS_PER_DAY}-1`, FIRST_RUN_OF_WEEK]);
    expect(asked()[0]?.brief.opening).toContain(`"quote":"${DISK_FULL}"`);
  });

  it("tell together what each of them dropped", async () => {
    const { app, read } = await bothDue({
      findings: [finding({ quote: "Never said by it." })],
      unexplained: [],
    });
    const days = app.world.onPropose;
    const trend = { number: "kindness", went: "better", was: 1, is: 2 };
    app.world.onPropose = (request, ...more) =>
      isOfWeek(request) ? { ...NOTHING_FOUND_IN_WEEK, trends: [trend] } : days(request, ...more);
    expect((await read()).problems).toEqual([
      expect.stringMatching(/^The finding "A stream was parked\." was dropped/),
      expect.stringMatching(/^The trend of "kindness" was dropped/),
    ]);
  });
});

describe("the daily and the weekly reading of a project that has both", () => {
  const left = (id: string): Work => ({
    kind: "run",
    ref: { stream: StreamIdSchema.parse("shop"), id: EffectIdSchema.parse(id) },
  });

  it.each([
    ["daily", "propose-week-5-1", FIRST_RUN_OF_WEEK],
    ["weekly", "propose-5-1", RUN_OF_DAY],
  ])(
    "does not start the %s one while a run of the other, left by a boros that died, is under way",
    async (kind, runOfOther) => {
      const { app, project, runs } = await bothDue();
      let work = [left(runOfOther)];
      const living = { ...app, underWay: { ...app.underWay, list: async () => work } };
      expect(await takeReadingsDue(living, project)).toEqual({ problems: [] });
      expect(runs()).toEqual(kind === "daily" ? [] : [RUN_OF_DAY]);
      work = [];
      await takeReadingsDue(living, project);
      expect(runs()).toEqual([RUN_OF_DAY, FIRST_RUN_OF_WEEK]);
    },
  );

  it("waits for the run of a week that a dead boros left, when no day is due", async () => {
    const { app, project, runs } = await bothDue(BROKE);
    await takeReadingsDue(app, project);
    await takeReadingsDue(app, project);
    const living = { ...app, underWay: { ...app.underWay, list: async () => [left(FIRST_RUN_OF_WEEK)] } };
    await takeReadingsDue(living, project);
    expect(runs().filter((run) => run === FIRST_RUN_OF_WEEK)).toHaveLength(1);
  });

  it("are of no project whose file asks for none", async () => {
    const { app, project, runs } = await bothDue();
    const { improve: _none, ...silent } = project;
    expect(await takeReadingsDue(app, silent)).toEqual({ problems: [] });
    expect(runs()).toEqual([]);
  });

  it("asks what is under way for neither when the project has no weekly one", async () => {
    const { app, project, runs } = await bothDue(FOUND_BY_DAY, { weekly: undefined });
    const list = () => Promise.reject(new Error("No list."));
    const living = { ...app, underWay: { ...app.underWay, list } };
    expect(await takeReadingsDue(living, project)).toEqual({ problems: [] });
    expect(runs()).toEqual([RUN_OF_DAY]);
  });
});
