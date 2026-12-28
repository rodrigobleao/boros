import { PlanSchema } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { type ReplanBriefInput, replanBriefOf } from "../../recovery/replan-brief.ts";
import { NO_RUN_IN_THE_LOG } from "../../testing/run-times.ts";
import { briefOf } from "../brief.ts";

const step = {
  intent: "Let readers search the catalogue by author.",
  step: 0,
  steps: 1,
  title: "Add the search endpoint",
  instructions: "Expose GET /books?author= and cover it with a test.",
  gates: [],
  guidance: "Leave your changes uncommitted.\n",
};

const left: ReplanBriefInput = {
  intent: step.intent,
  plan: PlanSchema.parse([{ title: step.title, instructions: step.instructions }]),
  step: 0,
  trunk: "main",
  gates: [],
  guidance: "Use as few steps as the work has.\n",
  feedback: { kind: "gate_failed", gate: "tests", detail: "expected 2, got 3" },
  runTimes: NO_RUN_IN_THE_LOG,
};

describe("a brief after a run whose only work left was outside what it may change", () => {
  it("passes on what a run said whose only work left was outside what it may change", () => {
    const feedback = { kind: "out_of_reach", why: "Only the commit message is left." } as const;
    const { opening, followUp } = briefOf({ ...step, continues: { interrupted: false, feedback } });
    expect(opening).toContain(
      "\n\nAn earlier run of this step said that the only work left in it is outside what a run may change: Only the commit message is left.\nIts work, if any, is in this folder.\n\n",
    );
    expect(
      followUp?.startsWith(
        "Your last run said that the only work left in this step is outside what a run may change: Only the commit message is left.\nGo on with the step.\n\n",
      ),
    ).toBe(true);
  });

  it("says that the step was tried in every way, or that what is left of it is outside what a run may change", () => {
    const opened = "You are planning again what is left of a piece of work in this repository.";
    const rest =
      "so that step and the steps after it get a new plan. You may read and run anything here, and change nothing.\n\n";
    const triedInVain = "One of its steps was tried in every way there was and never passed";
    expect(replanBriefOf(left).startsWith(`${opened} ${triedInVain}, ${rest}`)).toBe(true);

    const feedback = { kind: "out_of_reach", why: "Only the commit message is left." } as const;
    const told = replanBriefOf({ ...left, feedback });
    const beyondIt =
      "The only work left in one of its steps is outside what a run may change, so no other try would finish it";
    expect(told.startsWith(`${opened} ${beyondIt}, ${rest}`)).toBe(true);
    expect(told).toContain(
      "\n\nThe last attempt at this step said that the only work left in it is outside what a run may change: Only the commit message is left.\nThe work of the last attempt is in this folder",
    );
  });
});
