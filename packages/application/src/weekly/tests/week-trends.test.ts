import { InstantSchema } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import type { NumberOfWeek } from "../../readings/week-reading.ts";
import { WEEK_SINCE, WEEK_UNTIL } from "../../testing/weekly-readings.ts";
import { WeekAnswerSchema } from "../week-answer.ts";
import { judgeWeekAnswer } from "../week-judgement.ts";
import { tabulateWeek } from "../week-table.ts";

const DAYS = { since: InstantSchema.parse(WEEK_SINCE), until: InstantSchema.parse(WEEK_UNTIL) };

describe("the way of a trend of a week", () => {
  const sumsWith = (number: NumberOfWeek, value: number) => ({
    ...tabulateWeek([], DAYS).sums,
    [number]: value,
  });
  const trendJudged = (number: NumberOfWeek, went: string, was: number, is: number) => {
    const answer = { findings: [], unexplained: [], trends: [{ number, went, was, is }] };
    const table = {
      days: DAYS,
      streams: [],
      sums: sumsWith(number, is),
      weeksBefore: [{ days: DAYS, sums: sumsWith(number, was) }],
    };
    const told = { table, foundByDays: [], histories: [], lately: [] };
    const { trends, problems } = judgeWeekAnswer(WeekAnswerSchema.parse(answer), told);
    return { ways: trends.map((trend) => trend.went), problems };
  };

  it.each([
    ["merged", "better", "worse"],
    ["mergedAtFirstTry", "better", "worse"],
    ["parked", "worse", "better"],
    ["refusals", "worse", "better"],
    ["clashes", "worse", "better"],
    ["personActs", "worse", "better"],
    ["waitedMs", "worse", "better"],
    ["costMicroUsd", "worse", "better"],
    ["pastForecast", "worse", "better"],
  ] as const)(
    "of %s got %s when it rose and %s when it fell, and is dropped when it says else",
    (number, up, down) => {
      const whyNot = (was: number, is: number, went: string) => [
        `The trend of "${number}" was dropped: from ${was} to ${is} it did not get ${went}.`,
      ];
      expect(trendJudged(number, up, 100, 500)).toEqual({ ways: [up], problems: [] });
      expect(trendJudged(number, down, 500, 100)).toEqual({ ways: [down], problems: [] });
      expect(trendJudged(number, down, 100, 500)).toEqual({ ways: [], problems: whyNot(100, 500, down) });
      expect(trendJudged(number, up, 500, 100)).toEqual({ ways: [], problems: whyNot(500, 100, up) });
    },
  );

  it.each(["streams", "sessions", "attempts", "reviews", "workedMs"] as const)(
    "of %s goes the way that the reader says, since the number alone does not tell it",
    (number) => {
      for (const went of ["better", "worse"]) {
        expect(trendJudged(number, went, 100, 500)).toEqual({ ways: [went], problems: [] });
        expect(trendJudged(number, went, 500, 100)).toEqual({ ways: [went], problems: [] });
      }
    },
  );
});
