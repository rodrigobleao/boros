import { EffectIdSchema, InstantSchema, NO_USAGE, StreamIdSchema } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { evidenceOf } from "./evidence.ts";
import {
  changedNothing,
  historyUpToMerge,
  sessionsInPlace,
  stateOf,
  wasLastAssessedChangeReviewed,
} from "./history.ts";
import { labelOf, placesOf } from "./label.ts";
import { noticeOf } from "./notice.ts";
import type { StoredEvent } from "./ports.ts";
import { reportOf } from "./report.ts";
import { summaryOf } from "./summary.ts";
import { TEST_PROJECT } from "./testing/fakes.ts";
import { historyOfBodies, passed, planned } from "./testing/stored.ts";

const id = StreamIdSchema.parse("stream-1");
const head = "a".repeat(40);
const route = { runtime: "third-family" };
const usage = { ...NO_USAGE, inputTokens: 100, costMicroUsd: 5_000 };
const usageOfReading = { ...NO_USAGE, inputTokens: 7_000, costMicroUsd: 90_000 };
const quota = { runtime: "third-family", until: 60, why: "out of quota" };

const upToTrunk = [
  [1, planned()],
  [2, { type: "RunStarted", step: 0, attempt: 1, route: { runtime: "fake" } }],
  [3, { type: "RunSucceeded", step: 0, attempt: 1, usage, summary: "Done." }],
  [4, { type: "GatesPassed", purpose: "step" }],
  [5, { type: "StepSealed", step: 0, commit: head }],
  [
    6,
    {
      type: "ChangeAssessed",
      head,
      tier: "T0",
      because: "Nothing.",
      files: 0,
      lines: 0,
      reviewer: { runtime: "fake", model: "own" },
    },
  ],
  [
    7,
    {
      type: "ReviewPostponed",
      round: 1,
      ...quota,
      runtime: "fake",
      movesTo: { route: { runtime: "fake", model: "other" }, standsInFor: { runtime: "fake", model: "own" } },
      usage: NO_USAGE,
    },
  ],
  [8, { ...passed, usage }],
  [9, { type: "ChangeRecorded", record: { address: "https://forge.test/shop/pull/7", number: 7 } }],
] as const;
const merge = [10, { type: "StreamMerged", commit: head }] as const;

const readOnce = historyOfBodies("stream-1", [...upToTrunk, merge]);
const readAgain = historyOfBodies("stream-1", [
  ...upToTrunk,
  [10, { type: "SecondReadingAsked", head, tier: "T0", route }],
  merge,
  [50, { type: "SecondReadingPostponed", ...quota, usage: NO_USAGE }],
  [90, { type: "SecondReadingRecorded", verdict: { kind: "no_defect_found" }, usage: usageOfReading }],
]);

const readingOf = (history: readonly StoredEvent[]) => ({
  id,
  history,
  state: stateOf(history),
  sessions: 0,
  usage: NO_USAGE,
  createdAt: InstantSchema.parse(1),
  updatedAt: InstantSchema.parse(90),
});

const pending = {
  id: EffectIdSchema.parse("effect-1"),
  stream: id,
  origin: { organization: TEST_PROJECT.organization, project: TEST_PROJECT.id },
  effect: { kind: "Announce", ending: "merged" },
} as const;

describe("a merged stream whose change was read again", () => {
  it("is announced with the words, the sessions, the cost and the instant of its merge", () => {
    const notice = noticeOf(pending, readAgain);
    expect(notice).toEqual(noticeOf(pending, readOnce));
    expect(notice).toMatchObject({ sessions: 3, usage: { costMicroUsd: 10_000 }, at: 10 });
  });

  it("weighs in the report what it took to merge, and what its reading consumed only in all that was consumed", () => {
    const { usage: consumedOnce, byPolicyHash: _, byBorosCommit: __, ...once } = reportOf([readOnce]);
    const { usage: consumedAgain, byPolicyHash, byBorosCommit, ...again } = reportOf([readAgain]);
    const { looks: _looks, ...ofStreams } = once;
    expect(again).toEqual(once);
    expect(byPolicyHash).toEqual([{ ...ofStreams, usage: consumedAgain }]);
    expect(byBorosCommit).toEqual([{ ...ofStreams, usage: consumedAgain }]);
    expect(again).toMatchObject({ merged: 1, open: 0, msToMerge: 9, costMicroUsdPerMerged: 10_000 });
    expect(again).toMatchObject({ sessionsPerMerged: 3, sessionsOnOtherRoute: 1 });
    expect(consumedAgain.costMicroUsd - consumedOnce.costMicroUsd).toBe(usageOfReading.costMicroUsd);
  });

  it("is told once in the summary, at its merge, as a change of no file, with its reading in what was consumed", () => {
    const [since, untilEnd] = [InstantSchema.parse(0), InstantSchema.parse(100)];
    const { consumed: consumedOnce, secondReadings: none, ...once } = summaryOf([readOnce], since, untilEnd);
    const { consumed: consumedAgain, secondReadings, ...again } = summaryOf([readAgain], since, untilEnd);
    expect(none).toEqual([]);
    expect(secondReadings).toMatchObject([{ stream: id, verdict: { kind: "no_defect_found" }, at: 90 }]);
    expect(again).toEqual(once);
    expect(again.merged).toEqual([
      {
        stream: id,
        intent: "Sell books",
        commit: head,
        changedNothing: true,
        trunk: { kind: "unread" },
        at: 10,
      },
    ]);
    expect(consumedAgain.sessions).toBe(consumedOnce.sessions + 2);
    expect(consumedAgain.usage.costMicroUsd).toBe(100_000);
  });

  it("keeps its label, its places, its state and what is read of its history", () => {
    const [once, again] = [readingOf(readOnce), readingOf(readAgain)];
    expect(again.state).toStrictEqual(once.state);
    expect(labelOf(again)).toEqual(labelOf(once));
    expect(placesOf(again)).toEqual(placesOf(once));
    expect(placesOf(again).record?.number).toBe(7);
    expect(changedNothing(readAgain)).toBe(true);
    expect(sessionsInPlace(readAgain)).toBe(sessionsInPlace(readOnce));
  });

  it("is measured for the proposer as the work that it was up to the trunk", () => {
    const at = InstantSchema.parse(100);
    expect(evidenceOf(TEST_PROJECT.id, [readAgain], at)).toEqual(evidenceOf(TEST_PROJECT.id, [readOnce], at));
  });

  it("has its history up to the merge, and any other stream has all of it", () => {
    expect(historyUpToMerge(readAgain).at(-1)?.body.type).toBe("StreamMerged");
    const fromMerge = readAgain.slice(readOnce.length);
    expect(historyUpToMerge(fromMerge)).toEqual(fromMerge.slice(0, 1));
    const working = readAgain.slice(0, 5);
    expect(historyUpToMerge(working)).toEqual(working);
  });
});

describe("whether a review passed the change that a second reading reads", () => {
  const assessed = upToTrunk[5][1];
  const review = { ...passed, usage };

  it.each([
    ["yes, when a review passed it after it was last assessed", [assessed, assessed, review], true],
    ["no, when only an earlier state of it was passed", [assessed, review, assessed], false],
    ["no, when it was never assessed", [planned()], false],
  ])("is %s", (_what, bodies, expected) => {
    const history = historyOfBodies(
      "stream-1",
      bodies.map((body, index) => [index + 1, body] as const),
    );
    expect(wasLastAssessedChangeReviewed(history)).toBe(expected);
  });
});
