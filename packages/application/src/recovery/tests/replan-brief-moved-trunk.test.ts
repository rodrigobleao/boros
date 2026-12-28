import { PlanSchema } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { GateSpecSchema } from "../../project/project.ts";
import { NO_RUN_IN_THE_LOG } from "../../testing/run-times.ts";
import { type ReplanBriefInput, replanBriefOf } from "../replan-brief.ts";

const left: Omit<ReplanBriefInput, "feedback"> = {
  intent: "Let readers search the catalogue by author.",
  plan: PlanSchema.parse([
    { title: "Add the model", instructions: "Create the book model." },
    { title: "Add the endpoint", instructions: "Expose the books." },
    { title: "Add the page", instructions: "Show the books." },
  ]),
  step: 1,
  trunk: "main",
  gates: [GateSpecSchema.parse({ name: "tests", command: ["pnpm", "test"] })],
  guidance: "Use as few steps as the work has.\n",
  runTimes: NO_RUN_IN_THE_LOG,
};

describe("the brief of a new plan of what is left, when the trunk stopped the step", () => {
  it.each<[ReplanBriefInput["feedback"], string]>([
    [
      { kind: "conflict" },
      "The work of this step was done, and then the trunk took other work that changed the same lines.",
    ],
    [
      { kind: "broken_after_rebase", gate: "tests", detail: "expected 2, got 3" },
      "The work of this request was done, checked and read. Then the trunk took other work and moved under it, and the work was put on top of the trunk as it is now, with no clash of lines. There the check tests refused it. The end of what the check printed:\nexpected 2, got 3",
    ],
  ])("tells that the step failed, and how: %o", (feedback, how) => {
    const told = replanBriefOf({ ...left, feedback });
    expect(told).toContain(
      "One of its steps was tried in every way there was and never passed, so that step",
    );
    expect(told).toContain(`Show the books.\n\n${how}\nThe work of the last attempt is in this folder`);
  });
});
