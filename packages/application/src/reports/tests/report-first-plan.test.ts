import { InstantSchema, NO_USAGE } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import type { StoredEvent } from "../../ports.ts";
import {
  failed,
  historyOfBodies,
  lookAt,
  opened,
  parked,
  passed,
  planned,
  refused,
  rejected,
} from "../../testing/stored.ts";
import { reportOf, WorkReportSchema } from "../report.ts";

const ROUTE = { runtime: "fake", model: "the-writer" };
const COMMIT = "a".repeat(40);
const POLICY = "0123456789abcdef";
const OTHER_POLICY = "fedcba9876543210";

const streamFrom = (firstMs: number, name: string, ...bodies: readonly unknown[]) =>
  historyOfBodies(
    name,
    bodies.map((body, index) => [firstMs + 1_000 * index, body] as const),
  );
const streamOfBodies = (name: string, ...bodies: readonly unknown[]) => streamFrom(1_000, name, ...bodies);

const stepsNamed = (...titles: readonly string[]) =>
  titles.map((title) => ({ title, instructions: "Write it." }));
const plannedAs = (...titles: readonly string[]) => ({ ...planned(), plan: stepsNamed(...titles) });
const plannedAgainAs = (...titles: readonly string[]) => [
  { type: "RunStarted", step: 0, attempt: 1, route: ROUTE },
  failed,
  { type: "ReplanningStarted", step: 0, feedback: { kind: "run_failed", why: "It gave up." }, route: ROUTE },
  { type: "StreamReplanned", step: 0, steps: stepsNamed(...titles), assumptions: [], usage: NO_USAGE },
];

const CONSUMED = { ...NO_USAGE, costMicroUsd: 10_000 };
const runOfStep = (step: number) => [
  { type: "RunStarted", step, attempt: 1, route: ROUTE, policyHash: POLICY },
  { type: "RunSucceeded", step, attempt: 1, usage: CONSUMED, summary: "It is there." },
];
const stepDone = (step: number) => [
  ...runOfStep(step),
  { type: "GatesPassed", purpose: "step" },
  { type: "StepSealed", step, commit: COMMIT },
];
const assessed = (policyHash = POLICY) => ({
  type: "ChangeAssessed",
  head: COMMIT,
  tier: "T1",
  because: "It is T1.",
  files: 1,
  lines: 4,
  reviewer: ROUTE,
  policyHash,
});
const assessedForNoReview = { ...assessed(), reviewer: undefined };
const retryAfter = (feedback: object, step = 0) => ({ type: "StepRetryGranted", step, attempt: 2, feedback });
const merged = { type: "StreamMerged", commit: COMMIT };
const planningStarted = { type: "PlanningStarted", route: ROUTE };
const planningFailed = { type: "PlanningFailed", why: "It gave no plan.", usage: NO_USAGE };

const streamsOfEachSize = (histories: readonly (readonly StoredEvent[])[], since?: number) =>
  reportOf(histories, since === undefined ? undefined : InstantSchema.parse(since)).byFirstPlanSize.map(
    ({ firstPlanSteps, streams }) => [firstPlanSteps, streams],
  );

describe("the groups of streams by the size of their first plan", () => {
  it.each([
    { titles: ["a"], streams: [1, 0, 0] },
    { titles: ["a", "b"], streams: [0, 1, 0] },
    { titles: ["a", "b", "c"], streams: [0, 0, 1] },
    { titles: ["a", "b", "c", "d"], streams: [0, 0, 1] },
  ])("hold a stream planned as the steps $titles in one group alone", ({ titles, streams }) => {
    const { byFirstPlanSize } = reportOf([streamOfBodies("books", plannedAs(...titles))]);
    expect(byFirstPlanSize.map((group) => group.streams)).toEqual(streams);
  });

  it("come from the smallest plan to the largest, whatever the order of the streams", () => {
    const histories = [
      streamOfBodies("four", plannedAs("a", "b", "c", "d")),
      streamOfBodies("two", plannedAs("a", "b")),
      streamOfBodies("three", plannedAs("a", "b", "c")),
      streamOfBodies("one", plannedAs("a")),
    ];
    const expected = [
      ["one", 1],
      ["two", 1],
      ["three_or_more", 2],
    ];
    expect(streamsOfEachSize(histories)).toEqual(expected);
    expect(streamsOfEachSize(histories.toReversed())).toEqual(expected);
  });

  it("keep a stream that was planned again in the group of its first plan, with more steps or with fewer", () => {
    const grown = streamOfBodies("grown", plannedAs("a"), ...plannedAgainAs("b", "c", "d"));
    const shrunk = streamOfBodies("shrunk", plannedAs("a", "b", "c"), ...plannedAgainAs("d"));
    expect(reportOf([grown]).byFirstPlanSize).toMatchObject([
      { firstPlanSteps: "one", streams: 1, ladder: { replan: { reached: 1 } } },
      { firstPlanSteps: "two", streams: 0, ladder: { replan: { reached: 0 } } },
      { firstPlanSteps: "three_or_more", streams: 0, ladder: { replan: { reached: 0 } } },
    ]);
    expect(reportOf([shrunk]).byFirstPlanSize).toMatchObject([
      { firstPlanSteps: "one", streams: 0, ladder: { replan: { reached: 0 } } },
      { firstPlanSteps: "two", streams: 0, ladder: { replan: { reached: 0 } } },
      { firstPlanSteps: "three_or_more", streams: 1, ladder: { replan: { reached: 1 } } },
    ]);
  });

  it("add up to the streams of the period that have a plan, and not to those that boros set out to plan", () => {
    const histories = [
      streamFrom(1_000, "early", plannedAs("a")),
      streamFrom(50_000, "asked", opened),
      streamFrom(
        50_000,
        "unplanned",
        opened,
        planningStarted,
        planningFailed,
        parked("No.", "planning_failed"),
      ),
      streamFrom(50_000, "by-boros", opened, planningStarted, plannedAs("a", "b")),
      streamFrom(50_000, "brought", plannedAs("a")),
      streamFrom(50_000, "brought-more", plannedAs("a", "b", "c")),
    ];
    expect(streamsOfEachSize(histories, 50_000)).toEqual([
      ["one", 1],
      ["two", 1],
      ["three_or_more", 1],
    ]);
    expect(reportOf(histories, InstantSchema.parse(50_000))).toMatchObject({ streams: 5, planned: 2 });
    expect(streamsOfEachSize(histories)).toEqual([
      ["one", 2],
      ["two", 1],
      ["three_or_more", 1],
    ]);
  });
});

describe("the counts of a group by the size of the first plan", () => {
  const small = [
    streamOfBodies("smooth", plannedAs("a"), ...stepDone(0), assessed(), passed, merged),
    streamOfBodies(
      "sent-back",
      plannedAs("a"),
      ...stepDone(0),
      assessed(OTHER_POLICY),
      rejected("src/a.ts"),
      retryAfter({ kind: "review_rejected", findings: rejected("src/a.ts").findings }),
      ...stepDone(0),
      assessed(),
      { ...passed, round: 2 },
      merged,
    ),
  ];
  const middling = [
    streamOfBodies(
      "clashed",
      plannedAs("a", "b"),
      ...stepDone(0),
      ...stepDone(1),
      assessed(),
      passed,
      retryAfter({ kind: "conflict" }, 1),
      parked("Not now.", "cancelled"),
    ),
  ];
  const large = [
    streamOfBodies(
      "refused",
      plannedAs("a", "b", "c"),
      ...runOfStep(0),
      refused("tests"),
      retryAfter({ kind: "gate_failed", gate: "tests", detail: "no" }),
    ),
    streamOfBodies(
      "again",
      plannedAs("a", "b", "c", "d"),
      ...plannedAgainAs("e"),
      ...stepDone(0),
      assessedForNoReview,
      merged,
    ),
  ];
  const CONTENDERS = 2;
  const looks = [lookAt("propose-1", 1, { ...NO_USAGE, costMicroUsd: 40_000 })];
  const report = reportOf(
    [...large, streamOfBodies("asked", opened), ...small, ...middling],
    undefined,
    CONTENDERS,
    looks,
  );

  it("are those of a report of its streams alone, with no look and no split of their own", () => {
    const countsOfStreamsAlone = (histories: readonly (readonly StoredEvent[])[]) => {
      const alone = Object.entries(reportOf(histories, undefined, CONTENDERS));
      return Object.fromEntries(alone.filter(([key]) => key !== "looks" && !key.startsWith("by")));
    };
    expect(report.byFirstPlanSize).toEqual([
      { firstPlanSteps: "one", ...countsOfStreamsAlone(small) },
      { firstPlanSteps: "two", ...countsOfStreamsAlone(middling) },
      { firstPlanSteps: "three_or_more", ...countsOfStreamsAlone(large) },
    ]);
  });

  it("hold the first review of its streams, their cost and their rework, whatever the policy of the review", () => {
    expect(report).toMatchObject({ streams: 6, merged: 3, reviewed: 3, approvedAtFirstReading: 2 });
    expect(report.byFirstPlanSize).toMatchObject([
      {
        streams: 2,
        merged: 2,
        reviewed: 2,
        approvedAtFirstReading: 1,
        costMicroUsdPerMerged: 15_000,
        usage: { costMicroUsd: 30_000 },
        rework: { mergedWithoutRetryOrNewPlan: 1, retriesGranted: 1, retriesForTrunkClash: 0 },
      },
      {
        streams: 1,
        merged: 0,
        parked: { cancelled: 1 },
        reviewed: 1,
        approvedAtFirstReading: 1,
        usage: { costMicroUsd: 20_000 },
        rework: { streamsRetriedForTrunkClash: 1, retriesForTrunkClash: 1, streamsCancelled: 1 },
      },
      {
        streams: 2,
        merged: 1,
        open: 1,
        reviewed: 0,
        approvedAtFirstReading: 0,
        costMicroUsdPerMerged: 10_000,
        rework: {
          mergedWithoutRetryOrNewPlan: 0,
          retriesGranted: 1,
          streamsRefusedByGate: [{ gate: "tests", streams: 1 }],
        },
      },
    ]);
  });

  it("are zero in each of the three groups when there was no work", () => {
    const none = { reached: 0, solved: 0 };
    const diagnosis = { asked: 0, answered: 0, finished: 0, replanned: 0 };
    const noReview = { reviews: 0, approved: 0, rejected: 0, noVerdict: 0 };
    const zero = {
      streams: 0,
      merged: 0,
      mergedChangedNothing: 0,
      open: 0,
      divided: 0,
      parked: {},
      usage: NO_USAGE,
      reviewed: 0,
      approvedAtFirstReading: 0,
      ladder: { attempts: none, diagnosis, rescue: none, contenders: [], replan: none },
      steps: 0,
      stepsAtFirstRun: 0,
      planned: 0,
      planningsFailed: 0,
      gatesAskedAgain: 0,
      gateRefusalsNotRepeated: 0,
      sessionsOnOtherRoute: 0,
      owner: { resumed: 0, authorized: 0, cancelled: 0, streams: 0 },
      mergedWithoutOwner: 0,
      reviewsByChangeRead: { whole: noReview, sinceApproval: noReview, notRecorded: 0 },
      rework: {
        mergedWithoutRetryOrNewPlan: 0,
        retriesGranted: 0,
        retriesForTrunkClash: 0,
        streamsRetriedForTrunkClash: 0,
        streamsRefusedByGate: [],
        streamsCancelled: 0,
      },
    };
    expect(reportOf([]).byFirstPlanSize).toEqual([
      { firstPlanSteps: "one", ...zero },
      { firstPlanSteps: "two", ...zero },
      { firstPlanSteps: "three_or_more", ...zero },
    ]);
  });

  it("are read back whole by the schema of the report, which takes three groups and no other number", () => {
    const answered = WorkReportSchema.parse(JSON.parse(JSON.stringify(report)));
    expect(answered.byFirstPlanSize).toEqual(report.byFirstPlanSize);
    const { byFirstPlanSize } = report;
    const canHold = (groups: readonly unknown[]) =>
      WorkReportSchema.safeParse({ ...report, byFirstPlanSize: groups }).success;
    expect(canHold(byFirstPlanSize)).toBe(true);
    expect(canHold(byFirstPlanSize.slice(1))).toBe(false);
    expect(canHold([...byFirstPlanSize, ...byFirstPlanSize.slice(2)])).toBe(false);
    expect(canHold(byFirstPlanSize.map((group) => ({ ...group, firstPlanSteps: "four" })))).toBe(false);
  });
});
