import { describe, expect, it } from "vitest";
import { CONSUMED, listed, USAGE } from "../../testing/stored-events.ts";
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

const DIAGNOSIS = {
  cause: "The price is kept\nin dollars.",
  evidence: "src/model.ts:12\tmultiplies by 100.",
  advice: `Keep ${ESCAPE}[31mcents${ESCAPE}[39m from the first line.`,
};

const held = { runtime: "claude", until: UNTIL_MS, why: "no\nquota", usage: USAGE };
const diagnosisPostponed = { type: "DiagnosisPostponed", step: 2, ...held };
const replanningPostponed = { type: "ReplanningPostponed", ...held };

describe("what each event of the ladder says in the history of a stream", () => {
  it.each([
    [
      "the attempt that the rescue starts again from the last commit that passed",
      {
        type: "StepRetryGranted",
        step: 0,
        attempt: 3,
        feedback: { kind: "run_failed", why: "gave up" },
        rescue: true,
        clean: true,
      },
      "retry granted, step 1, attempt 3, after a run that gave up, handed to the rescue, from the last commit that passed",
    ],
    [
      "the attempt that goes to a contender, counted as a person counts",
      {
        type: "StepRetryGranted",
        step: 1,
        attempt: 5,
        feedback: { kind: "gate_failed", gate: "test", detail: "x" },
        contender: 1,
        clean: true,
      },
      "retry granted, step 2, attempt 5, after a gate that refused, handed to contender 2, from the last commit that passed",
    ],
    [
      "a diagnosis that starts, after what and by whom",
      { type: "DiagnosisStarted", step: 1, feedback: { kind: "run_failed", why: "gave up" }, route: OPUS },
      "diagnosis started, step 2, after a run that gave up, by claude opus high",
    ],
    [
      "a diagnosis, by its cause",
      { type: "StepDiagnosed", step: 0, ...DIAGNOSIS, usage: USAGE },
      `step 1 diagnosed: The price is kept in dollars.${CONSUMED}`,
    ],
    [
      "a diagnosis that found nothing, and why",
      { type: "DiagnosisFailed", step: 0, why: "no answer\ncame out", usage: USAGE },
      `diagnosis failed, step 1: no answer came out${CONSUMED}`,
    ],
    [
      "a diagnosis that was put off, and until when",
      diagnosisPostponed,
      `diagnosis postponed, step 3, claude until ${UNTIL}: no quota${CONSUMED}`,
    ],
    [
      "a diagnosis that goes to the route used while its own is held, and which model is held",
      { ...diagnosisPostponed, model: "opus", movesTo: { route: SONNET, standsInFor: OPUS } },
      `diagnosis postponed, step 3, claude opus until ${UNTIL}, next by claude sonnet medium fast, in place of claude opus high, which was held: no quota${CONSUMED}`,
    ],
    [
      "a diagnosis that comes back to its own route, which is asked next",
      { ...diagnosisPostponed, model: "sonnet", movesTo: { route: OPUS } },
      `diagnosis postponed, step 3, claude sonnet until ${UNTIL}, next by claude opus high: no quota${CONSUMED}`,
    ],
    [
      "a new plan of what is left that is asked for, from which step and by whom",
      {
        type: "ReplanningStarted",
        step: 1,
        feedback: { kind: "gate_failed", gate: "test", detail: "x" },
        route: SONNET,
      },
      "planning again from step 2, after a gate that refused, by claude sonnet medium fast",
    ],
    [
      "a new plan that is asked for because the only work left was out of the reach of a run",
      {
        type: "ReplanningStarted",
        step: 0,
        feedback: { kind: "out_of_reach", why: "only the merge is left" },
        route: OPUS,
      },
      "planning again from step 1, after a run whose only work left was out of its reach, by claude opus high",
    ],
    [
      "a new plan that an analyst asked for, which is after no failure",
      {
        type: "ReplanningStarted",
        step: 1,
        feedback: { kind: "asked_by_analyst", why: "Both steps left change the same page." },
        route: OPUS,
      },
      "planning again from step 2, after its analyst asked for it, by claude opus high",
    ],
    [
      "a new plan of one step",
      {
        type: "StreamReplanned",
        step: 0,
        steps: [{ title: "Add the\nroute", instructions: "do it" }],
        assumptions: [],
        usage: USAGE,
      },
      `stream planned again from step 1 in 1 step: Add the route${CONSUMED}`,
    ],
    [
      "a new plan of several steps, by their titles",
      {
        type: "StreamReplanned",
        step: 2,
        steps: [
          { title: "Add the route", instructions: "do it" },
          { title: "Add the handler", instructions: "do it" },
        ],
        assumptions: ["x"],
        usage: USAGE,
      },
      `stream planned again from step 3 in 2 steps: Add the route; Add the handler${CONSUMED}`,
    ],
    [
      "a new plan that did not come, and why",
      { type: "ReplanningFailed", why: "no plan\ncame out", usage: USAGE },
      `planning again failed: no plan came out${CONSUMED}`,
    ],
    [
      "a new plan that was put off, and until when",
      replanningPostponed,
      `planning again postponed, claude until ${UNTIL}: no quota${CONSUMED}`,
    ],
    [
      "a new plan that goes to the route used while its own is held, and which model is held",
      { ...replanningPostponed, model: "opus", movesTo: { route: SONNET, standsInFor: OPUS } },
      `planning again postponed, claude opus until ${UNTIL}, next by claude sonnet medium fast, in place of claude opus high, which was held: no quota${CONSUMED}`,
    ],
    [
      "a new plan that comes back to its own route, which is asked next",
      { ...replanningPostponed, model: "sonnet", movesTo: { route: OPUS } },
      `planning again postponed, claude sonnet until ${UNTIL}, next by claude opus high: no quota${CONSUMED}`,
    ],
  ])("%s", (_what, body, line) => {
    expect(saidBy(body)).toBe(line);
  });

  it("is, for a diagnosis, what shows the cause and what is advised, each on a line that only shows", () => {
    const lines = historyLines(listed([{ type: "StepDiagnosed", step: 0, ...DIAGNOSIS, usage: USAGE }]));
    expect(lines.slice(1)).toEqual([
      "  what shows it: src/model.ts:12 multiplies by 100.",
      "  advice: Keep cents from the first line.",
    ]);
  });

  it("keeps the lines of a diagnosis as they were written, each one indented, and leaves out the blank ones", () => {
    const told = {
      cause: "The price is kept in dollars.",
      evidence: "pnpm test prints:\n  FAIL model.test.ts\n\n  expected 502, got 5.02",
      advice: "Keep cents from the first line.\nConvert only where the price is shown.",
    };
    const lines = historyLines(listed([{ type: "StepDiagnosed", step: 0, ...told, usage: USAGE }]));
    expect(lines.slice(1)).toEqual([
      "  what shows it: pnpm test prints:",
      "  FAIL model.test.ts",
      "  expected 502, got 5.02",
      "  advice: Keep cents from the first line.",
      "  Convert only where the price is shown.",
    ]);
  });
});
