import { type Feedback, type Finding, MAX_FINDING_CHARS, PlanSchema, PolicySchema } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import type { ReviewVerdict } from "../../agent/run-contract.ts";
import { briefOf } from "../../briefs/brief.ts";
import { GateSpecSchema } from "../../project/project.ts";
import { type ReplanBriefInput, replanBriefOf } from "../../recovery/replan-brief.ts";
import { runUntilIdle } from "../../service/run.ts";
import { NO_REPLAN_POLICY, TEST_POLICY, testApplication } from "../../testing/fakes.ts";
import { historyOf, plan, statusOf, stream } from "../../testing/requests.ts";
import { NO_RUN_IN_THE_LOG, toldOfOneRun } from "../../testing/run-times.ts";
import { reviewBriefOf } from "../review-brief.ts";

const threeSteps = PlanSchema.parse([
  { title: "Add the model", instructions: "Create the book model." },
  { title: "Add the endpoint", instructions: "Expose the books, with a doc comment." },
  { title: "Add the page", instructions: "Show the books." },
]);

const againstTheRule = {
  path: "AGENTS.md",
  line: 12,
  problem: "The step asks for a doc comment, and the rule allows none.",
  evidence: "The step says `with a doc comment`; AGENTS.md:12 says `No comments`.",
};
const inTheWork = {
  path: "src/model.ts",
  problem: "The price is rounded too early.",
  evidence: "priceOf(10.05, 0.5) gives 5.03.",
};

const AGAINST_STEP_2 = "(against step 2 of the plan, which a rule of the repository forbids)";
const FOUND = [
  `1. AGENTS.md:12 ${AGAINST_STEP_2}: The step asks for a doc comment, and the rule allows none.`,
  "   What shows it: The step says `with a doc comment`; AGENTS.md:12 says `No comments`.",
  "2. src/model.ts: The price is rounded too early.",
  "   What shows it: priceOf(10.05, 0.5) gives 5.03.",
].join("\n");

async function mergeAfterFirstReview(findings: ReviewVerdict["findings"], base = TEST_POLICY) {
  const app = testApplication({ policy: PolicySchema.parse({ ...base, review: { fromTier: "T0" } }) });
  app.world.onReview = ({ run }) =>
    app.world.requests.find(({ purpose }) => purpose === "review")?.run.id === run.id
      ? { verdict: "reject", findings }
      : { verdict: "approve", findings: [] };
  app.world.onReplan = () => ({
    steps: [{ title: "Hold the promise in a test", instructions: "Test what the comment would say." }],
    assumptions: [],
  });
  await plan(app, stream, threeSteps);
  await runUntilIdle(app);
  expect((await statusOf(app, stream)).status).toBe("merged");
  const events = (await historyOf(app, stream)).map(({ body }) => body);
  return { app, events, rejection: events.find(({ type }) => type === "ReviewRejected") };
}

describe("a finding of a review that names a step of the plan", () => {
  it.each([
    [1, 0],
    [2, 1],
    [3, 2],
  ])("is against the plan: the step numbered %i is the one at %i", async (stepAgainstRule, againstStep) => {
    const { rejection } = await mergeAfterFirstReview([{ ...againstTheRule, stepAgainstRule }, inTheWork]);

    expect(rejection).toMatchObject({ findings: [{ ...againstTheRule, againstStep }, inTheWork] });
  });

  it.each([-1, 0, 1.5, 4])(
    "is against the change, and is not lost, when the plan has no step %d",
    async (stepAgainstRule) => {
      const { rejection, events } = await mergeAfterFirstReview([{ ...againstTheRule, stepAgainstRule }]);

      expect(rejection).toHaveProperty("findings", [againstTheRule]);
      expect(events.map(({ type }) => type)).not.toContain("ReplanningStarted");
    },
  );

  it("keeps its step when its words are cut to their size", async () => {
    const problem = "p".repeat(MAX_FINDING_CHARS + 1);
    const { rejection } = await mergeAfterFirstReview([{ ...againstTheRule, problem, stepAgainstRule: 2 }]);

    expect(rejection).toMatchObject({ findings: [{ path: "AGENTS.md", againstStep: 1 }] });
  });

  it("holds nothing back when it is of a deleted comment whose reason is kept", async () => {
    const { rejection, events } = await mergeAfterFirstReview([
      { ...againstTheRule, stepAgainstRule: 2, reasonKeptIn: "src/endpoint.test.ts" },
    ]);

    expect(rejection).toBeUndefined();
    expect(events.map(({ type }) => type)).toContain("ReviewPassed");
  });
});

describe("a stream whose review found a step that contradicts a rule of the repository", () => {
  it("has that step planned again, and not tried again, and then its whole change read anew", async () => {
    const { app } = await mergeAfterFirstReview([{ ...againstTheRule, stepAgainstRule: 2 }, inTheWork]);

    expect(app.world.log.filter((line) => !/^(gates|commit)/.test(line))).toEqual([
      "run stream-1 step 0 attempt 1",
      "run stream-1 step 1 attempt 1",
      "run stream-1 step 2 attempt 1",
      "review stream-1 round 1",
      "replan stream-1",
      "run stream-1 step 1 attempt 1",
      "review stream-1 round 1",
      "merge stream-1",
    ]);
    const [, second] = app.world.requests.filter(({ purpose }) => purpose === "review");
    expect(second?.brief.opening).toMatch(/^You are reviewing a change before it enters the trunk/);
    expect(second?.brief.opening).toContain(
      "2. Hold the promise in a test\nTest what the comment would say.",
    );
    expect(second?.brief.opening).not.toContain(againstTheRule.problem);
  });

  it("has its planner told that the work is committed, the step that was wrongly asked and all that was found", async () => {
    const { app } = await mergeAfterFirstReview([{ ...againstTheRule, stepAgainstRule: 2 }, inTheWork]);

    const asked = app.world.requests.find(({ purpose }) => purpose === "replan");
    expect(asked).toMatchObject({ step: 1, access: "read" });
    expect(asked?.brief).toEqual({
      opening: [
        "You are planning again a part of a piece of work in this repository. Every step of it is done and committed, and a review of the whole found that one of them was wrongly asked, so that step and the steps after it get a new plan. You may read and run anything here, and change nothing.",
        "What is wanted:\nSell books",
        "The plan as it was, with every step done and committed:\n1. Add the model\n2. Add the endpoint\n3. Add the page\nThe steps before step 2 stay as they are, and are not planned again.",
        "See the work of all of them with: git diff main...HEAD\nIt stays on the branch, and the first of the new steps starts from it.",
        `The review found that step 2 asks for what a rule of the repository forbids. These are all the problems it found:\n${FOUND}`,
        "What step 2 asked:\nAdd the endpoint\nExpose the books, with a doc comment.",
        "The steps after it, which were asked like this and are planned again too:\n\nAdd the page\nShow the books.",
        "When a step is done, these checks of the project run on it, and every one has to pass:\n- tests: `run-the-tests`",
        "Use as few steps as the work has.",
        toldOfOneRun("30 minutes"),
        [
          "boros makes the branch, commits each step and merges the work into the trunk by itself.",
          "boros writes the commit message of each step from its title, and ends it with a line for each `Refs #<n>` that the request asks for, and none that closes an issue.",
          "Whoever carries out a step can do none of this, so plan no step whose only work is one of these things.",
        ].join("\n"),
        "Answer with the steps that take the place of step 2 and of every step after it, in the order they are carried out. They start from the committed work, so they correct it and do not do it again: ask only for what has to change in it. Ask for nothing that the rule forbids, and have every other problem that the review found settled too. Say what you took for granted where the request did not say.\nThe stream has room for 19 more steps at most.",
      ].join("\n\n"),
    });
  });

  it("is tried again when no new plan is left, and its writer is told which step the finding is against", async () => {
    const { app } = await mergeAfterFirstReview(
      [{ ...againstTheRule, stepAgainstRule: 2 }, inTheWork],
      NO_REPLAN_POLICY,
    );

    expect(app.world.log).not.toContain("replan stream-1");
    const fix = app.world.requests.findLast(({ purpose }) => purpose === "implement");
    expect(fix?.brief.opening).toContain(`A review of it found these problems:\n${FOUND}\nFix each one`);
    expect(fix?.brief.followUp).toContain(
      `A review of your work found these problems:\n${FOUND}\nFix each one`,
    );
  });
});

const gates = [GateSpecSchema.parse({ name: "tests", command: ["pnpm", "test"] })];
const found: Finding[] = [{ ...againstTheRule, againstStep: 0 }];
const reviewed: ReplanBriefInput = {
  intent: "Sell books.",
  plan: threeSteps,
  step: 0,
  trunk: "trunk",
  gates,
  guidance: "Use as few steps as the work has.",
  feedback: { kind: "review_rejected", findings: found },
  runTimes: NO_RUN_IN_THE_LOG,
};

describe("the brief of a new plan for a change that was reviewed", () => {
  it("names no step that stays when the first one was wrongly asked, and the trunk of the project", () => {
    const told = replanBriefOf(reviewed);

    expect(told).toContain("\n3. Add the page\n\nSee the work of all of them with: git diff trunk...HEAD\n");
    expect(told).toContain("The review found that step 1 asks for");
    expect(told).not.toContain("stay as they are");
    expect(told.endsWith("\nThe stream has room for 20 more steps at most.")).toBe(true);
  });

  it("says nothing of a step that failed, of work that is not committed or of refusals of steps that passed", () => {
    const told = replanBriefOf({
      ...reviewed,
      refusals: [{ gate: "tests", detail: "expected 2, got 3" }],
      diagnosis: { cause: "It rounds.", evidence: "f(1)", advice: "Round late." },
    });

    expect(told).toBe(replanBriefOf(reviewed));
    for (const untrue of ["failed", "not committed", "put aside", "not started", "never passed"])
      expect(told).not.toContain(untrue);
  });
});

describe("the brief of a review, on a step that contradicts a rule of the repository", () => {
  const change = { intent: "Sell books.", steps: threeSteps, tier: "T2", trunk: "main", gates } as const;
  const AGAINST_THE_PLAN =
    "A step of the plan may ask for what a rule of this repository forbids. Work that obeyed the rule is right: give no finding against it for what that step asked and the rule forbids. Answer reject with a finding against the plan instead, which has the plan made again from that step: fill its field `stepAgainstRule` with the number of the step, name the rule in its problem, and give as its evidence the words of the step and those of the rule, with the file that states it. Leave that field out of every other finding.";

  it.each([
    ["a first reading", {}],
    ["a second reading", { earlier: found }],
    ["a change that changes no file", { changedNothing: true }],
  ])("asks, in %s, for a finding against the plan and none against the work", (_what, reading) => {
    const told = reviewBriefOf({ ...change, guidance: "Leave style to the linter.", ...reading });
    expect(told).toContain(`\n\n${AGAINST_THE_PLAN}\n\nLeave style to the linter.\n\n`);
  });

  it("tells a second reading which step an earlier finding is against", () => {
    const told = reviewBriefOf({ ...change, guidance: "", earlier: found });
    expect(told).toContain("1. AGENTS.md:12 (against step 1 of the plan, which a rule");
  });
});

describe("the brief of a run, on findings that name a step of the plan", () => {
  const rejected: Feedback = { kind: "review_rejected", findings: found };
  const step = {
    intent: "Sell books.",
    step: 2,
    steps: 3,
    title: "Add the page",
    instructions: "Show them.",
  };

  it.each([
    ["starts the step again", { continues: { interrupted: false, feedback: rejected, clean: true } }],
    ["answers a review after a refusal", { continues: { interrupted: true }, owed: found }],
  ])("names it to a run that %s", (_what, told) => {
    expect(briefOf({ ...step, gates, guidance: "", ...told }).opening).toContain(
      "\n1. AGENTS.md:12 (against step 1 of the plan, which a rule of the repository forbids): The step asks",
    );
  });
});
