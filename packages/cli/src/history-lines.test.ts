import { describe, expect, it } from "vitest";
import { historyLines } from "./history.ts";
import { COMMIT, CONSUMED, listed, USAGE } from "./testing/stored-events.ts";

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

/** What a failed gate that printed this is shown as, after the name of the gate. */
function tailShown(detail: string): string {
  const said = saidBy({ type: "GatesFailed", purpose: "step", gate: "test", detail });
  return said.replace("gates failed (step), gate test: ", "");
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
      "stream planned in 1 step: Add books",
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
      "gates failed (integration), gate test, asked again: FAIL a.test.ts / timed out",
    ],
    [
      "one more attempt, and after what",
      {
        type: "StepRetryGranted",
        step: 0,
        attempt: 2,
        feedback: { kind: "gate_failed", gate: "test", detail: "x" },
      },
      "retry granted, step 1, attempt 2, after gate_failed",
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
      "retry granted, step 1, attempt 3, after run_failed, handed to the rescue",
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
      "stream stopping: wrong request",
    ],
    [
      "work that stopped, and what it had consumed",
      { type: "WorkStopped", usage: USAGE },
      `work stopped${CONSUMED}`,
    ],
    [
      "a stream that was let in",
      { type: "StreamAuthorized", head: COMMIT },
      "stream authorized at 0123456789",
    ],
  ])("says %s", (_what, body, expected) => {
    expect(saidBy(body)).toBe(expected);
  });
});

describe("the end of what a failed gate printed", () => {
  const TAIL_CHARS = 300;

  it("is everything, when the gate printed no more than is kept", () => {
    const all = "x".repeat(TAIL_CHARS);
    expect(tailShown(all)).toBe(all);
  });

  it("is its last whole lines, without the line that the cut left in half", () => {
    const lines = Array.from({ length: 100 }, (_, index) => `line-${String(index).padStart(3, "0")}`);
    // The last 300 characters start in the middle of line 66: "066", then lines 67 to 99.
    expect(tailShown(lines.join("\n"))).toBe(`... ${lines.slice(67).join(" / ")}`);
  });

  it("is the end of the one line, when the gate printed one long line", () => {
    expect(tailShown("y".repeat(TAIL_CHARS + 100))).toBe(`... ${"y".repeat(TAIL_CHARS)}`);
  });

  it("is measured in what is shown, not in the colours around it", () => {
    const lines = Array.from({ length: 20 }, (_, index) => `failure ${index}`);
    const coloured = lines.map((line) => `${ESCAPE}[31m${line}${ESCAPE}[39m`).join("\n");
    expect(coloured.length).toBeGreaterThan(TAIL_CHARS);
    expect(tailShown(coloured)).toBe(lines.join(" / "));
  });

  it("has no place for the lines that say nothing", () => {
    expect(tailShown("\nFAIL a.test.ts\n   \n\texpected 1\n")).toBe("FAIL a.test.ts / expected 1");
  });
});
