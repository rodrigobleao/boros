import { addUsage, InstantSchema, NO_USAGE, StreamIdSchema } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { runUntilIdle } from "../../service/run.ts";
import { testApplication } from "../../testing/fakes.ts";
import { historyOf, oneStep, plan } from "../../testing/requests.ts";
import { failed, historyOfBodies, lookAt, planned } from "../../testing/stored.ts";
import { reportOf, type WorkReport, WorkReportSchema } from "../report.ts";

/** What a session of a stream consumed. */
const SESSION = {
  inputTokens: 1_000,
  cacheWriteTokens: 0,
  cacheReadTokens: 0,
  outputTokens: 1_000,
  costMicroUsd: 100_000,
  durationMs: 60_000,
  turns: 2,
};

/** What a look consumed. */
const LOOKED = {
  inputTokens: 300,
  cacheWriteTokens: 0,
  cacheReadTokens: 0,
  outputTokens: 200,
  costMicroUsd: 40_000,
  durationMs: 20_000,
  turns: 1,
};

const at = (ms: number) => InstantSchema.parse(ms);

/** Two streams, one before the instant 5,000 and one after it, each with one session. */
const histories = [
  historyOfBodies("books", [
    [1_000, planned()],
    [2_000, { ...failed, usage: SESSION }],
  ]),
  historyOfBodies("maps", [
    [6_000, planned()],
    [7_000, { ...failed, usage: SESSION }],
  ]),
];

/** A look before the instant 5,000, one at it that asked for nothing, and one after it that opened a stream. */
const looks = [
  lookAt("propose-early", 3_000, LOOKED, ["improve-early"]),
  lookAt("propose-quiet", 5_000, LOOKED),
  lookAt("propose-busy", 8_000, LOOKED, ["improve-tests", "improve-lint"]),
];

describe("the looks in the report of a project", () => {
  it("counts every look, the ones that asked for work, and what they consumed, when the report has no start", () => {
    const report = reportOf(histories, undefined, 0, looks);
    expect(report.looks).toEqual({
      runs: 3,
      askedForWork: 2,
      usage: {
        ...LOOKED,
        inputTokens: 900,
        outputTokens: 600,
        costMicroUsd: 120_000,
        durationMs: 60_000,
        turns: 3,
      },
    });
  });

  it("counts the looks recorded at the start or after it, and leaves out the ones before", () => {
    const report = reportOf(histories, at(5_000), 0, looks);
    expect(report.streams).toBe(1);
    expect(report.looks).toEqual({ runs: 2, askedForWork: 1, usage: addUsage(LOOKED, LOOKED) });
  });

  it("spends in the period what its streams and its looks consumed together", () => {
    expect(reportOf(histories, undefined, 0, looks).usage).toEqual(
      [SESSION, SESSION, LOOKED, LOOKED, LOOKED].reduce(addUsage, NO_USAGE),
    );
    expect(reportOf(histories, at(5_000), 0, looks).usage).toEqual(
      [SESSION, LOOKED, LOOKED].reduce(addUsage, NO_USAGE),
    );
  });

  it("leaves the medians of the merged streams as the streams make them", async () => {
    const app = testApplication({});
    await plan(app, StreamIdSchema.parse("good"), oneStep);
    await runUntilIdle(app);
    const merged = [await historyOf(app, StreamIdSchema.parse("good"))];
    const medians = ({
      sessionsPerMerged,
      tokensPerMerged,
      costMicroUsdPerMerged,
      msToMerge,
    }: WorkReport) => ({
      sessionsPerMerged,
      tokensPerMerged,
      costMicroUsdPerMerged,
      msToMerge,
    });
    const without = reportOf(merged);
    expect(without.merged).toBe(1);
    expect(medians(reportOf(merged, undefined, 0, looks))).toEqual(medians(without));
  });

  it("counts no look, at zero, when there was none, and spends what the streams consumed", () => {
    const report = reportOf(histories);
    expect(report.looks).toEqual({ runs: 0, askedForWork: 0, usage: NO_USAGE });
    expect(report.usage).toEqual(addUsage(SESSION, SESSION));
    // The report is a document that the API answers: its schema reads back all of what it says.
    expect(WorkReportSchema.parse(JSON.parse(JSON.stringify(report))).looks).toEqual(report.looks);
  });
});
