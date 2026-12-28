import { NO_USAGE } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { failed, historyOfBodies, parked, planned, refused, rejected, steps } from "../../testing/stored.ts";
import { reportOf, WorkReportSchema } from "../report.ts";

const ROUTE = { runtime: "fake", model: "the-writer" };
const COMMIT = "a".repeat(40);
const OTHER_COMMIT = "b".repeat(40);
const POLICY = "0123456789abcdef";
const OTHER_POLICY = "fedcba9876543210";

const streamOfBodies = (name: string, ...bodies: readonly unknown[]) =>
  historyOfBodies(
    name,
    bodies.map((body, index) => [1_000 * (index + 1), body] as const),
  );

const runStarted = (conditions = {}) => ({
  type: "RunStarted",
  step: 0,
  attempt: 1,
  route: ROUTE,
  ...conditions,
});
const runSucceeded = { type: "RunSucceeded", step: 0, attempt: 1, usage: NO_USAGE, summary: "It is there." };
const stepDone = [
  runStarted(),
  runSucceeded,
  { type: "GatesPassed", purpose: "step" },
  { type: "StepSealed", step: 0, commit: COMMIT },
  { type: "ChangeAssessed", head: COMMIT, tier: "T1", because: "It is T1.", files: 1, lines: 4 },
];
const merged = { type: "StreamMerged", commit: COMMIT };

const retryAfter = (feedback: object) => ({ type: "StepRetryGranted", step: 0, attempt: 2, feedback });
const clash = { kind: "conflict" };
const gateSaid = { gate: "tests", detail: "no" };
const refusedByTests = { kind: "gate_failed", ...gateSaid };
const newPlan = [
  { type: "ReplanningStarted", step: 0, feedback: { kind: "run_failed", why: "It gave up." }, route: ROUTE },
  { type: "StreamReplanned", step: 0, steps, assumptions: [], usage: NO_USAGE },
];

const mergedAtOnce = (name: string) => streamOfBodies(name, planned(), ...stepDone, merged);

const NO_REWORK = {
  mergedWithoutRetryOrNewPlan: 0,
  retriesGranted: 0,
  retriesForTrunkClash: 0,
  streamsRetriedForTrunkClash: 0,
  streamsRefusedByGate: [],
  streamsCancelled: 0,
};

describe("the streams that reached the trunk with no retry and no new plan", () => {
  it("leave out one that had a retry, one that was only planned again, and one that did not merge", () => {
    const retried = [runStarted(), runSucceeded, refused("tests"), retryAfter(refusedByTests), ...stepDone];
    const report = reportOf([
      mergedAtOnce("smooth"),
      streamOfBodies("retried", planned(), ...retried, merged),
      streamOfBodies("replanned", planned(), runStarted(), failed, ...newPlan, ...stepDone, merged),
      streamOfBodies("waiting", planned(), ...stepDone),
    ]);
    expect(report).toMatchObject({ streams: 4, merged: 3, open: 1 });
    expect(report.rework.mergedWithoutRetryOrNewPlan).toBe(1);
  });
});

describe("the retries granted for a clash with the trunk", () => {
  it("are counted each, and their stream once, among all the retries granted", () => {
    const report = reportOf([
      streamOfBodies(
        "clashed",
        planned(),
        ...stepDone,
        retryAfter(clash),
        ...stepDone,
        retryAfter(clash),
        ...stepDone,
        merged,
      ),
      streamOfBodies("refused", planned(), runStarted(), runSucceeded, retryAfter(refusedByTests)),
      mergedAtOnce("smooth"),
    ]);
    expect(report).toMatchObject({ streams: 3, merged: 2 });
    expect(report.rework).toEqual({
      ...NO_REWORK,
      mergedWithoutRetryOrNewPlan: 1,
      retriesGranted: 3,
      retriesForTrunkClash: 2,
      streamsRetriedForTrunkClash: 1,
    });
  });

  it.each([
    ["a run that gave up", { kind: "run_failed", why: "It gave up." }],
    ["work out of its reach", { kind: "out_of_reach", why: "The branch is not its own." }],
    ["a gate that refused", refusedByTests],
    ["a review that found problems", { kind: "review_rejected", findings: rejected("src/a.ts").findings }],
    ["a trunk that moved and broke the work", { kind: "broken_after_rebase", ...gateSaid }],
  ])("are not the ones granted after %s", (_, feedback) => {
    const report = reportOf([
      streamOfBodies("other", planned(), retryAfter(feedback)),
      streamOfBodies("clashed", planned(), retryAfter(clash)),
    ]);
    expect(report.rework).toEqual({
      ...NO_REWORK,
      retriesGranted: 2,
      retriesForTrunkClash: 1,
      streamsRetriedForTrunkClash: 1,
    });
  });
});

describe("the streams that each gate refused", () => {
  it("count once for a gate, whatever the purpose, and once for each gate, the most refused first and then by name", () => {
    const report = reportOf([
      streamOfBodies("books", planned(), refused("lint"), refused("lint"), refused("lint"), refused("tests")),
      streamOfBodies("maps", planned(), { ...refused("tests"), purpose: "integration" }),
      streamOfBodies("cards", planned(), refused("build")),
      mergedAtOnce("smooth"),
    ]);
    expect(report.streams).toBe(4);
    expect(report.rework).toEqual({
      ...NO_REWORK,
      mergedWithoutRetryOrNewPlan: 1,
      streamsRefusedByGate: [
        { gate: "tests", streams: 2 },
        { gate: "build", streams: 1 },
        { gate: "lint", streams: 1 },
      ],
    });
  });

  it("do not depend on the order in which the streams come", () => {
    const books = streamOfBodies("books", planned(), refused("tests"), refused("lint"));
    const maps = streamOfBodies("maps", planned(), refused("build"));
    const inOrderOfName = [
      { gate: "build", streams: 1 },
      { gate: "lint", streams: 1 },
      { gate: "tests", streams: 1 },
    ];
    expect(reportOf([books, maps]).rework.streamsRefusedByGate).toEqual(inOrderOfName);
    expect(reportOf([maps, books]).rework.streamsRefusedByGate).toEqual(inOrderOfName);
  });

  it("are none when the gates were only asked again, or could not run", () => {
    const report = reportOf([
      streamOfBodies("doubted", planned(), runStarted(), runSucceeded, {
        ...refused("tests"),
        type: "GatesAskedAgain",
      }),
      streamOfBodies("unheard", planned(), runStarted(), runSucceeded, {
        ...refused("tests"),
        type: "GatesCouldNotRun",
      }),
    ]);
    expect(report.gatesAskedAgain).toBe(1);
    expect(report.rework).toEqual(NO_REWORK);
  });
});

describe("the streams that were cancelled", () => {
  it("count once each, also when taken up again, and leave out one parked for another reason", () => {
    const cancelled = parked("Not now.", "cancelled");
    const resumed = { type: "StreamResumed" };
    const report = reportOf([
      streamOfBodies("dropped", planned(), cancelled),
      streamOfBodies("again", planned(), cancelled, resumed, cancelled, resumed),
      streamOfBodies("stopped", planned(), parked("It gave up.")),
      mergedAtOnce("smooth"),
    ]);
    expect(report).toMatchObject({
      streams: 4,
      open: 1,
      parked: { cancelled: 1, attempts_exhausted: 1 },
      owner: { cancelled: 3 },
    });
    expect(report.rework).toEqual({ ...NO_REWORK, mergedWithoutRetryOrNewPlan: 1, streamsCancelled: 2 });
  });
});

describe("the rework of each policy and each commit of boros", () => {
  it("is counted from the streams that started under it, and from no other", () => {
    const first = runStarted({ policyHash: POLICY, borosCommit: COMMIT });
    const second = runStarted({ policyHash: OTHER_POLICY, borosCommit: OTHER_COMMIT });
    const report = reportOf([
      streamOfBodies("books", planned(), first, refused("tests"), retryAfter(refusedByTests)),
      streamOfBodies("maps", planned(), second, retryAfter(clash), parked("Not now.", "cancelled")),
      streamOfBodies("cards", planned(), second, ...stepDone.slice(1), merged),
    ]);
    const ofFirst = {
      ...NO_REWORK,
      retriesGranted: 1,
      streamsRefusedByGate: [{ gate: "tests", streams: 1 }],
    };
    const ofSecond = {
      mergedWithoutRetryOrNewPlan: 1,
      retriesGranted: 1,
      retriesForTrunkClash: 1,
      streamsRetriedForTrunkClash: 1,
      streamsRefusedByGate: [],
      streamsCancelled: 1,
    };
    expect(report.byPolicyHash.map(({ policyHash, rework }) => [policyHash, rework])).toEqual([
      [POLICY, ofFirst],
      [OTHER_POLICY, ofSecond],
    ]);
    expect(report.byBorosCommit.map(({ borosCommit, rework }) => [borosCommit, rework])).toEqual([
      [COMMIT, ofFirst],
      [OTHER_COMMIT, ofSecond],
    ]);
    expect(report.rework).toEqual({
      ...ofSecond,
      retriesGranted: 2,
      streamsRefusedByGate: ofFirst.streamsRefusedByGate,
    });
  });
});

describe("the rework of a log without any", () => {
  it("is zero for each number, with no gate, when there was no work and when the work met none of it", () => {
    expect(reportOf([]).rework).toEqual(NO_REWORK);
    expect(reportOf([streamOfBodies("books", planned(), runStarted())]).rework).toEqual(NO_REWORK);
  });
});

describe("the rework as a document that the API answers", () => {
  const report = reportOf([
    streamOfBodies("books", planned(), refused("tests"), retryAfter(clash), parked("Not now.", "cancelled")),
  ]);

  it("is read back whole by the schema of the report", () => {
    const answered = WorkReportSchema.parse(JSON.parse(JSON.stringify(report)));
    expect(answered.rework).toEqual({
      mergedWithoutRetryOrNewPlan: 0,
      retriesGranted: 1,
      retriesForTrunkClash: 1,
      streamsRetriedForTrunkClash: 1,
      streamsRefusedByGate: [{ gate: "tests", streams: 1 }],
      streamsCancelled: 1,
    });
  });

  it.each([-1, 0.5])("holds no count of %d", (wrong) => {
    const rework = { ...report.rework, streamsCancelled: wrong };
    expect(WorkReportSchema.safeParse(report).success).toBe(true);
    expect(WorkReportSchema.safeParse({ ...report, rework }).success).toBe(false);
  });
});
