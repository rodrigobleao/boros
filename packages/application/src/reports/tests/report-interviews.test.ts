import { CommitIdSchema, InstantSchema, NO_USAGE, PolicyHashSchema } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { runUntilIdle } from "../../service/run.ts";
import { testApplication } from "../../testing/fakes.ts";
import { interviewNamed, interviewRunEntry } from "../../testing/kept-interviews.ts";
import { historyOf, oneStep, plan, stream } from "../../testing/requests.ts";
import { failed, historyOfBodies, lookAt, planned } from "../../testing/stored.ts";
import { reportOf } from "../report.ts";

const at = (ms: number) => InstantSchema.parse(ms);
const START = at(5_000);

const histories = [
  historyOfBodies("books", [
    [6_000, planned()],
    [7_000, { ...failed, usage: { ...NO_USAGE, inputTokens: 7, costMicroUsd: 1_000 } }],
  ]),
];
const looks = [lookAt("propose-1", 6_000, { ...NO_USAGE, costMicroUsd: 10_000, turns: 1 })];

const justBeforeStart = interviewRunEntry("interview-orders-1", { keptAt: at(4_999), costMicroUsd: 1 });
const atStart = interviewRunEntry("interview-orders-2", { keptAt: START, costMicroUsd: 10 });
const afterStart = interviewRunEntry("interview-refunds-1", {
  interview: interviewNamed("refunds"),
  keptAt: at(9_000),
  costMicroUsd: 100,
});
const runsOfInterviews = [justBeforeStart, atStart, afterStart];

async function historyOfMergedStream() {
  const startConditions = {
    policyHash: PolicyHashSchema.parse("0123456789abcdef"),
    borosCommit: CommitIdSchema.parse("a".repeat(40)),
  };
  const app = testApplication({ startConditions });
  await plan(app, stream, oneStep);
  await runUntilIdle(app);
  return historyOf(app, stream);
}

describe("the runs of interviews in the report of a project", () => {
  it("are all in the total when the report has no start, beside the streams and the looks", () => {
    expect(reportOf(histories, undefined, 0, looks, runsOfInterviews).usage).toEqual({
      inputTokens: 3_007,
      cacheWriteTokens: 600,
      cacheReadTokens: 9_000,
      outputTokens: 1_200,
      costMicroUsd: 11_111,
      durationMs: 27_000,
      turns: 16,
    });
  });

  it("are in the total from the one kept exactly at the start on, and not the one kept just before", () => {
    expect(reportOf(histories, START, 0, looks, runsOfInterviews).usage).toEqual({
      inputTokens: 2_007,
      cacheWriteTokens: 400,
      cacheReadTokens: 6_000,
      outputTokens: 800,
      costMicroUsd: 11_110,
      durationMs: 18_000,
      turns: 11,
    });
  });

  it("change the total alone: no look, no median, no count of streams and no group", async () => {
    const merged = [await historyOfMergedStream()];
    const without = reportOf(merged, undefined, 1, looks);
    expect(without).toMatchObject({
      merged: 1,
      sessionsPerMerged: expect.any(Number),
      tokensPerMerged: expect.any(Number),
      costMicroUsdPerMerged: expect.any(Number),
      msToMerge: expect.any(Number),
      looks: { runs: 1, askedForWork: 0, usage: { costMicroUsd: 10_000 } },
      byPolicyHash: [{ policyHash: "0123456789abcdef", streams: 1 }],
      byBorosCommit: [{ borosCommit: "a".repeat(40), streams: 1 }],
      byFirstPlanSize: [{ firstPlanSteps: "one", streams: 1 }, { streams: 0 }, { streams: 0 }],
    });
    const withInterviews = reportOf(merged, undefined, 1, looks, runsOfInterviews);
    expect(withInterviews.usage.costMicroUsd).toBe(without.usage.costMicroUsd + 111);
    expect({ ...withInterviews, usage: without.usage }).toStrictEqual(without);
  });

  it("add nothing to the total of the streams and the looks when there was none", () => {
    expect(reportOf(histories, undefined, 0, looks).usage).toEqual({
      ...NO_USAGE,
      inputTokens: 7,
      costMicroUsd: 11_000,
      turns: 1,
    });
  });
});
