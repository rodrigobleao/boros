import {
  CommitIdSchema,
  NO_USAGE,
  PolicyHashSchema,
  PolicySchema,
  type StartConditions,
} from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { runUntilIdle } from "../../service/run.ts";
import { TEST_POLICY, testApplication } from "../../testing/fakes.ts";
import { historyOf, oneStep, plan, stream, twoSteps } from "../../testing/requests.ts";
import { failed, historyOfBodies, lookAt, passed, planned, rejected } from "../../testing/stored.ts";
import { reportOf, WorkReportSchema } from "../report.ts";

const REVIEWED = PolicySchema.parse({ ...TEST_POLICY, review: { fromTier: "T1", maxRounds: 2 } });

const FIRST_HASH = PolicyHashSchema.parse("0123456789abcdef");
const SECOND_HASH = PolicyHashSchema.parse("fedcba9876543210");
const FIRST_COMMIT = CommitIdSchema.parse("a".repeat(40));
const SECOND_COMMIT = CommitIdSchema.parse("b".repeat(40));

type Work = { readonly steps?: typeof oneStep; readonly rejectedAtFirst?: boolean };

async function mergedUnder(startConditions: StartConditions | undefined, work: Work = {}) {
  const app = testApplication({
    policy: REVIEWED,
    ...(startConditions === undefined ? {} : { startConditions }),
  });
  let readings = 0;
  app.world.onReview = () =>
    ++readings === 1 && work.rejectedAtFirst
      ? {
          verdict: "reject",
          findings: [{ path: "src/model.ts", problem: "It is wrong.", evidence: "The test fails." }],
        }
      : { verdict: "approve", findings: [] };
  await plan(app, stream, work.steps ?? oneStep);
  await runUntilIdle(app);
  return historyOf(app, stream);
}

const ROUTE = { runtime: "fake", model: "the-writer" };
const runStarted = (conditions = {}) => ({
  type: "RunStarted",
  step: 0,
  attempt: 1,
  route: ROUTE,
  ...conditions,
});
const changeAssessed = (conditions = {}) => ({
  type: "ChangeAssessed",
  head: FIRST_COMMIT,
  tier: "T1",
  because: "src/model.ts is T1.",
  files: 1,
  lines: 4,
  reviewer: ROUTE,
  ...conditions,
});
const reviewFailed = { type: "ReviewFailed", round: 1, usage: NO_USAGE, why: "It gave no verdict." };

const historyOfEvents = (name: string, bodies: readonly unknown[]) =>
  historyOfBodies(
    name,
    bodies.map((body, index) => [1_000 * (index + 1), body] as const),
  );

describe("the report split by policy hash", () => {
  it("gives the approval at the first reading of each policy", async () => {
    const report = reportOf([
      await mergedUnder({ policyHash: FIRST_HASH }),
      await mergedUnder({ policyHash: SECOND_HASH }, { rejectedAtFirst: true }),
      await mergedUnder({ policyHash: FIRST_HASH }),
      await mergedUnder({ policyHash: SECOND_HASH }),
    ]);
    expect(report).toMatchObject({ streams: 4, merged: 4, reviewed: 4, approvedAtFirstReading: 3 });
    expect(report.byPolicyHash).toMatchObject([
      { policyHash: "0123456789abcdef", streams: 2, merged: 2, reviewed: 2, approvedAtFirstReading: 2 },
      { policyHash: "fedcba9876543210", streams: 2, merged: 2, reviewed: 2, approvedAtFirstReading: 1 },
    ]);
  });

  it("gives the median cost per merged stream of each policy", async () => {
    const report = reportOf([
      await mergedUnder({ policyHash: FIRST_HASH }),
      await mergedUnder({ policyHash: SECOND_HASH }, { steps: twoSteps }),
      await mergedUnder({ policyHash: FIRST_HASH }),
    ]);
    expect(report.costMicroUsdPerMerged).toBe(20_000);
    expect(report.byPolicyHash).toMatchObject([
      { policyHash: "0123456789abcdef", costMicroUsdPerMerged: 20_000, sessionsPerMerged: 2, steps: 2 },
      { policyHash: "fedcba9876543210", costMicroUsdPerMerged: 30_000, sessionsPerMerged: 3, steps: 2 },
    ]);
  });

  it("counts an approval under the policy of the first reading, and the stream under the one it started with", () => {
    const report = reportOf([
      historyOfEvents("books", [
        planned(),
        runStarted({ policyHash: FIRST_HASH }),
        changeAssessed({ policyHash: FIRST_HASH }),
        reviewFailed,
        changeAssessed({ policyHash: SECOND_HASH }),
        passed,
        changeAssessed({ policyHash: FIRST_HASH }),
        rejected("src/model.ts"),
      ]),
    ]);
    expect(report).toMatchObject({ streams: 1, reviewed: 1, approvedAtFirstReading: 1 });
    expect(report.byPolicyHash).toMatchObject([
      { policyHash: "0123456789abcdef", streams: 1, reviewed: 0, approvedAtFirstReading: 0 },
      { policyHash: "fedcba9876543210", streams: 0, reviewed: 1, approvedAtFirstReading: 1 },
    ]);
  });

  it("counts a rejection under the policy of the first reading, when another policy approved the change later", () => {
    const report = reportOf([
      historyOfEvents("books", [
        planned(),
        runStarted({ policyHash: FIRST_HASH }),
        changeAssessed({ policyHash: FIRST_HASH }),
        rejected("src/model.ts"),
        changeAssessed({ policyHash: SECOND_HASH }),
        passed,
      ]),
    ]);
    expect(report.byPolicyHash).toMatchObject([
      { policyHash: "0123456789abcdef", streams: 1, reviewed: 1, approvedAtFirstReading: 0 },
    ]);
  });

  it("has no entry for the policy of a review that gave no verdict", () => {
    const report = reportOf([
      historyOfEvents("books", [
        planned(),
        runStarted({ policyHash: FIRST_HASH }),
        changeAssessed({ policyHash: SECOND_HASH }),
        reviewFailed,
      ]),
    ]);
    expect(report.byPolicyHash).toMatchObject([{ policyHash: "0123456789abcdef", streams: 1, reviewed: 0 }]);
  });

  it.each([
    ["a planning", { type: "PlanningStarted", route: ROUTE }],
    ["a run", runStarted()],
    [
      "a diagnosis",
      {
        type: "DiagnosisStarted",
        step: 0,
        feedback: { kind: "gate_failed", gate: "tests", detail: "no" },
        route: ROUTE,
      },
    ],
    ["a review", changeAssessed()],
  ])("counts a stream under the first start that says a policy, when it is %s", (_, start) => {
    const report = reportOf([
      historyOfEvents("books", [
        planned(),
        runStarted(),
        { ...start, policyHash: FIRST_HASH, borosCommit: FIRST_COMMIT },
        runStarted({ policyHash: SECOND_HASH, borosCommit: SECOND_COMMIT }),
      ]),
    ]);
    expect(report.byPolicyHash).toMatchObject([{ policyHash: "0123456789abcdef", streams: 1 }]);
    expect(report.byBorosCommit).toMatchObject([{ borosCommit: "a".repeat(40), streams: 1 }]);
  });
});

describe("the report split by commit of boros", () => {
  it("gives the approval at the first reading and the median cost of each commit, whatever the policy", async () => {
    const report = reportOf([
      await mergedUnder({ policyHash: FIRST_HASH, borosCommit: FIRST_COMMIT }),
      await mergedUnder(
        { policyHash: FIRST_HASH, borosCommit: SECOND_COMMIT },
        { steps: twoSteps, rejectedAtFirst: true },
      ),
      await mergedUnder({ policyHash: SECOND_HASH, borosCommit: FIRST_COMMIT }),
    ]);
    expect(report.byBorosCommit).toMatchObject([
      {
        borosCommit: "a".repeat(40),
        streams: 2,
        merged: 2,
        reviewed: 2,
        approvedAtFirstReading: 2,
        costMicroUsdPerMerged: 20_000,
      },
      {
        borosCommit: "b".repeat(40),
        streams: 1,
        merged: 1,
        reviewed: 1,
        approvedAtFirstReading: 0,
        costMicroUsdPerMerged: 50_000,
      },
    ]);
    expect(report.byPolicyHash.map(({ policyHash, streams }) => [policyHash, streams])).toEqual([
      ["0123456789abcdef", 2],
      ["fedcba9876543210", 1],
    ]);
  });
});

describe("the entries of the split report", () => {
  it("gather the histories without a hash or a commit in one entry that names none", async () => {
    const report = reportOf([
      await mergedUnder(undefined),
      await mergedUnder({ policyHash: FIRST_HASH, borosCommit: FIRST_COMMIT }),
      await mergedUnder(undefined, { rejectedAtFirst: true }),
    ]);
    const answered = WorkReportSchema.parse(JSON.parse(JSON.stringify(report)));
    expect(answered).toEqual(report);
    expect(answered.byPolicyHash).toMatchObject([
      { streams: 2, merged: 2, reviewed: 2, approvedAtFirstReading: 1 },
      { policyHash: "0123456789abcdef", streams: 1, merged: 1, reviewed: 1, approvedAtFirstReading: 1 },
    ]);
    expect(answered.byPolicyHash.map((entry) => "policyHash" in entry)).toEqual([false, true]);
    expect(answered.byBorosCommit).toMatchObject([
      { streams: 2, merged: 2, reviewed: 2, approvedAtFirstReading: 1 },
      { borosCommit: "a".repeat(40), streams: 1, merged: 1, reviewed: 1, approvedAtFirstReading: 1 },
    ]);
    expect(answered.byBorosCommit.map((entry) => "borosCommit" in entry)).toEqual([false, true]);
  });

  it("hold the rest of what the report counts of streams, with no look and no split of their own", async () => {
    const looks = [lookAt("propose-1", 1, { ...NO_USAGE, costMicroUsd: 40_000 })];
    const report = reportOf([await mergedUnder({ policyHash: FIRST_HASH })], undefined, 2, looks);
    const { looks: _, byPolicyHash, byBorosCommit, byFirstPlanSize, usage, ...ofStreams } = report;
    const ofStreamsAlone = { ...ofStreams, usage: { ...usage, costMicroUsd: 20_000 } };
    expect(usage.costMicroUsd).toBe(60_000);
    expect(ofStreams.ladder.contenders).toHaveLength(2);
    expect(byPolicyHash).toEqual([{ policyHash: "0123456789abcdef", ...ofStreamsAlone }]);
    expect(byBorosCommit).toEqual([ofStreamsAlone]);
    expect(byFirstPlanSize[0]).toEqual({ firstPlanSteps: "one", ...ofStreamsAlone });
  });

  it("leave out the streams that the report leaves out, and are none when there was no work", () => {
    const early = historyOfEvents("early", [planned(), runStarted({ policyHash: FIRST_HASH }), failed]);
    const late = historyOfBodies("late", [
      [9_000, planned()],
      [9_500, runStarted({ policyHash: SECOND_HASH })],
    ]);
    const since = late[0]?.meta.occurredAt;
    expect(reportOf([early, late], since).byPolicyHash).toMatchObject([
      { policyHash: "fedcba9876543210", streams: 1, open: 1 },
    ]);
    expect(reportOf([])).toMatchObject({ byPolicyHash: [], byBorosCommit: [] });
  });
});
