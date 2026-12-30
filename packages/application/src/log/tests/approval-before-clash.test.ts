import { NO_USAGE } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { historyOfBodies, parked, passed, planned, rejected } from "../../testing/stored.ts";
import { findCommitApprovedBeforeClash } from "../approval-before-clash.ts";
import { stateOf } from "../history.ts";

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

function approvedCommitAfter(...bodies: unknown[]): string | undefined {
  const history = historyAfter(...bodies);
  expect(stateOf(history).status).not.toBe("inconsistent");
  return findCommitApprovedBeforeClash(history);
}

describe("the commit that a review approved before a clash with the trunk", () => {
  it("is the one assessed before the last approval, and not one that a review rejected or the one assessed since", () => {
    const upToApproval = [...sealed(FIRST), ...sentBack, ...sealed(SECOND), passed];
    expect(approvedCommitAfter(...upToApproval, clashed, ...sealed(THIRD))).toBe(SECOND);
  });

  it("is that of the last approval after two clashes, with an approval between them or none", () => {
    const upToSecond = [...sealed(FIRST), passed, clashed, ...sealed(SECOND)];
    expect(approvedCommitAfter(...upToSecond, passed, clashed, ...sealed(THIRD))).toBe(SECOND);
    const letIn = [parked("Its tier asks for its owner.", "needs_authorization"), authorized];
    const notRead = [...sealed(FIRST), passed, clashed, ...sealed(SECOND, false), ...letIn];
    expect(approvedCommitAfter(...notRead, clashed, ...sealed(THIRD))).toBe(FIRST);
  });

  it("is found when the clash is told by the question to an analyst at the end of the ladder", () => {
    const upToApproval = [...sealed(FIRST), passed];
    expect(approvedCommitAfter(...upToApproval, asked({ kind: "conflict" }))).toBe(FIRST);
    const refused = { kind: "change_refused", gate: "tests", detail: "no" };
    expect(approvedCommitAfter(...upToApproval, asked(refused))).toBeUndefined();
  });

  it("is found when only the stream taken up again says that the trunk refused it for a clash", () => {
    const parkedByClash = [...sealed(FIRST), passed, parked("The stream changes the same lines.")];
    expect(approvedCommitAfter(...parkedByClash, resumed, ...sealed(SECOND))).toBe(FIRST);
    expect(approvedCommitAfter(...parkedByClash)).toBeUndefined();
  });

  it("is none when a clash was settled before the approval and the trunk refused the change for another reason since", () => {
    const settled = [...sealed(FIRST), passed, clashed, ...sealed(SECOND), passed];
    const stopped = parked("The trunk could not be asked.", "effect_failed");
    expect(approvedCommitAfter(...settled, stopped, resumed, broken, ...sealed(THIRD))).toBeUndefined();
  });

  it("is none with no approval, with a rejection or a new plan after it, and with no clash", () => {
    expect(approvedCommitAfter()).toBeUndefined();
    const upToSecond = [...sealed(FIRST), passed, clashed, ...sealed(SECOND)];
    expect(approvedCommitAfter(...upToSecond, ...sentBack, ...sealed(THIRD))).toBeUndefined();
    const plannedAgain = [asked({ kind: "conflict" }), replanning, replanned];
    expect(approvedCommitAfter(...sealed(FIRST), passed, ...plannedAgain, ...sealed(SECOND))).toBeUndefined();
    expect(approvedCommitAfter(...sealed(FIRST), passed, broken, ...sealed(SECOND))).toBeUndefined();
  });
});
