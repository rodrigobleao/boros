import { describe, expect, it } from "vitest";
import { GateSpecSchema } from "../../project/project.ts";
import { NO_RUN_IN_THE_LOG } from "../../testing/run-times.ts";
import { PLAN_JSON_SCHEMA } from "../plan-answer.ts";
import { planBriefOf } from "../plan-brief.ts";

const asked = {
  intent: "Let readers search the catalogue by author.",
  gates: [GateSpecSchema.parse({ name: "tests", command: ["pnpm", "test"] })],
  guidance: "Plan in small steps.\n",
  runTimes: NO_RUN_IN_THE_LOG,
};

const DONE_BY_BOROS = [
  "boros makes the branch, commits each step and merges the work into the trunk by itself.",
  "boros writes the commit message of each step from its title, and ends it with a line for each `Refs #<n>` that the request asks for, and none that closes an issue.",
  "Whoever carries out a step can do none of this, so plan no step whose only work is one of these things.",
].join("\n");

describe("the brief of the first plan", () => {
  it("tells the planner what a stream holds and what whoever reads a step is shown, after how to plan", () => {
    const told = planBriefOf(asked);

    const stream = told.indexOf(
      "A stream holds 20 steps at most: a longer plan is refused, and work that needs more is more than one stream.",
    );
    const reviewer = told.indexOf(
      "A reviewer is shown a plan whole up to 20000 characters of instructions in all; in a longer one the longest steps lose their end, so put early in the instructions of a step whatever must hold in review.",
    );
    const carrier = told.indexOf(
      "Whoever carries out a step is shown the request, as the goal of the whole work, and that step: not the other steps of the plan.",
    );
    expect(
      [stream, reviewer, carrier].every((position) => position > told.indexOf("Plan in small steps.")),
    ).toBe(true);
    expect(told.indexOf("Answer with the steps")).toBeGreaterThan(carrier);
  });

  it("tells it the same when the project has no check and no map", () => {
    const told = planBriefOf({ ...asked, gates: [] });

    expect(told).toContain("A stream holds 20 steps at most");
    expect(told).toContain("A reviewer is shown a plan whole up to");
    expect(told).toContain("Whoever carries out a step is shown the request");
  });

  it("shows the design notes right after the step text, which comes after the map, and before the rule on comments", () => {
    const designNotes = "A design note that the request names: docs/design/search.md\nSearch by author.";
    const commentRule = { guideFile: "AGENTS.md", text: "Write no comments." };

    expect(planBriefOf({ ...asked, designNotes, commentRule, map: "src: 3 files" })).toContain(
      `\nsrc: 3 files\n\nPlan in small steps.\n\n${designNotes}\n\nWhat this project says of comments, `,
    );
    expect(planBriefOf({ ...asked, designNotes })).toContain(
      `\n\nPlan in small steps.\n\n${designNotes}\n\nA stream holds 20 steps at most`,
    );
  });

  it("is word for word the same with no design note, missing or empty", () => {
    const told = planBriefOf(asked);

    expect(told).toContain("\n\nPlan in small steps.\n\nA stream holds 20 steps at most");
    expect(planBriefOf({ ...asked, designNotes: "" })).toBe(told);
    expect(planBriefOf({ ...asked, designNotes: undefined })).toBe(told);
  });

  it("tells it what boros does by itself, and to plan no step whose only work is that, before how to answer", () => {
    expect(planBriefOf(asked)).toContain(`\n\n${DONE_BY_BOROS}\n\nAnswer with the steps`);
  });

  it("asks for instructions written for someone who is shown the request, not for someone who has not read it", () => {
    const { description } = PLAN_JSON_SCHEMA.properties.steps.items.properties.instructions;

    expect(description).toBe(
      "What has to be true when the step is done, and why, for an engineer who is shown the request and this step, and none of the other steps",
    );
  });
});
