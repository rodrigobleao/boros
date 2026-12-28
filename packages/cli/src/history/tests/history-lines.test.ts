import { describe, expect, it } from "vitest";
import { COMMIT, CONSUMED, listed, USAGE } from "../../testing/stored-events.ts";
import { historyLines } from "../history.ts";

const WHEN = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z {2}/;
const UNTIL_MS = 1_700_003_600_000;
const UNTIL = "2023-11-14T23:13:20.000Z";
const ESCAPE = "\u001b";

const OPUS = { runtime: "claude", model: "opus", effort: "high" };
const SONNET = { runtime: "claude", model: "sonnet", effort: "medium", variant: "fast" };

/** What one event says, without when it happened. */
function saidBy(body: unknown): string {
  const [line] = historyLines(listed([body]));
  return (line ?? "").replace(WHEN, "");
}

/** The lines that follow the line of a gate event, which are what the gate printed. */
function outputShown(type: string, detail: string): string[] {
  return historyLines(listed([{ type, purpose: "step", gate: "test", detail }])).slice(1);
}

const reviewPostponed = {
  type: "ReviewPostponed",
  round: 1,
  runtime: "claude",
  until: UNTIL_MS,
  why: "no\nquota",
  usage: USAGE,
};

const assessed = { type: "ChangeAssessed", head: COMMIT, tier: "T0", because: "It changes\nonly documents." };

describe("what each kind of event says in the history of a stream", () => {
  it.each([
    [
      "planning that starts, and who plans",
      { type: "PlanningStarted", route: OPUS },
      "planning started by claude opus high",
    ],
    [
      "planning on the route used while its own is held, and the held route it stands in for",
      { type: "PlanningStarted", route: SONNET, standsInFor: OPUS },
      "planning started by claude sonnet medium fast, in place of claude opus high, which was held",
    ],
    [
      "planning that gave no plan, and why",
      { type: "PlanningFailed", why: "no plan\ncame out", usage: USAGE },
      `planning failed: no plan came out${CONSUMED}`,
    ],
    [
      "planning that was put off, and until when",
      {
        type: "PlanningPostponed",
        runtime: "claude",
        until: UNTIL_MS,
        why: "the week\nis spent",
        usage: USAGE,
      },
      `planning postponed, claude until ${UNTIL}: the week is spent${CONSUMED}`,
    ],
    [
      "a plan of one step",
      { type: "StreamPlanned", intent: "Add books", plan: [{ title: "a", instructions: "do a" }] },
      "stream planned in 1 step by ana: Add books",
    ],
    [
      "a run that starts, and everything of who runs it",
      { type: "RunStarted", step: 0, attempt: 1, route: SONNET },
      "run started, step 1, attempt 1, by claude sonnet medium fast",
    ],
    [
      "a run on the route used while its own is held, and the held route it stands in for",
      { type: "RunStarted", step: 0, attempt: 1, route: SONNET, standsInFor: OPUS },
      "run started, step 1, attempt 1, by claude sonnet medium fast, in place of claude opus high, which was held",
    ],
    [
      "a run that succeeded, and what it says it did",
      { type: "RunSucceeded", step: 0, attempt: 1, usage: USAGE, summary: "added\nthe model" },
      `run succeeded, step 1, attempt 1: added the model${CONSUMED}`,
    ],
    [
      "a run that was put off",
      {
        type: "RunPostponed",
        step: 1,
        attempt: 2,
        usage: USAGE,
        runtime: "claude",
        until: UNTIL_MS,
        why: "no\nquota",
      },
      `run postponed, step 2, attempt 2, claude until ${UNTIL}: no quota${CONSUMED}`,
    ],
    [
      "gates of this machine that passed, for what, and what is waited for next",
      { type: "ChecksAwaited", purpose: "step" },
      "gates of this machine passed (step), the checks at the remote are next",
    ],
    [
      "gates that passed, and for what",
      { type: "GatesPassed", purpose: "integration" },
      "gates passed (integration)",
    ],
    [
      "gates that refused the work and are asked again, and what they printed",
      {
        type: "GatesAskedAgain",
        purpose: "integration",
        gate: "test",
        detail: "FAIL a.test.ts\n  timed out",
      },
      "gates failed (integration), gate test, asked again",
    ],
    [
      "one more attempt, and after what",
      {
        type: "StepRetryGranted",
        step: 0,
        attempt: 2,
        feedback: { kind: "gate_failed", gate: "test", detail: "x" },
      },
      "retry granted, step 1, attempt 2, after a gate that refused",
    ],
    [
      "one more attempt after a review, in the words of the history",
      {
        type: "StepRetryGranted",
        step: 0,
        attempt: 1,
        feedback: { kind: "review_rejected", findings: [{ path: "a.ts", problem: "p", evidence: "e" }] },
      },
      "retry granted, step 1, attempt 1, after a review that found problems",
    ],
    [
      "one more attempt after the trunk took the same lines",
      { type: "StepRetryGranted", step: 0, attempt: 2, feedback: { kind: "conflict" } },
      "retry granted, step 1, attempt 2, after a trunk that took the same lines",
    ],
    [
      "one more attempt after the trunk moved under the work and its gates refused it there",
      {
        type: "StepRetryGranted",
        step: 0,
        attempt: 2,
        feedback: { kind: "broken_after_rebase", gate: "test", detail: "x" },
      },
      "retry granted, step 1, attempt 2, after a trunk that moved under the work and broke it",
    ],
    [
      "the attempt that goes to the rescue",
      {
        type: "StepRetryGranted",
        step: 0,
        attempt: 3,
        feedback: { kind: "run_failed", why: "gave up" },
        rescue: true,
      },
      "retry granted, step 1, attempt 3, after a run that gave up, handed to the rescue",
    ],
    [
      "a step that was sealed",
      { type: "StepSealed", step: 1, commit: COMMIT },
      "step 2 sealed at 0123456789",
    ],
    [
      "a change that nobody reviews and that touches none of its judges",
      { ...assessed, files: 2, lines: 40 },
      "change assessed at 0123456789, tier T0, 2 files, 40 lines: It changes only documents.",
    ],
    [
      "a change of one file and one line",
      { ...assessed, files: 1, lines: 1 },
      "change assessed at 0123456789, tier T0, 1 file, 1 line: It changes only documents.",
    ],
    [
      "a change that touches tests that judge it",
      { ...assessed, files: 2, lines: 40, judges: { checks: [], tests: ["a.test.ts", "b.test.ts"] } },
      "change assessed at 0123456789, tier T0, 2 files, 40 lines, judges tests a.test.ts, b.test.ts: It changes only documents.",
    ],
    [
      "a change that touches checks and tests that judge it",
      { ...assessed, files: 2, lines: 40, judges: { checks: ["biome.json"], tests: ["a.test.ts"] } },
      "change assessed at 0123456789, tier T0, 2 files, 40 lines, judges checks biome.json; tests a.test.ts: It changes only documents.",
    ],
    [
      "a review that passed",
      { type: "ReviewPassed", round: 2, usage: USAGE },
      `review passed, round 2${CONSUMED}`,
    ],
    [
      "a review that gave no verdict, and why",
      { type: "ReviewFailed", round: 1, why: "no verdict\ncame", usage: USAGE },
      `review failed, round 1: no verdict came${CONSUMED}`,
    ],
    [
      "a review that was put off",
      reviewPostponed,
      `review postponed, round 1, claude until ${UNTIL}: no quota${CONSUMED}`,
    ],
    ["a stream that was rebased", { type: "StreamRebased", head: COMMIT }, "stream rebased to 0123456789"],
    [
      "a stream told to stop, and why",
      { type: "StreamStopping", why: "wrong\nrequest" },
      "stream stopping by ana: wrong request",
    ],
    [
      "work that stopped, and what it had consumed",
      { type: "WorkStopped", usage: USAGE },
      `work stopped${CONSUMED}`,
    ],
    [
      "a stream parked by a cancel, who cancelled it, and why",
      { type: "StreamParked", reason: "cancelled", detail: "wrong\nrequest" },
      "stream parked, cancelled by ana: wrong request",
    ],
    ["a stream taken up again, and who took it up", { type: "StreamResumed" }, "stream resumed by ana"],
    [
      "a stream that was let in, who let it in, and which commit",
      { type: "StreamAuthorized", head: COMMIT },
      "stream authorized by ana at 0123456789",
    ],
    [
      "the repair of a change that entered under the authorization given at an earlier commit, and both commits",
      { type: "AuthorizationHeld", head: "fedcba9876543210fedcba9876543210fedcba98", from: COMMIT },
      "change at fedcba9876 let in under the authorization given at 0123456789",
    ],
    [
      "where the record of a change is seen, by its address alone",
      { type: "ChangeRecorded", record: { address: "https://github.com/acme/shop/pull/7", number: 7 } },
      "change recorded at https://github.com/acme/shop/pull/7",
    ],
  ])("says %s", (_what, body, expected) => {
    expect(saidBy(body)).toBe(expected);
  });
});

describe("what a failed gate printed", () => {
  it("is on lines under the event, in order, and not on the line of the event", () => {
    const lines = historyLines(
      listed([{ type: "GatesFailed", purpose: "step", gate: "test", detail: "FAIL a.test.ts\nexpected 1" }]),
    );
    expect(lines).toHaveLength(3);
    expect(lines[0]).toMatch(WHEN);
    expect(lines[0]?.replace(WHEN, "")).toBe("gates failed (step), gate test");
    expect(lines.slice(1)).toEqual(["  FAIL a.test.ts", "  expected 1"]);
  });

  it("is everything, first line included, when it is long", () => {
    const printed = Array.from({ length: 100 }, (_, index) => `line-${String(index).padStart(3, "0")}`);
    expect(printed.join("\n").length).toBeGreaterThan(300);
    const shown = outputShown("GatesFailed", printed.join("\n"));
    expect(shown).toEqual(printed.map((line) => `  ${line}`));
    expect(shown.join("")).not.toContain("...");
  });

  it("shows the finding and then the advice", () => {
    expect(outputShown("GatesFailed", "src/a.ts:3 survived\nwrite a test that fails")).toEqual([
      "  src/a.ts:3 survived",
      "  write a test that fails",
    ]);
  });

  it("leaves out the blank lines and collapses white space", () => {
    expect(outputShown("GatesFailed", "\nFAIL   a.test.ts\r\n   \n\texpected 1\n")).toEqual([
      "  FAIL a.test.ts",
      "  expected 1",
    ]);
  });

  it("turns a tab, form feed or vertical tab between words into a space", () => {
    expect(outputShown("GatesFailed", "FAIL\ta.test.ts\nfile\fname\vx")).toEqual([
      "  FAIL a.test.ts",
      "  file name x",
    ]);
  });

  it("is shown without colours", () => {
    const coloured = `${ESCAPE}[31mFAIL${ESCAPE}[39m a.test.ts\n${ESCAPE}[1mexpected 1${ESCAPE}[22m`;
    expect(outputShown("GatesFailed", coloured)).toEqual(["  FAIL a.test.ts", "  expected 1"]);
  });

  it("gives only the line of the event when nothing of it can be seen", () => {
    expect(outputShown("GatesFailed", "")).toEqual([]);
    expect(outputShown("GatesFailed", `\n  \n${ESCAPE}[31m\u0007\n`)).toEqual([]);
  });

  it("is shown the same when the gate is asked again", () => {
    const lines = historyLines(
      listed([
        { type: "GatesAskedAgain", purpose: "step", gate: "test", detail: "FAIL a.test.ts\n\nexit code 1" },
      ]),
    );
    expect(lines).toHaveLength(3);
    expect(lines[0]?.replace(WHEN, "")).toBe("gates failed (step), gate test, asked again");
    expect(lines.slice(1)).toEqual(["  FAIL a.test.ts", "  exit code 1"]);
    expect(outputShown("GatesAskedAgain", " \n")).toEqual([]);
  });
});
