import { InstantSchema, NO_USAGE } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { interviewNamed, interviewRunEntry } from "../../testing/kept-interviews.ts";
import { failed, historyOfBodies, lookAt, planned } from "../../testing/stored.ts";
import { summaryOf } from "../summary.ts";

const at = (ms: number) => InstantSchema.parse(ms);
const SINCE = at(5_000);
const UNTIL = at(9_000);

const histories = [
  historyOfBodies("books", [
    [6_000, planned()],
    [7_000, { ...failed, usage: { ...NO_USAGE, inputTokens: 7, costMicroUsd: 10_000 } }],
  ]),
];
const looks = [lookAt("propose-1", 6_000, { ...NO_USAGE, costMicroUsd: 100_000, turns: 1 })];

const refunds = interviewNamed("refunds");
const runsOfInterviews = [
  interviewRunEntry("interview-orders-1", { keptAt: at(4_999), costMicroUsd: 1 }),
  interviewRunEntry("interview-orders-2", { keptAt: SINCE, costMicroUsd: 10 }),
  interviewRunEntry("interview-refunds-1", { interview: refunds, keptAt: UNTIL, costMicroUsd: 100 }),
  interviewRunEntry("interview-refunds-2", { interview: refunds, keptAt: at(9_001), costMicroUsd: 1_000 }),
];

const summaryWith = (runs?: typeof runsOfInterviews) =>
  summaryOf(histories, SINCE, UNTIL, looks, undefined, undefined, runs);

describe("the runs of interviews in the summary of a window", () => {
  it("are in the total when kept inside the window, both ends included, each as one session more", () => {
    expect(summaryWith(runsOfInterviews).consumed).toEqual({
      usage: {
        inputTokens: 2_007,
        cacheWriteTokens: 400,
        cacheReadTokens: 6_000,
        outputTokens: 800,
        costMicroUsd: 110_110,
        durationMs: 18_000,
        turns: 11,
      },
      sessions: 4,
    });
  });

  it("change what was consumed alone, and count as no look", () => {
    const without = summaryWith();
    const withInterviews = summaryWith(runsOfInterviews);
    expect(withInterviews.looks).toEqual({
      runs: 1,
      askedForWork: 0,
      usage: { ...NO_USAGE, costMicroUsd: 100_000, turns: 1 },
    });
    expect({ ...withInterviews, consumed: without.consumed }).toStrictEqual(without);
  });

  it("add nothing to what the sessions and the looks consumed when there was none", () => {
    expect(summaryWith().consumed).toEqual({
      usage: { ...NO_USAGE, inputTokens: 7, costMicroUsd: 110_000, turns: 1 },
      sessions: 2,
    });
  });
});
