import { NO_USAGE } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import {
  failed,
  historyOfBodies,
  opened,
  parked,
  passed,
  planned,
  refused,
  rejected,
  rescued,
  steps,
} from "../../testing/stored.ts";
import { inPlaceAfter, sessionsInPlace } from "../history.ts";

const head = "a".repeat(40);
const joining = { head, from: "b".repeat(40), onto: "c".repeat(40) };
const why = "It gave up.";
const putOff = { runtime: "fake", until: 50, why: "The quota is spent.", usage: NO_USAGE };

const forecast = { costMicroUsd: 2, basis: "all_streams", streams: 1 };

const startedInPlace = {
  type: "RunStarted",
  step: 0,
  attempt: 1,
  route: { runtime: "fake", model: "the-other" },
  standsInFor: { runtime: "fake", model: "the-own" },
};
const succeeded = { type: "RunSucceeded", step: 0, attempt: 1, usage: NO_USAGE, summary: "Done." };

const eventsThatEndNoSession = [
  opened,
  planned(),
  { type: "StreamDivided", parts: ["books-1", "books-2"] },
  { type: "ChecksAwaited", purpose: "step" },
  { type: "ChecksSent", purpose: "step", commit: head, round: "effect-4" },
  {
    type: "ChecksToldStuck",
    purpose: "step",
    commit: head,
    round: "effect-4",
    stuckJobs: ["verify"],
    jobsWaiting: 1,
    jobsRunning: 0,
  },
  { type: "StuckChecksWentOn", purpose: "step", round: "effect-4" },
  { type: "GatesPassed", purpose: "step" },
  refused("tests"),
  { type: "GatesAskedAgain", purpose: "step", gate: "tests", detail: "no" },
  { type: "GatesCouldNotRun", purpose: "step", gate: "tests", detail: "no" },
  { type: "SetupCouldNotRun", step: 0, attempt: 1, gate: "install", detail: "no" },
  { type: "StreamGivingPlace", step: 0, attempt: 1 },
  { type: "PlaceGiven", step: 0, attempt: 1, agentBegan: false },
  { type: "ShortMendOpened", commit: head, lines: [{ path: "src/a.ts", line: 3, wrong: "`<=` for `<`" }] },
  { type: "MendWent", way: { kind: "short" } },
  rescued,
  { type: "StepSealed", step: 0, commit: head },
  { type: "ProcessesEnded", work: "gates", effect: "effect-7", count: 2 },
  { type: "WorkStartLost", work: "run", effect: "effect-7", ending: { kind: "not_known" } },
  { type: "EntryGatesAwaited" },
  { type: "OwedRoundAwaited" },
  { type: "StreamRebased", head },
  { type: "ClashJoined", ...joining, files: { count: 1, paths: ["src/a.ts"] } },
  { type: "JoiningUndone", ...joining, refusal: { kind: "clashed_again" } },
  { type: "StreamMerged", commit: head },
  { type: "ChangeRecorded", record: { address: "https://forge.test/shop/pull/7", number: 7 } },
  { type: "TrunkAskedAgain", gate: "verify", detail: "no" },
  { type: "TrunkPassed" },
  { type: "TrunkFailed", gate: "verify", detail: "no" },
  { type: "TrunkUnread", why },
  { type: "StreamStopping", why },
  parked("It gave up."),
  { type: "StreamResumed" },
  { type: "StreamAuthorized", head },
  { type: "AuthorizationHeld", head, from: "b".repeat(40) },
  { type: "AfterReplaced", replaced: "books", replacement: "books-again" },
  { type: "UrgencySaid" },
  { type: "UrgencyTakenBack" },
];

const eventsThatEndASession = [
  { type: "PlanningFailed", why, usage: NO_USAGE },
  { type: "PlanningPostponed", ...putOff },
  succeeded,
  failed,
  { type: "RunWithoutTurn", step: 0, attempt: 1, why, usage: NO_USAGE },
  { type: "RunOutOfReach", step: 0, attempt: 1, why, usage: NO_USAGE },
  { type: "RunPastLimit", step: 0, attempt: 1, why, timeWentTo: "model", usage: NO_USAGE },
  { type: "RunBlockedOutside", step: 0, attempt: 1, why, usage: NO_USAGE },
  { type: "RunPostponed", step: 0, attempt: 1, ...putOff },
  { type: "RequestCalledInvalid", work: "review", step: 0, attempt: 1, why, usage: NO_USAGE },
  { type: "StepDiagnosed", step: 0, cause: "c", evidence: "e", advice: "a", usage: NO_USAGE },
  { type: "DiagnosisFailed", step: 0, why, usage: NO_USAGE },
  { type: "StreamReplanned", step: 0, steps, assumptions: [], usage: NO_USAGE },
  { type: "ReplanningFailed", why, usage: NO_USAGE },
  passed,
  rejected("src/a.ts"),
  { type: "ReviewFailed", round: 1, why, usage: NO_USAGE },
  { type: "WorkStopped", usage: NO_USAGE },
  { type: "AnalystSaidGoOn", forecast: { ...forecast, basis: "analyst" }, why, usage: NO_USAGE },
  { type: "AnalystSaidReplan", why, usage: NO_USAGE },
  { type: "AnalystSaidEnd", why, usage: NO_USAGE },
  { type: "AnalystFailed", why, usage: NO_USAGE },
  { type: "AnalystPostponed", ...putOff },
  { type: "AnalystSaidGoOnAtLadderEnd", why, usage: NO_USAGE },
  { type: "AnalystSaidStopAtLadderEnd", why, usage: NO_USAGE },
];

const asked = {
  type: "AnalystAsked",
  spentMicroUsd: 3,
  forecast,
  route: { runtime: "fake", model: "the-own" },
};

function countSessionsInPlaceAround(event: unknown): number {
  return sessionsInPlace(
    historyOfBodies("stream-1", [
      [1, startedInPlace],
      [2, event],
      [3, succeeded],
    ]),
  );
}

const standIn = { runtime: "fake", model: "the-other" };
const askedInPlace = { ...asked, route: standIn, standsInFor: asked.route };
const movedToOther = {
  type: "AnalystPostponed",
  ...putOff,
  movesTo: { route: standIn, standsInFor: asked.route },
};
const movedBack = { type: "AnalystPostponed", ...putOff, movesTo: { route: asked.route } };
const saidGoOn = {
  type: "AnalystSaidGoOn",
  forecast: { ...forecast, basis: "analyst" },
  why,
  usage: NO_USAGE,
};
const startedOnOwn = { type: "RunStarted", step: 0, attempt: 2, route: { runtime: "fake" } };
const takenAgain = { type: "PlaceTakenAgain", work: "analysis", step: 0, attempt: 1 };

describe("the sessions of an analyst that ran in place of the own route of its role", () => {
  it.each([
    [
      "the one that started there, and not the run after it",
      [askedInPlace, saidGoOn, startedOnOwn, failed],
      1,
    ],
    ["only the one after its own route put it off", [asked, movedToOther, saidGoOn], 1],
    [
      "each one until a go on, when the other route leaves the ask there",
      [askedInPlace, { type: "AnalystPostponed", ...putOff }, saidGoOn],
      2,
    ],
    [
      "the one that took a place again there",
      [asked, { ...takenAgain, route: standIn, standsInFor: asked.route }, saidGoOn],
      1,
    ],
    [
      "none that took a place again on its own route",
      [askedInPlace, { ...takenAgain, route: asked.route }, saidGoOn],
      0,
    ],
    ["only the one before it came back to its own route", [askedInPlace, movedBack, saidGoOn], 1],
  ])("are counted: %s", (_what, bodies, sessions) => {
    const history = historyOfBodies(
      "stream-1",
      bodies.map((body, place) => [place + 1, body]),
    );
    expect(sessionsInPlace(history)).toBe(sessions);
  });
});

describe("a session that ends after an event that leaves the work on the route used while its own was held", () => {
  it.each(eventsThatEndNoSession)("is counted alone after $type", (event) => {
    expect(countSessionsInPlaceAround(event)).toBe(1);
  });

  it.each(eventsThatEndASession)("is counted with the session that ended at $type", (event) => {
    expect(countSessionsInPlaceAround(event)).toBe(2);
  });
  const askedAtLadderEnd = {
    type: "AnalystAskedAtLadderEnd",
    step: 0,
    feedback: { kind: "run_failed", why },
    route: { runtime: "fake", model: "the-own" },
  };

  it.each([asked, askedAtLadderEnd])(
    "is counted without the session of the analyst that was asked after it, on the own route of its role: $type",
    (question) => {
      const ended = { type: "AnalystFailed", why, usage: NO_USAGE };
      const history = historyOfBodies("stream-1", [
        [1, startedInPlace],
        [2, failed],
        [3, question],
        [4, ended],
      ]);
      expect(sessionsInPlace(history)).toBe(1);
      expect(history.map(({ body }) => inPlaceAfter(body, true))).toEqual([true, true, false, true]);
    },
  );

  it("is counted without the session that reads joined places, which is asked on the own route of its role", () => {
    const review = {
      type: "JoinedReviewAsked",
      reviewer: { runtime: "fake", model: "the-own" },
      next: "trunk",
    };
    const history = historyOfBodies("stream-1", [
      [1, startedInPlace],
      [2, succeeded],
      [3, review],
      [4, passed],
    ]);
    expect(sessionsInPlace(history)).toBe(1);
    expect(history.map(({ body }) => inPlaceAfter(body, true))).toEqual([true, true, false, true]);
  });
});
