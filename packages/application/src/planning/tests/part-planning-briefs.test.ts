import { type Feedback, PartOfRequestSchema, PlanSchema } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import { GateSpecSchema } from "../../project/project.ts";
import { type ReplanBriefInput, replanBriefOf } from "../../recovery/replan-brief.ts";
import { NO_RUN_IN_THE_LOG, toldOfOneRun } from "../../testing/run-times.ts";
import { type PlanBriefInput, planBriefOf } from "../plan-brief.ts";

const INTENT = "Let readers search the catalogue by author.";
const gates = [GateSpecSchema.parse({ name: "tests", command: ["pnpm", "test"] })];
const guidance = "Plan in small steps.\n";
const runTimes = NO_RUN_IN_THE_LOG;

const CHECKS =
  "When a step is done, these checks of the project run on it, and every one has to pass:\n- tests: `pnpm test`";
const HOW_TO_PLAN = "Plan in small steps.";
const DONE_BY_BOROS = [
  "boros makes the branch, commits each step and merges the work into the trunk by itself.",
  "boros writes the commit message of each step from its title, and ends it with a line for each `Refs #<n>` that the request asks for, and none that closes an issue.",
  "Whoever carries out a step can do none of this, so plan no step whose only work is one of these things.",
].join("\n");

const paragraphs = (...parts: string[]) => parts.join("\n\n");

const asked: PlanBriefInput = { intent: INTENT, gates, guidance, runTimes };

const STREAM_HOLDS =
  "A stream holds 20 steps at most: a longer plan is refused, and work that needs more is more than one stream.";
const WHO_READS = [
  "A reviewer is shown a plan whole up to 20000 characters of instructions in all; in a longer one the longest steps lose their end, so put early in the instructions of a step whatever must hold in review.",
  "Whoever carries out a step is shown the request, as the goal of the whole work, and that step: not the other steps of the plan.",
];
const planBriefWith = (...readers: string[]) =>
  paragraphs(
    "You are planning a piece of work in this repository before anyone starts it. You may read and run anything here, and change nothing.",
    `What is wanted:\n${INTENT}`,
    CHECKS,
    HOW_TO_PLAN,
    readers.join("\n"),
    toldOfOneRun("30 minutes"),
    DONE_BY_BOROS,
    "Answer with the steps, in the order they are carried out, and with what you took for granted where the request did not say.",
  );
const PLAN_BRIEF_OF_TODAY = planBriefWith(STREAM_HOLDS, ...WHO_READS);

describe("the brief of the plan of a new request", () => {
  it("is what it was before the policy could hold a limit, word for word, when it holds none", () => {
    expect(planBriefOf(asked)).toBe(PLAN_BRIEF_OF_TODAY);
    expect(planBriefOf({ ...asked, maxStepsPerStream: undefined })).toBe(PLAN_BRIEF_OF_TODAY);
  });

  it.each([
    { limit: 1, most: "1 step" },
    { limit: 2, most: "2 steps" },
    { limit: 19, most: "19 steps" },
  ])(
    "says after what a stream holds that a plan of more than $most is cut, how, and what that asks of the steps",
    ({ limit, most }) => {
      const divided = `A plan of more than ${most} is cut in its order into streams of at most ${most}, each filled before the next one, and each reviewed and taken into the trunk alone and in order. So what each of those streams holds has to stand in the trunk by itself.`;
      expect(planBriefOf({ ...asked, maxStepsPerStream: limit })).toBe(
        planBriefWith(STREAM_HOLDS, divided, ...WHO_READS),
      );
    },
  );

  it("speaks of no division when the limit is all that a stream holds, since a longer plan is refused", () => {
    expect(planBriefOf({ ...asked, maxStepsPerStream: 20 })).toBe(PLAN_BRIEF_OF_TODAY);
  });
});

const partNumbered = (number: number) =>
  PartOfRequestSchema.parse({ original: "search-by-author", number, count: 3 });
const middle = partNumbered(2);
const last = partNumbered(3);

const left: ReplanBriefInput = {
  intent: INTENT,
  plan: PlanSchema.parse([{ title: "Add the search endpoint", instructions: "Expose GET /books?author=." }]),
  step: 0,
  trunk: "main",
  gates,
  guidance,
  feedback: { kind: "run_failed", why: "it does not build" },
  runTimes,
};

const MIDDLE_PART =
  "What you plan again is part 2 of 3 of that request, and the other parts are carried out by other streams. The plan below is all of this part: plan what is left of it alone, and leave the rest of the request to them.";
const LAST_PART =
  "What you plan again is part 3 of 3 of that request, the last one. The other parts are carried out by other streams, and what they did is already in this folder. The plan below is all of this part: plan what is left of it alone, and nothing more of the request unless a review of this work found that it is still missing.";
const ROOM_OF_TODAY = "The stream has room for 20 more steps at most.";
const roomOfPart = (most: string) =>
  `The stream has room for ${most} at most: a longer plan is refused, so all that is left of this part goes into that many.`;

const newPlanBriefWith = (place: readonly string[], room: string) =>
  paragraphs(
    "You are planning again what is left of a piece of work in this repository. One of its steps was tried in every way there was and never passed, so that step and the steps after it get a new plan. You may read and run anything here, and change nothing.",
    `What is wanted:\n${INTENT}`,
    ...place,
    "The plan as it was:\n1. Add the search endpoint (failed)\nNone of its steps is done.",
    "The step that failed was asked like this:\nAdd the search endpoint\nExpose GET /books?author=.",
    "The last attempt at this step stopped and said: it does not build\nThe work of the last attempt is in this folder, not committed: `git diff` shows it. It is put aside before the first of the new steps starts.",
    CHECKS,
    HOW_TO_PLAN,
    toldOfOneRun("30 minutes"),
    DONE_BY_BOROS,
    `Answer with the steps that take the place of the step that failed and of every step after it, in the order they are carried out: smaller steps, or the same work asked rightly when the step asked for the wrong thing. Say what you took for granted where the request did not say.\n${room}`,
  );
const NEW_PLAN_BRIEF_OF_TODAY = newPlanBriefWith([], ROOM_OF_TODAY);

const WHAT_ASKS_FOR_A_NEW_PLAN: readonly Feedback[] = [
  { kind: "gate_failed", gate: "tests", detail: "1 failed" },
  { kind: "past_limit", why: "The run passed its time limit.", timeWentTo: "model" },
  { kind: "asked_by_analyst", why: "The step asks for too much." },
  {
    kind: "review_rejected",
    findings: [
      { path: "src/search.ts", problem: "It is slow.", evidence: "It took 9 seconds.", againstStep: 0 },
    ],
  },
];

describe("the brief of a new plan of a part of a request", () => {
  it.each([
    { which: "a middle part", part: middle, told: MIDDLE_PART },
    { which: "the last part", part: last, told: LAST_PART },
  ])(
    "says after the request that it plans $which alone, and at the end the most steps it may answer",
    ({ part, told }) => {
      expect(replanBriefOf({ ...left, part, maxStepsPerStream: 2 })).toBe(
        newPlanBriefWith([told], roomOfPart("2 more steps")),
      );
    },
  );

  it.each(WHAT_ASKS_FOR_A_NEW_PLAN)("says both too when $kind asked for the new plan", (feedback) => {
    const told = replanBriefOf({ ...left, feedback, part: middle, maxStepsPerStream: 3 });
    const today = replanBriefOf({ ...left, feedback });
    const request = `What is wanted:\n${INTENT}`;
    expect(today).toContain(ROOM_OF_TODAY);
    expect(told).toBe(
      today
        .replace(request, `${request}\n\n${MIDDLE_PART}`)
        .replace(ROOM_OF_TODAY, roomOfPart("3 more steps")),
    );
  });

  it.each([
    { limit: 1, step: 0, most: "1 more step" },
    { limit: 3, step: 17, most: "3 more steps" },
    { limit: 3, step: 18, most: "2 more steps" },
    { limit: 3, step: 19, most: "1 more step" },
  ])(
    "names $most under a limit of $limit when $step steps are done, since a stream holds 20 all the same",
    ({ limit, step, most }) => {
      const told = replanBriefOf({ ...left, step, part: middle, maxStepsPerStream: limit });
      expect(told.endsWith(`\n${roomOfPart(most)}`)).toBe(true);
    },
  );

  it.each([
    { which: "a middle part", part: middle, told: MIDDLE_PART },
    { which: "the last part", part: last, told: LAST_PART },
  ])(
    "says that it plans $which alone when the policy holds no limit too, and then has the room of any stream",
    ({ part, told }) => {
      const brief = newPlanBriefWith([told], ROOM_OF_TODAY);
      expect(replanBriefOf({ ...left, part })).toBe(brief);
      expect(replanBriefOf({ ...left, part, maxStepsPerStream: undefined })).toBe(brief);
    },
  );

  it("is what it was for a stream that is no part, whatever the limit", () => {
    for (const maxStepsPerStream of [undefined, 1, 20]) {
      expect(replanBriefOf({ ...left, maxStepsPerStream })).toBe(NEW_PLAN_BRIEF_OF_TODAY);
    }
  });
});
