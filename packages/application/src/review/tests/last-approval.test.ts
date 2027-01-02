import { NO_USAGE } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { stateOf } from "../../log/history.ts";
import { historyOfBodies, parked, passed, planned, rejected } from "../../testing/stored.ts";
import { findLastApproval } from "../last-approval.ts";

const [FIRST, SECOND, THIRD] = ["a", "b", "c"].map((digit) => digit.repeat(40));

const route = { runtime: "fake" };
const assessed = (head: string | undefined, reviewer: unknown) => ({
  type: "ChangeAssessed",
  head,
  tier: "T2",
  because: "package.json is T2.",
  files: 2,
  lines: 12,
  reviewer,
});
const retried = (feedback: unknown) => ({ type: "StepRetryGranted", step: 0, attempt: 2, feedback });
const clashed = retried({ kind: "conflict" });
const broken = retried({ kind: "broken_after_rebase", gate: "tests", detail: "no" });
const refusedWhole = { kind: "change_refused", gate: "mutation", detail: "3 unnoticed" };
const asked = (feedback: unknown) => ({ type: "AnalystAskedAtLadderEnd", step: 0, feedback, route });
const authorized = { type: "StreamAuthorized", head: SECOND };
const replanning = { type: "ReplanningStarted", step: 0, feedback: { kind: "conflict" }, route };
const replanned = {
  type: "StreamReplanned",
  step: 0,
  steps: planned().plan,
  assumptions: [],
  usage: NO_USAGE,
};
const resumed = { type: "StreamResumed" };

const sealed = (commit: string | undefined, isRead = true) => [
  { type: "RunStarted", step: 0, attempt: 1, route },
  { type: "RunSucceeded", step: 0, attempt: 1, usage: NO_USAGE, summary: "Done." },
  { type: "GatesPassed", purpose: "step" },
  { type: "StepSealed", step: 0, commit },
  assessed(commit, isRead ? route : undefined),
];

const sentBack = [
  rejected("src/a.ts"),
  retried({ kind: "review_rejected", findings: rejected("src/a.ts").findings }),
];

const historyAfter = (...bodies: unknown[]) =>
  historyOfBodies(
    "stream-1",
    [planned(), ...bodies].map((body, index) => [index + 1, body]),
  );

function lastApprovalAfter(...bodies: unknown[]) {
  const history = historyAfter(...bodies);
  expect(stateOf(history).status).not.toBe("inconsistent");
  return findLastApproval(history);
}

const ofClash = (commit: string | undefined) => ({ commit, hasClashedSince: true });
const withNoClash = (commit: string | undefined) => ({ commit, hasClashedSince: false });

describe("the last approval of a change", () => {
  it("is of the commit assessed before it, and not of one that a review rejected or the one assessed since", () => {
    const upToApproval = [...sealed(FIRST), ...sentBack, ...sealed(SECOND), passed];
    expect(lastApprovalAfter(...upToApproval, clashed, ...sealed(THIRD))).toEqual(ofClash(SECOND));
    expect(lastApprovalAfter(...upToApproval, broken, ...sealed(THIRD))).toEqual(withNoClash(SECOND));
  });

  it("is the last one after the change came back twice, with an approval between them or none", () => {
    const upToSecond = [...sealed(FIRST), passed, clashed, ...sealed(SECOND)];
    expect(lastApprovalAfter(...upToSecond, passed, clashed, ...sealed(THIRD))).toEqual(ofClash(SECOND));
    const letIn = [parked("Its tier asks for its owner.", "needs_authorization"), authorized];
    const notRead = [...sealed(FIRST), passed, clashed, ...sealed(SECOND, false), ...letIn];
    expect(lastApprovalAfter(...notRead, clashed, ...sealed(THIRD))).toEqual(ofClash(FIRST));
    const brokenTwice = [...sealed(FIRST), passed, broken, ...sealed(SECOND), passed, broken];
    expect(lastApprovalAfter(...brokenTwice, ...sealed(THIRD))).toEqual(withNoClash(SECOND));
  });

  it("is found whatever the change came back for, with nothing in the log but what an older boros wrote", () => {
    const upToApproval = [...sealed(FIRST), passed];
    expect(lastApprovalAfter(...upToApproval, broken, ...sealed(SECOND))).toEqual(withNoClash(FIRST));
    expect(lastApprovalAfter(...upToApproval, retried(refusedWhole), ...sealed(SECOND))).toEqual(
      withNoClash(FIRST),
    );
  });

  it("has a clash since when the question to an analyst at the end of the ladder tells one, and none when it tells another refusal", () => {
    const upToApproval = [...sealed(FIRST), passed];
    expect(lastApprovalAfter(...upToApproval, asked({ kind: "conflict" }))).toEqual(ofClash(FIRST));
    expect(lastApprovalAfter(...upToApproval, asked(refusedWhole))).toEqual(withNoClash(FIRST));
  });

  it("has a clash since when only the stream taken up again says that the trunk refused it for one", () => {
    const parkedByClash = [...sealed(FIRST), passed, parked("The stream changes the same lines.")];
    expect(lastApprovalAfter(...parkedByClash, resumed, ...sealed(SECOND))).toEqual(ofClash(FIRST));
    expect(lastApprovalAfter(...parkedByClash)).toEqual(withNoClash(FIRST));
  });

  it("has a clash since also when the change was refused again with no clash and no review between them", () => {
    const upToClash = [...sealed(FIRST), passed, clashed, ...sealed(SECOND, false)];
    expect(lastApprovalAfter(...upToClash, broken, ...sealed(THIRD))).toEqual(ofClash(FIRST));
  });

  it("has no clash since when one was settled before the approval and the trunk refused the change for another reason", () => {
    const settled = [...sealed(FIRST), passed, clashed, ...sealed(SECOND), passed];
    const stopped = parked("The trunk could not be asked.", "effect_failed");
    expect(lastApprovalAfter(...settled, stopped, resumed, broken, ...sealed(THIRD))).toEqual(
      withNoClash(SECOND),
    );
  });

  it("is none when the trunk refused for a clash a change that no review approved", () => {
    expect(lastApprovalAfter(...sealed(FIRST, false), clashed)).toBeUndefined();
    expect(lastApprovalAfter(...sealed(FIRST, false), asked({ kind: "conflict" }))).toBeUndefined();
  });

  it("is none with no approval, and with a rejection or a new plan after it", () => {
    expect(lastApprovalAfter()).toBeUndefined();
    expect(lastApprovalAfter(...sealed(FIRST))).toBeUndefined();
    const upToSecond = [...sealed(FIRST), passed, clashed, ...sealed(SECOND)];
    expect(lastApprovalAfter(...upToSecond, ...sentBack, ...sealed(THIRD))).toBeUndefined();
    const plannedAgain = [asked({ kind: "conflict" }), replanning, replanned];
    expect(lastApprovalAfter(...sealed(FIRST), passed, ...plannedAgain, ...sealed(SECOND))).toBeUndefined();
  });
});
