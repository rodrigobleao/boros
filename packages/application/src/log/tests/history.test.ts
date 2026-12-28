import { NO_USAGE } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import {
  failed,
  historyOfBodies,
  opened,
  passed,
  planned,
  refused,
  rejected,
  rescued,
  steps,
} from "../../testing/stored.ts";
import {
  failedAttempts,
  findingsOwed,
  intentOfRequest,
  lastFindings,
  lastReviewRefusal,
  sessionsInPlace,
} from "../history.ts";
import { madeBy } from "../who-ran.ts";

const reviewFailed = {
  type: "ReviewFailed",
  round: 2,
  why: "The reviewer gave no verdict.",
  usage: NO_USAGE,
};
const reviewPostponed = {
  type: "ReviewPostponed",
  round: 2,
  runtime: "fake",
  until: 50,
  why: "The quota is spent.",
  usage: NO_USAGE,
};

/** The paths of the findings that the next review of a stream with these events is handed. */
function handed(...reviews: unknown[]): string[] {
  const history = historyOfBodies("stream-1", [
    [1, opened],
    [2, planned()],
    ...reviews.map((body, index): [number, unknown] => [index + 3, body]),
  ]);
  return lastFindings(history).map((finding) => finding.path);
}

describe("the findings that the next review of a change is handed", () => {
  it("are none when no review read the change yet", () => {
    expect(handed()).toEqual([]);
  });

  it("are those of the rejection that the next review is asked about", () => {
    expect(handed(rejected("src/a.ts"))).toEqual(["src/a.ts"]);
  });

  it("are those of the last rejection, when the change was sent back twice", () => {
    expect(handed(rejected("src/a.ts"), rejected("src/b.ts"))).toEqual(["src/b.ts"]);
  });

  it("are none when a review approved the change after it was sent back", () => {
    expect(handed(rejected("src/a.ts"), passed)).toEqual([]);
  });

  it("are those of a rejection that came after an approval", () => {
    expect(handed(rejected("src/a.ts"), passed, rejected("src/b.ts"))).toEqual(["src/b.ts"]);
  });

  it("are none after a new plan: a finding names a step that is no longer in it, and nobody read the new work", () => {
    expect(handed(rejected("src/a.ts"), replanned)).toEqual([]);
    expect(handed(rejected("src/a.ts"), replanned, rejected("src/b.ts"))).toEqual(["src/b.ts"]);
  });

  it("stay those of the rejection when a review after it failed or was put off, which settles nothing", () => {
    expect(handed(rejected("src/a.ts"), reviewFailed)).toEqual(["src/a.ts"]);
    expect(handed(rejected("src/a.ts"), reviewPostponed)).toEqual(["src/a.ts"]);
  });
});

const assessed = {
  type: "ChangeAssessed",
  head: "a".repeat(40),
  tier: "T2",
  because: "package.json is T2.",
  files: 2,
  lines: 12,
};

function owedAfter(...bodies: unknown[]): string[] {
  const history = historyOfBodies("stream-1", [
    [1, opened],
    [2, planned()],
    ...bodies.map((body, index): [number, unknown] => [index + 3, body]),
  ]);
  return findingsOwed(history).map((finding) => finding.path);
}

describe("the findings that a run of a change sent back by a review is owed", () => {
  it("are none before any review read the change", () => {
    expect(owedAfter()).toEqual([]);
    expect(owedAfter(assessed, failed, refused("tests"))).toEqual([]);
  });

  it("are those of the last rejection", () => {
    expect(owedAfter(assessed, rejected("src/a.ts"))).toEqual(["src/a.ts"]);
    expect(owedAfter(assessed, rejected("src/a.ts"), rejected("src/b.ts"))).toEqual(["src/b.ts"]);
  });

  it("stay those of the rejection after a run failed, a gate refused and a retry was granted", () => {
    const retried = { ...rescued, rescue: false };
    expect(owedAfter(assessed, rejected("src/a.ts"), failed, retried)).toEqual(["src/a.ts"]);
    expect(owedAfter(assessed, rejected("src/a.ts"), refused("tests"), rescued)).toEqual(["src/a.ts"]);
  });

  it("are none after a new plan, whose steps settle them and answer no review", () => {
    expect(owedAfter(assessed, rejected("src/a.ts"), replanned, failed)).toEqual([]);
  });

  it("are none once the change is assessed again, also when no review approved it since", () => {
    expect(owedAfter(assessed, rejected("src/a.ts"), assessed)).toEqual([]);
    expect(owedAfter(assessed, rejected("src/a.ts"), assessed, failed, rescued)).toEqual([]);
  });
});

/** Why the earlier answer was refused, as the next review of a stream with these events is told it. */
function told(...reviews: unknown[]): string | undefined {
  const history = historyOfBodies("stream-1", [
    [1, opened],
    [2, planned()],
    [3, assessed],
    ...reviews.map((body, index): [number, unknown] => [index + 4, body]),
  ]);
  return lastReviewRefusal(history);
}

describe("the reason that the next review of a change is told its earlier answer was refused", () => {
  it("is none when no review failed", () => {
    const unassessed = historyOfBodies("stream-1", [
      [1, opened],
      [2, planned()],
    ]);
    expect(lastReviewRefusal(unassessed)).toBeUndefined();
    expect(told()).toBeUndefined();
    expect(told(rejected("src/a.ts"))).toBeUndefined();
  });

  it("is the reason of the review that failed last", () => {
    expect(told(reviewFailed)).toBe("The reviewer gave no verdict.");
    expect(told({ ...reviewFailed, why: "First." }, reviewFailed)).toBe("The reviewer gave no verdict.");
  });

  it("stays when a review after it was put off, which gave no answer", () => {
    expect(told(reviewFailed, reviewPostponed)).toBe("The reviewer gave no verdict.");
  });

  it("is none when a verdict came after it", () => {
    expect(told(reviewFailed, passed)).toBeUndefined();
    expect(told(reviewFailed, rejected("src/a.ts"))).toBeUndefined();
  });

  it("is none when a new change came to be reviewed after it", () => {
    expect(told(reviewFailed, assessed)).toBeUndefined();
  });
});

const own = { runtime: "fake", model: "the-own" };
const other = { runtime: "fake", model: "the-other" };
/** What an event says of where the next ask goes: to the other route of its role, or back to its own. */
const toOther = { movesTo: { route: other, standsInFor: own } };
const back = { movesTo: { route: own } };

const started = { type: "RunStarted", step: 0, attempt: 1, route: own };
const startedInPlace = { ...started, route: other, standsInFor: own };
const succeeded = { type: "RunSucceeded", step: 0, attempt: 1, usage: NO_USAGE, summary: "Done." };
const gatesPassed = { type: "GatesPassed", purpose: "step" };
const feedback = { kind: "run_failed", why: "It gave up." };
const held = { runtime: "fake", model: "the-own", until: 50, why: "The quota is spent.", usage: NO_USAGE };
const diagnosisStarted = { type: "DiagnosisStarted", step: 0, feedback, route: own };
const diagnosisPostponed = { type: "DiagnosisPostponed", step: 0, ...held };
const diagnosed = { type: "StepDiagnosed", step: 0, cause: "c", evidence: "e", advice: "a", usage: NO_USAGE };
const replanningStarted = { type: "ReplanningStarted", step: 0, feedback, route: own };
const replanningPostponed = { type: "ReplanningPostponed", ...held };
const replanned = { type: "StreamReplanned", step: 0, steps, assumptions: [], usage: NO_USAGE };

const eventsOf = (bodies: readonly unknown[]) =>
  historyOfBodies(
    "stream-1",
    bodies.map((body, index): [number, unknown] => [index + 1, body]),
  );

describe("who a run of a step is said to be by, in its commit and to whoever diagnoses the step", () => {
  it("is its runtime and its model alone, for a run on the route of its role", () => {
    const history = eventsOf([started, failed]);
    expect(madeBy(history, 0)).toBe("fake/the-own");
    expect(failedAttempts(history, 0)).toEqual([
      { attempt: 1, by: "fake/the-own", stopped: { kind: "run_failed", why: "It gave up." } },
    ]);
  });

  it("names the held route it stood in for, for a run on the route used while its own was held", () => {
    const history = eventsOf([startedInPlace, failed]);
    const by = "fake/the-other, in place of fake/the-own, which was held";
    expect(madeBy(history, 0)).toBe(by);
    expect(failedAttempts(history, 0)).toEqual([
      { attempt: 1, by, stopped: { kind: "run_failed", why: "It gave up." } },
    ]);
  });

  it("tells of a run whose only work left was out of its reach, with what it said", () => {
    const outOfReach = { ...failed, type: "RunOutOfReach", why: "Only the merge is left." };
    expect(failedAttempts(eventsOf([started, outOfReach]), 0)).toEqual([
      { attempt: 1, by: "fake/the-own", stopped: { kind: "out_of_reach", why: "Only the merge is left." } },
    ]);
  });

  it("is of the last run of the step: a run on its own route after one that stood in names no other", () => {
    expect(madeBy(eventsOf([startedInPlace, failed, started]), 0)).toBe("fake/the-own");
  });
});

describe("the intent of the request of a stream", () => {
  it("is what its first event says, and not what a later one does", () => {
    const history = historyOfBodies("stream-1", [
      [1, { ...opened, intent: "Sell books. Refs #7" }],
      [2, { ...planned(), intent: "Sell toys." }],
    ]);
    expect(intentOfRequest(history)).toBe("Sell books. Refs #7");
  });

  it("is nothing when no event of the stream was recorded", () => {
    expect(intentOfRequest([])).toBeUndefined();
  });
});

describe("the sessions of a stream that ran on the route used while their own was held", () => {
  it.each([
    ["are none when every session ran on its own route", [started, succeeded, gatesPassed], 0],
    ["are none of the sessions that no event before them says where they started", [succeeded, passed], 0],
    ["are none when an ask was put off and waited for its own route", [assessed, reviewPostponed, passed], 0],
    [
      "count a run that started there, and nothing that is no session",
      [startedInPlace, succeeded, gatesPassed],
      1,
    ],
    ["count a run that started there and gave up", [startedInPlace, failed], 1],
    [
      "count a planning that started there, and not the run on its own route after it",
      [
        { type: "PlanningStarted", route: other, standsInFor: own },
        { ...planned(), usage: NO_USAGE },
        started,
        succeeded,
      ],
      1,
    ],
    ["do not count the diagnosis after such a run", [startedInPlace, failed, diagnosisStarted, diagnosed], 1],
    ["do not count the new plan after such a run", [startedInPlace, failed, replanningStarted, replanned], 1],
    ["do not count the review after such a run", [startedInPlace, succeeded, assessed, passed], 1],
    [
      "count a diagnosis that went there, and not the ask that its own route refused",
      [diagnosisStarted, { ...diagnosisPostponed, ...toOther }, diagnosed],
      1,
    ],
    [
      "count a new plan that went there",
      [replanningStarted, { ...replanningPostponed, ...toOther }, replanned],
      1,
    ],
    [
      "count every review asked there until a verdict",
      [assessed, { ...reviewPostponed, ...toOther }, reviewFailed, passed],
      2,
    ],
    [
      "count a review that the other route put off too, and the one asked of it again",
      [assessed, { ...reviewPostponed, ...toOther }, reviewPostponed, passed],
      2,
    ],
    [
      "do not count a review that came back to its own route",
      [assessed, { ...reviewPostponed, ...toOther }, { ...reviewPostponed, ...back }, passed],
      1,
    ],
  ])("%s", (_what, bodies, sessions) => {
    expect(sessionsInPlace(eventsOf(bodies))).toBe(sessions);
  });
});
