import { NO_USAGE } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { sessionsInPlace } from "./history.ts";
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
} from "./testing/stored.ts";

const head = "a".repeat(40);
const why = "It gave up.";
const putOff = { runtime: "fake", until: 50, why: "The quota is spent.", usage: NO_USAGE };

const startedInPlace = {
  type: "RunStarted",
  step: 0,
  attempt: 1,
  route: { runtime: "fake", model: "the-other" },
  standsInFor: { runtime: "fake", model: "the-own" },
};
const succeeded = { type: "RunSucceeded", step: 0, attempt: 1, usage: NO_USAGE, summary: "Done." };

const secondReadingAsked = { type: "SecondReadingAsked", head, tier: "T3", route: { runtime: "fake" } };

const eventsThatEndNoSession = [
  opened,
  planned(),
  { type: "ChecksAwaited", purpose: "step" },
  { type: "GatesPassed", purpose: "step" },
  refused("tests"),
  { type: "GatesAskedAgain", purpose: "step", gate: "tests", detail: "no" },
  rescued,
  { type: "StepSealed", step: 0, commit: head },
  { type: "StreamRebased", head },
  secondReadingAsked,
  { type: "SecondReadingRecorded", verdict: { kind: "no_other_route" } },
  { type: "DefectsReported", report: { kind: "nowhere" } },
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
];

const eventsThatEndASession = [
  { type: "PlanningFailed", why, usage: NO_USAGE },
  { type: "PlanningPostponed", ...putOff },
  succeeded,
  failed,
  { type: "RunWithoutTurn", step: 0, attempt: 1, why, usage: NO_USAGE },
  { type: "RunPostponed", step: 0, attempt: 1, ...putOff },
  { type: "StepDiagnosed", step: 0, cause: "c", evidence: "e", advice: "a", usage: NO_USAGE },
  { type: "DiagnosisFailed", step: 0, why, usage: NO_USAGE },
  { type: "StreamReplanned", step: 0, steps, assumptions: [], usage: NO_USAGE },
  { type: "ReplanningFailed", why, usage: NO_USAGE },
  passed,
  rejected("src/a.ts"),
  { type: "ReviewFailed", round: 1, why, usage: NO_USAGE },
  { type: "WorkStopped", usage: NO_USAGE },
  { type: "SecondReadingPostponed", ...putOff },
  { type: "SecondReadingRecorded", verdict: { kind: "no_defect_found" }, usage: NO_USAGE },
];

function countSessionsInPlaceAround(event: unknown): number {
  return sessionsInPlace(
    historyOfBodies("stream-1", [
      [1, startedInPlace],
      [2, event],
      [3, succeeded],
    ]),
  );
}

describe("a session that ends after an event that leaves the work on the route used while its own was held", () => {
  it.each(eventsThatEndNoSession)("is counted alone after $type", (event) => {
    expect(countSessionsInPlaceAround(event)).toBe(1);
  });

  it.each(eventsThatEndASession)("is counted with the session that ended at $type", (event) => {
    expect(countSessionsInPlaceAround(event)).toBe(2);
  });
});

describe("a second reading, which is never asked of the route used while another is held", () => {
  it("is not counted among the sessions on that route, whatever came before the merge", () => {
    const history = historyOfBodies("stream-1", [
      [1, startedInPlace],
      [2, succeeded],
      [3, secondReadingAsked],
      [4, { type: "StreamMerged", commit: head }],
      [5, { type: "SecondReadingPostponed", ...putOff }],
      [6, { type: "SecondReadingRecorded", verdict: { kind: "no_defect_found" }, usage: NO_USAGE }],
    ]);
    expect(sessionsInPlace(history)).toBe(1);
  });
});
