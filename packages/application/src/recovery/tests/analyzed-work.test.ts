import { NO_USAGE } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { historyOfBodies } from "../../testing/stored.ts";
import { gatherWorkFromLog } from "../analyzed-work.ts";

const usage = { ...NO_USAGE, turns: 1, costMicroUsd: 1 };
const COMMIT = "a".repeat(40);
const route = { runtime: "fake" };
const refusal = { gate: "tests", detail: "expected 2, got 3" };
const findings = [{ path: "src/a.ts", problem: "The price is lost.", evidence: "Line 3 drops it." }];

const planOf = (...titles: string[]) => titles.map((title) => ({ title, instructions: "Do it." }));
const plannedAs = (...titles: string[]) => ({
  type: "StreamPlanned",
  intent: "Sell",
  plan: planOf(...titles),
});
const run = { type: "RunStarted", step: 0, attempt: 1, route };
const ran = { step: 0, attempt: 1, usage };
const succeeded = { type: "RunSucceeded", ...ran, summary: "Done." };
const failed = { type: "RunFailed", ...ran, why: "It is hard." };
const postponed = { type: "RunPostponed", ...ran, runtime: "fake", until: 50, why: "Out of quota." };
const givingPlace = { type: "StreamGivingPlace", step: 0, attempt: 1 };
const gavePlace = { type: "PlaceGiven", ...ran, agentBegan: true };
const withoutTurn = { type: "RunWithoutTurn", ...ran, usage: NO_USAGE, why: "No key." };
const granted = {
  type: "StepRetryGranted",
  step: 0,
  attempt: 2,
  feedback: { kind: "run_failed", why: "It is hard." },
};
const refused = { type: "GatesFailed", purpose: "step", ...refusal };
const grantedForRefusal = { ...granted, feedback: { kind: "gate_failed", ...refusal } };
const passed = { type: "GatesPassed", purpose: "step" };
const sealed = { type: "StepSealed", step: 0, commit: COMMIT };
const parkedFor = (reason: string) => ({ type: "StreamParked", reason, detail: "It stopped." });
const resumed = { type: "StreamResumed" };
const stopping = { type: "StreamStopping", why: "Wait." };
const stopped = { type: "WorkStopped", usage };
const assessed = {
  type: "ChangeAssessed",
  head: COMMIT,
  tier: "T1",
  because: "small",
  files: 1,
  lines: 2,
};
const reviewed = { ...assessed, reviewer: route };
const rejected = { type: "ReviewRejected", round: 1, findings, usage };
const grantedForReview = { ...granted, attempt: 1, feedback: { kind: "review_rejected", findings } };
const grantedForConflict = { ...granted, feedback: { kind: "conflict" } };
const rebased = { type: "StreamRebased", head: COMMIT };
const brokenOnTop = { type: "GatesFailed", purpose: "integration", ...refusal };
const grantedForBroken = { ...granted, feedback: { kind: "broken_after_rebase", ...refusal } };
const allDone = [run, succeeded, passed, sealed];

function workAfter(planned: object, ...bodies: unknown[]) {
  const history = historyOfBodies(
    "stream-1",
    [planned, ...bodies].map((body, index): [number, unknown] => [index + 1, body]),
  );
  return gatherWorkFromLog(history, new Map());
}

const afterOf = (...bodies: unknown[]) => workAfter(plannedAs("One", "Two"), ...bodies);
const afterChangeOf = (...bodies: unknown[]) => workAfter(plannedAs("One"), ...allDone, ...bodies);

describe("the step that the work is at", () => {
  it.each([
    ["before any run", [], false],
    ["after a run that failed", [run, failed, granted], true],
    ["after a run that had no turn", [run, withoutTurn], true],
    ["once the step before it was sealed", allDone, false],
    [
      "once it was planned again",
      [
        run,
        failed,
        { type: "ReplanningStarted", step: 0, feedback: granted.feedback, route },
        { type: "StreamReplanned", step: 0, steps: planOf("Half"), assumptions: [], usage },
      ],
      false,
    ],
  ])("%s is told as started: %s", (_when, bodies, isStarted) => {
    expect(afterOf(...bodies).isStepStarted).toBe(isStarted);
  });
});

describe("the work of the last run", () => {
  const withNoTurn = { usage: NO_USAGE };
  const calledInvalid = { ...failed, type: "RequestCalledInvalid", work: "run" };
  it.each([
    ["before any run", [], false],
    ["after one that failed", [run, failed, granted], true],
    ["after one whose work a check refused", [run, succeeded, refused, grantedForRefusal], true],
    [
      "after one that said the rest is out of reach",
      [run, { ...failed, type: "RunOutOfReach" }, parkedFor("out_of_reach"), resumed],
      true,
    ],
    [
      "after one that was stopped by a fault outside",
      [run, { ...failed, type: "RunBlockedOutside" }, parkedFor("blocked_outside"), resumed],
      true,
    ],
    ["after one that was put off halfway", [run, postponed], true],
    ["after one that was put off before its first turn", [run, { ...postponed, ...withNoTurn }], false],
    ["after one that gave its place halfway", [run, givingPlace, gavePlace], true],
    [
      "after one that gave its place before its agent began",
      [run, givingPlace, { ...gavePlace, agentBegan: false }],
      false,
    ],
    ["after one whose request was called invalid halfway", [run, calledInvalid], true],
    [
      "after one whose request was called invalid before its first turn",
      [run, { ...calledInvalid, ...withNoTurn }],
      false,
    ],
    ["after one that had no turn", [run, withoutTurn], false],
    ["after one that was cancelled halfway", [run, stopping, stopped, parkedFor("cancelled"), resumed], true],
    [
      "after one that was cancelled before its first turn",
      [run, stopping, { ...stopped, ...withNoTurn }, parkedFor("cancelled"), resumed],
      false,
    ],
    ["once it was committed", allDone, false],
    [
      "once a run that starts the step again put it aside and had no turn",
      [run, failed, { ...granted, clean: true }, run, withoutTurn],
      false,
    ],
    [
      "after a run that started the step again, put what was there aside and then failed",
      [run, failed, { ...granted, clean: true }, run, failed, granted],
      true,
    ],
    ["when a run that goes on from it had no turn", [run, failed, granted, run, withoutTurn], true],
  ])("%s is told as in the folder: %s", (_when, bodies, isInFolder) => {
    expect(afterOf(...bodies).isWorkInFolder).toBe(isInFolder);
  });

  it("is not in the folder after a review, also when that was stopped halfway once", () => {
    const review = [reviewed, stopping, stopped, parkedFor("cancelled"), resumed, rejected, grantedForReview];
    expect(afterChangeOf(...review).isWorkInFolder).toBe(false);
  });
});

describe("the last refusal of a check", () => {
  it.each([
    ["stands after it", [run, succeeded, refused, grantedForRefusal], refusal],
    [
      "stands also when the next run failed by itself",
      [run, succeeded, refused, grantedForRefusal, run, failed, granted],
      refusal,
    ],
    [
      "stands no more once the work passed",
      [run, succeeded, refused, grantedForRefusal, ...allDone],
      undefined,
    ],
    [
      "stands no more against a new plan",
      [
        run,
        succeeded,
        refused,
        { type: "ReplanningStarted", step: 0, feedback: grantedForRefusal.feedback, route },
        { type: "StreamReplanned", step: 0, steps: planOf("Half"), assumptions: [], usage },
      ],
      undefined,
    ],
  ])("%s", (_when, bodies, stands) => {
    expect(afterOf(...bodies).refusal).toEqual(stands);
  });

  it("is told whole once, apart from its round, and an earlier one in its round", () => {
    const again = [run, succeeded, refused, grantedForRefusal];
    const rounds = afterOf(...again, ...again).rounds.map(({ lines }) => lines.at(-1));
    expect(rounds).toEqual([
      "The check tests refused the work. The end of what it printed:\nexpected 2, got 3",
      "The check tests refused the work. What it printed is told below, with what is left.",
    ]);
  });
});

describe("why a committed change is repaired", () => {
  const review = { kind: "review_rejected", findings };
  const broken = { kind: "broken_after_rebase", ...refusal };
  it.each([
    ["the findings of its review", [reviewed, rejected, grantedForReview], review, undefined],
    [
      "the same after a repair that a check refused",
      [reviewed, rejected, grantedForReview, run, succeeded, refused, grantedForRefusal],
      review,
      refusal,
    ],
    ["the trunk that took the same lines", [assessed, grantedForConflict], { kind: "conflict" }, undefined],
    [
      "the same when the stream was parked for it and taken up again",
      [assessed, parkedFor("attempts_exhausted"), resumed],
      { kind: "conflict" },
      undefined,
    ],
    [
      "the check that refused it on top of the trunk",
      [assessed, rebased, brokenOnTop, grantedForBroken],
      broken,
      undefined,
    ],
  ])("is %s", (_what, bodies, why, stands) => {
    const { repairedFor, refusal: standing } = afterChangeOf(...bodies);
    expect(repairedFor).toEqual(why);
    expect(standing).toEqual(stands);
  });

  it("is told whole once, apart from the round that found it, and an earlier review in its round", () => {
    const reviewedTwice = [
      reviewed,
      rejected,
      grantedForReview,
      ...allDone,
      reviewed,
      rejected,
      grantedForReview,
    ];
    const reviews = afterChangeOf(...reviewedTwice).rounds.filter(({ title }) =>
      title.startsWith("A review"),
    );
    expect(reviews.map(({ lines }) => lines)).toEqual([
      ["At a cost of $0.00, it found 1 problem:\n- src/a.ts: The price is lost."],
      ["At a cost of $0.00, it found 1 problem, told below, with what is left."],
    ]);
    const onTop = afterChangeOf(assessed, rebased, brokenOnTop, grantedForBroken).rounds.at(-1);
    expect(onTop?.lines).toEqual([
      "The check tests refused the work. What it printed is told below, with what is left.",
    ]);
  });

  it("is told apart from its round also when a check refused the repair since", () => {
    const { rounds } = afterChangeOf(
      ...[assessed, rebased, brokenOnTop, grantedForBroken],
      ...[run, succeeded, refused, grantedForRefusal],
    );
    expect(rounds.slice(-2).map(({ lines }) => lines.at(-1))).toEqual([
      "The check tests refused the work. What it printed is told below, with what is left.",
      "The check tests refused the work. What it printed is told below, with what is left.",
    ]);
  });

  it("leaves in its round what the trunk refused before, once a clash with the trunk is why", () => {
    const { rounds } = afterChangeOf(
      ...[assessed, rebased, brokenOnTop, grantedForBroken, ...allDone],
      ...[assessed, grantedForConflict],
    );
    expect(rounds.find(({ title }) => title.startsWith("The committed"))?.lines).toEqual([
      "The check tests refused the work. The end of what it printed:\nexpected 2, got 3",
    ]);
  });

  it("leaves in their rounds an earlier review, once the trunk is why, and an earlier refusal on the trunk, once a review is", () => {
    const trunkIsWhy = afterChangeOf(
      reviewed,
      rejected,
      grantedForReview,
      ...allDone,
      assessed,
      grantedForConflict,
    );
    expect(trunkIsWhy.rounds.flatMap(({ lines }) => lines).join("\n")).not.toContain("told below");
    const reviewIsWhy = afterChangeOf(
      assessed,
      rebased,
      brokenOnTop,
      grantedForBroken,
      ...allDone,
      reviewed,
      rejected,
      grantedForReview,
    );
    expect(reviewIsWhy.rounds.find(({ title }) => title.startsWith("The committed"))?.lines).toEqual([
      "The check tests refused the work. The end of what it printed:\nexpected 2, got 3",
    ]);
  });

  it("is nothing while a step is left, also of a change that was planned again for its review", () => {
    const { repairedFor, plan } = afterChangeOf(
      reviewed,
      rejected,
      { type: "ReplanningStarted", step: 0, feedback: grantedForReview.feedback, route },
      { type: "StreamReplanned", step: 0, steps: planOf("Half", "Rest"), assumptions: [], usage },
    );
    expect(repairedFor).toBeUndefined();
    expect(plan.map(({ title }) => title)).toEqual(["Half", "Rest"]);
  });
});

it("cannot be told of a log in which no analyst was asked", () => {
  expect(() => gatherWorkFromLog([], new Map())).toThrow("The log of the stream holds no ask of an analyst.");
});
