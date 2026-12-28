import { type Feedback, PlanSchema } from "@boros/kernel";
import { describe, expect, it } from "vitest";
import type { FailedAttempt } from "../../log/history.ts";
import { GateSpecSchema } from "../../project/project.ts";
import { type ReplanBriefInput, replanBriefOf } from "../../recovery/replan-brief.ts";
import { NO_RUN_IN_THE_LOG } from "../../testing/run-times.ts";
import { type BriefInput, briefOf } from "../brief.ts";

const gates = [GateSpecSchema.parse({ name: "tests", command: ["pnpm", "test"] })];
const step: BriefInput = {
  intent: "Let readers search the catalogue by author.",
  step: 0,
  steps: 1,
  title: "Add the search endpoint",
  instructions: "Expose GET /books?author= and cover it with a test.",
  gates,
  guidance: "Leave your changes uncommitted.\n",
};
const REPORT = "End with your report: whether the step is done";
const WHY = "The run passed its time limit of 60 minutes and was stopped.";

type TimeWentTo = Extract<Feedback, { kind: "past_limit" }>["timeWentTo"];
const pastLimit = (timeWentTo: TimeWentTo) => ({ kind: "past_limit", why: WHY, timeWentTo }) as const;

const briefAfter = (timeWentTo: TimeWentTo, input = step) =>
  briefOf({ ...input, continues: { interrupted: false, feedback: pastLimit(timeWentTo) } });

const wentToCommands = (whose: string, notAgain: string) =>
  [
    `${whose} passed its time limit and was stopped, and most of its time went to commands and waiting, not to the work.`,
    "Look at what is in this folder and go on from there.",
    `${notAgain} Run only what tells you whether what you still change is right.`,
  ].join("\n");
const RUN_FOR_IT =
  "Do not run those commands again, because the checks of the step are run for it after your run ends.";

describe("the brief of a run that goes on after one that passed its time limit", () => {
  it("says, when the time went to commands, that it did, to go on from the folder and not to run them again", () => {
    const { opening, followUp } = briefAfter("commands");
    expect(opening).toContain(
      `Leave your changes uncommitted.\n\n${wentToCommands("An earlier run of this step", RUN_FOR_IT)}\n\n${REPORT}`,
    );
    expect(followUp?.startsWith(`${wentToCommands("Your last run", RUN_FOR_IT)}\n\n${REPORT}`)).toBe(true);
  });

  it("says neither that the run gave up nor that its work was refused", () => {
    const { opening, followUp } = briefAfter("commands");
    for (const told of [opening, followUp]) expect(told).not.toMatch(/stopped and said|refused|did not pass/);
  });

  it("says that the checks are run for the step also when only the remote of the project has any, and judges every step", () => {
    const { opening, followUp } = briefAfter("commands", {
      ...step,
      gates: [],
      remoteChecks: { certain: [], everyStep: true },
    });
    for (const told of [opening, followUp]) expect(told).toContain(RUN_FOR_IT);
  });

  it.each([
    ["the project has none", {}],
    ["the remote judges only the whole change", { remoteChecks: { certain: [], everyStep: false } }],
  ])("promises no check when none runs on the step, since %s", (_why, checks) => {
    const { opening, followUp } = briefAfter("commands", { ...step, gates: [], ...checks });
    const notAgain = "Do not run those commands again.";
    expect(opening).toContain(`\n\n${wentToCommands("An earlier run of this step", notAgain)}\n\n`);
    expect(followUp?.startsWith(`${wentToCommands("Your last run", notAgain)}\n\n`)).toBe(true);
  });

  it.each(["model", "not_known"] as const)(
    "speaks of no commands when the time went elsewhere: %s",
    (timeWentTo) => {
      const { opening, followUp } = briefAfter(timeWentTo);
      const told =
        "passed its time limit and was stopped.\nLook at what is in this folder and go on from there.";
      expect(opening).toContain(`\n\nAn earlier run of this step ${told}\n\n${REPORT}`);
      expect(followUp?.startsWith(`Your last run ${told}\n\n${REPORT}`)).toBe(true);
    },
  );
});

const left: ReplanBriefInput = {
  intent: step.intent,
  plan: PlanSchema.parse([{ title: step.title, instructions: step.instructions }]),
  step: 0,
  trunk: "main",
  gates,
  guidance: "Use as few steps as the work has.\n",
  feedback: pastLimit("model"),
  runTimes: NO_RUN_IN_THE_LOG,
};
const HERE =
  "The work of the last attempt is in this folder, not committed: `git diff` shows it. It is put aside before the first of the new steps starts.";
const SMALLER_STEPS =
  "Answer with the steps that take the place of the step that failed and of every step after it, in the order they are carried out. Do not ask for the step that failed again as it was: ask for smaller steps in its place, each small enough to end well inside one run. Say what you took for granted where the request did not say.\nThe stream has room for 20 more steps at most.";
const EARLIER_RUNS =
  "Earlier runs of this step that passed the time limit and were stopped, the oldest first:";

const triedPastLimit = (attempt: number, timeWentTo: TimeWentTo): FailedAttempt => ({
  attempt,
  by: "fake",
  stopped: { kind: "past_limit", timeWentTo },
});
const refusedAttempt: FailedAttempt = {
  attempt: 1,
  by: "fake",
  stopped: { kind: "gate_failed", gate: "tests", detail: "expected 2, got 3" },
};

describe("the brief of a new plan after a run that passed its time limit", () => {
  it.each([
    {
      timeWentTo: "model",
      reason:
        "One of its steps was too large for one run: the run passed its time limit, with most of its time spent by the model",
      where: "most of its time went to the model, not to commands and waiting",
    },
    {
      timeWentTo: "commands",
      reason: "A second run of one of its steps passed the time limit, as an earlier one had",
      where: "most of its time went to commands and waiting, not to the work",
    },
    {
      timeWentTo: "not_known",
      reason: "A run of one of its steps passed its time limit, and where its time went is not known",
      where: "where its time went is not known",
    },
  ] as const)(
    "gives the true reason and asks for smaller steps when the time went to: $timeWentTo",
    ({ timeWentTo, reason, where }) => {
      const told = replanBriefOf({ ...left, feedback: pastLimit(timeWentTo) });
      expect(
        told.startsWith(
          `You are planning again what is left of a piece of work in this repository. ${reason}, so that step and the steps after it get a new plan. You may read and run anything here, and change nothing.\n\n`,
        ),
      ).toBe(true);
      expect(told).toContain(
        `\n\nThe last attempt at this step passed its time limit and was stopped, and ${where}. Its runtime said: ${WHY}\n${HERE}\n\nWhen a step is done`,
      );
      expect(told.endsWith(`\n\n${SMALLER_STEPS}`)).toBe(true);
      expect(told).not.toMatch(/tried in every way|the same work asked rightly/);
    },
  );

  it("lists the runs before the last one that passed the limit too, with where their time went", () => {
    const last = triedPastLimit(1, "model");
    const attempts = [refusedAttempt, triedPastLimit(2, "commands"), triedPastLimit(1, "not_known"), last];
    expect(replanBriefOf({ ...left, attempts })).toContain(
      `${HERE}\n\n${EARLIER_RUNS}\n- Attempt 2, by fake: most of its time went to commands and waiting, not to the work\n- Attempt 1, by fake: where its time went is not known\n\nWhen a step is done`,
    );
    expect(replanBriefOf({ ...left, attempts: [refusedAttempt, last] })).not.toContain(EARLIER_RUNS);
  });

  it("lists them also when something else stopped the last attempt, and then asks as after any other failure", () => {
    const feedback = { kind: "gate_failed", gate: "tests", detail: "expected 2, got 3" } as const;
    const attempts = [refusedAttempt, triedPastLimit(2, "not_known")];
    const told = replanBriefOf({ ...left, feedback, attempts });
    expect(told).toContain(
      `${HERE}\n\n${EARLIER_RUNS}\n- Attempt 2, by fake: where its time went is not known\n\nWhen a step is done`,
    );
    expect(told).toContain("One of its steps was tried in every way there was and never passed");
    expect(told).toContain("smaller steps, or the same work asked rightly");
  });
});
