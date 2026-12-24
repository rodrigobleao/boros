import { describe, expect, it } from "vitest";
import { historyLines } from "./history.ts";
import { EVIDENCE_KEPT } from "./history-evidence.ts";
import { COMMIT, CONSUMED, listed, USAGE } from "./testing/stored-events.ts";

const WHEN = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z {2}/;
const UNTIL_MS = 1_700_003_600_000;
const UNTIL = "2023-11-14T23:13:20.000Z";

const OPUS = { runtime: "claude", model: "opus", effort: "high" };
const SONNET = { runtime: "claude", model: "sonnet", effort: "medium", variant: "fast" };

/** What one event says, without when it happened. */
function saidBy(body: unknown): string {
  const [line] = historyLines(listed([body]));
  return (line ?? "").replace(WHEN, "");
}

const assessed = { type: "ChangeAssessed", head: COMMIT, tier: "T0", because: "It changes\nonly documents." };

describe("what each kind of event says in the history of a stream", () => {
  it.each([
    [
      "planning that starts, and who plans",
      { type: "PlanningStarted", route: OPUS },
      "planning started by claude opus high",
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
      {
        type: "ReviewPostponed",
        round: 1,
        runtime: "claude",
        until: UNTIL_MS,
        why: "no\nquota",
        usage: USAGE,
      },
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

describe("the lines that point at a folder of a stream whose evidence was removed", () => {
  const [RUNS, ROUNDS] = ["/data/runs/books", "/data/evidence/books"];
  /** What a removal of run-1 and round-1 after so many days records. */
  const removed = (afterDays: number) => [
    { folder: `${RUNS}/run-1`, afterDays },
    { folder: `${ROUNDS}/round-1`, afterDays },
  ];
  const failed = (folder: string) => ({
    type: "RunFailed",
    step: 0,
    attempt: 1,
    usage: USAGE,
    why: `No report. Its folder is ${folder}.`,
  });
  const gate = {
    type: "GatesFailed",
    purpose: "step",
    gate: "lint",
    detail: `Its folder is ${ROUNDS}/round-1/1-lint.`,
  };
  const log = listed([
    { type: "RunStarted", step: 0, attempt: 1, route: OPUS },
    failed(`${RUNS}/run-1`),
    gate,
    { type: "StreamMerged", commit: COMMIT },
  ]);

  it("say so with the days of the record, and every other line of the log is as it was", () => {
    const kept = historyLines(log);
    expect(historyLines(log, removed(30))).toEqual([
      kept[0],
      `${kept[1]}  (the evidence was removed after 30 days)`,
      kept[2],
      `  Its folder is ${ROUNDS}/round-1/1-lint.  (the evidence was removed after 30 days)`,
      kept[4],
    ]);
    expect(kept[1]).toMatch(
      /run failed, step 1, attempt 1: No report\. Its folder is \/data\/runs\/books\/run-1\. {2}\(consumed [^)]*\)$/,
    );
    expect(historyLines(log, removed(1))[1]).toMatch(/ {2}\(the evidence was removed after 1 day\)$/);
  });

  it("say the days of the removal that took each folder", () => {
    const twice = [...removed(30), { folder: `${RUNS}/run-2`, afterDays: 60 }];
    const both = listed([failed(`${RUNS}/run-2`), failed(`${RUNS}/run-1`)]);
    const lines = historyLines(both, twice);
    expect(lines[0]).toMatch(/run-2\. {2}\(consumed [^)]*\) {2}\(the evidence was removed after 60 days\)$/);
    expect(lines[1]).toMatch(/run-1\. {2}\(consumed [^)]*\) {2}\(the evidence was removed after 30 days\)$/);
  });

  it("are as they were when the evidence is kept, or when the folder is one that no removal took", () => {
    expect(historyLines(log, EVIDENCE_KEPT)).toEqual(historyLines(log));
    // Another stream, the folder of all the runs, runs whose names go on, and a run and a round made after the removal.
    const others = ["/data/runs/books-2/run-1", RUNS, `${RUNS}/run-3`];
    const goingOn = ["0", "b", "B", "_b", "-b"].map((more) => `${RUNS}/run-1${more}`);
    const other = listed([
      ...[...others, ...goingOn].map((folder) => failed(folder)),
      { ...gate, detail: `Its folder is ${ROUNDS}/round-9/1-lint.` },
    ]);
    expect(historyLines(other, removed(30))).toEqual(historyLines(other));
  });
});
