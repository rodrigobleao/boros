import {
  type Diagnosis,
  type Feedback,
  type Finding,
  type GateFailure,
  MAX_STEPS,
  type Plan,
} from "@boros/kernel";
import { clipTo } from "./ask-runtime.ts";
import { commandsOf } from "./brief.ts";
import { type CommentRule, describeCommentRule } from "./comment-rule.ts";
import { diagnosisTold } from "./diagnosis-told.ts";
import { DONE_BY_BOROS } from "./done-by-boros.ts";
import { failureTold, refusalsTold } from "./earlier-tries-told.ts";
import { listFindingsWithEvidence } from "./findings-told.ts";
import type { FailedAttempt } from "./history.ts";
import { describeWhyStepIsPlannedAgain, listEarlierRunsPastLimit } from "./past-limit-told.ts";
import { STEPS_FOLLOW_COMMENT_RULE } from "./plan-brief.ts";
import type { GateSpec } from "./project.ts";
import { listStepsByNumber, tellHowToSeeEveryStep } from "./refused-once-committed.ts";
import type { RunTimes } from "./run-times.ts";
import { describeWhatFitsOneRun } from "./run-times-told.ts";

export type ReplanBriefInput = {
  readonly intent: string;
  /** The plan as it was, whole. */
  readonly plan: Plan;
  readonly step: number;
  readonly trunk: string;
  readonly gates: readonly GateSpec[];
  /** How to plan here: the text of the `plan` skill. */
  readonly guidance: string;
  readonly feedback: Feedback;
  readonly diagnosis?: Diagnosis | undefined;
  /** What the gates answered to the attempts at the step, each distinct refusal once. */
  readonly refusals?: readonly GateFailure[] | undefined;
  readonly attempts?: readonly FailedAttempt[] | undefined;
  readonly commentRule?: CommentRule | undefined;
  readonly runTimes: RunTimes;
};

/**
 * The most that is shown of the instructions of the step that failed. A step is at most twenty
 * thousand characters, and the brief holds the plan, the failure and the diagnosis besides.
 */
const MAX_FAILED_STEP_CHARS = 12_000;

/** The most that is shown of each step that was never started: enough to know what it was for. */
const MAX_LATER_STEP_CHARS = 600;

const TRIED_IN_EVERY_WAY = "One of its steps was tried in every way there was and never passed";

const LEFT_OUT_OF_REACH =
  "The only work left in one of its steps is outside what a run may change, so no other try would finish it";

const NO_CHECKS = "No automatic check runs on the steps of this project.";

const CHECKS = "When a step is done, these checks of the project run on it, and every one has to pass:";

const HERE =
  "The work of the last attempt is in this folder, not committed: `git diff` shows it. It is put aside before the first of the new steps starts.";

const ANSWER =
  "Answer with the steps that take the place of the step that failed and of every step after it, in the order they are carried out: smaller steps, or the same work asked rightly when the step asked for the wrong thing. Say what you took for granted where the request did not say.";

const ANSWER_WITH_STEPS_THAT_FIT_A_RUN =
  "Answer with the steps that take the place of the step that failed and of every step after it, in the order they are carried out. Do not ask for the step that failed again as it was: ask for smaller steps in its place, each small enough to end well inside one run. Say what you took for granted where the request did not say.";

function describeWhyWorkIsPlannedAgain(feedback: Feedback): string {
  switch (feedback.kind) {
    case "out_of_reach":
      return LEFT_OUT_OF_REACH;
    case "past_limit":
      return describeWhyStepIsPlannedAgain(feedback);
    default:
      return TRIED_IN_EVERY_WAY;
  }
}

function describeWorkPlannedAgain(feedback: Feedback): string {
  return `You are planning again what is left of a piece of work in this repository. ${describeWhyWorkIsPlannedAgain(feedback)}, so that step and the steps after it get a new plan. You may read and run anything here, and change nothing.`;
}

/** What each step of the plan was, and what became of it: done, failed, or never started. */
function planTold(plan: Plan, failed: number): string {
  const lines = plan.map(({ title }, index) => {
    const state = index < failed ? "done and committed" : index === failed ? "failed" : "not started";
    return `${index + 1}. ${title} (${state})`;
  });
  return ["The plan as it was:", ...lines].join("\n");
}

function laterTold(plan: Plan, failed: number): string {
  const later = plan.slice(failed + 1);
  if (later.length === 0) return "";
  const told = later.map(
    ({ title, instructions }) => `${title}\n${clipTo(instructions, MAX_LATER_STEP_CHARS)}`,
  );
  return ["The steps after it, which were asked like this and are planned again too:", ...told].join("\n\n");
}

type ReplanBriefParts = {
  readonly frame: string;
  readonly whatHappened: readonly string[];
  readonly answer: string;
};

function showStepAsAsked(plan: Plan, step: number): string {
  return plan
    .slice(step, step + 1)
    .map(({ title, instructions }) => `${title}\n${clipTo(instructions, MAX_FAILED_STEP_CHARS)}`)
    .join("");
}

function describeStepThatFailed(input: ReplanBriefInput): ReplanBriefParts {
  const { plan, step, feedback } = input;
  const sealed =
    step === 0
      ? "None of its steps is done."
      : "The steps that are done stay as they are, and are not planned again.";
  return {
    frame: describeWorkPlannedAgain(feedback),
    whatHappened: [
      `${planTold(plan, step)}\n${sealed}`,
      `The step that failed was asked like this:\n${showStepAsAsked(plan, step)}`,
      laterTold(plan, step),
      `${failureTold(feedback)}\n${HERE}`,
      listEarlierRunsPastLimit(input.attempts ?? [], feedback),
      refusalsTold(input.refusals ?? [], feedback),
      diagnosisTold(input.diagnosis),
    ],
    answer: feedback.kind === "past_limit" ? ANSWER_WITH_STEPS_THAT_FIT_A_RUN : ANSWER,
  };
}

const FRAME_OF_REVIEWED_CHANGE =
  "You are planning again a part of a piece of work in this repository. Every step of it is done and committed, and a review of the whole found that one of them was wrongly asked, so that step and the steps after it get a new plan. You may read and run anything here, and change nothing.";

function listCommittedSteps(plan: Plan, step: number): string {
  const kept =
    step === 0 ? [] : [`The steps before step ${step + 1} stay as they are, and are not planned again.`];
  return [
    "The plan as it was, with every step done and committed:",
    ...listStepsByNumber(plan),
    ...kept,
  ].join("\n");
}

function describeReviewedChange(
  { plan, step, trunk }: ReplanBriefInput,
  findings: readonly Finding[],
): ReplanBriefParts {
  const wronglyAsked = `step ${step + 1}`;
  return {
    frame: FRAME_OF_REVIEWED_CHANGE,
    whatHappened: [
      listCommittedSteps(plan, step),
      `${tellHowToSeeEveryStep(trunk)}\nIt stays on the branch, and the first of the new steps starts from it.`,
      `The review found that ${wronglyAsked} asks for what a rule of the repository forbids. These are all the problems it found:\n${listFindingsWithEvidence(findings)}`,
      `What ${wronglyAsked} asked:\n${showStepAsAsked(plan, step)}`,
      laterTold(plan, step),
    ],
    answer: `Answer with the steps that take the place of ${wronglyAsked} and of every step after it, in the order they are carried out. They start from the committed work, so they correct it and do not do it again: ask only for what has to change in it. Ask for nothing that the rule forbids, and have every other problem that the review found settled too. Say what you took for granted where the request did not say.`,
  };
}

export function replanBriefOf(input: ReplanBriefInput): string {
  const { intent, step, gates, guidance, feedback } = input;
  const { frame, whatHappened, answer } =
    feedback.kind === "review_rejected"
      ? describeReviewedChange(input, feedback.findings)
      : describeStepThatFailed(input);
  const checks = gates.length === 0 ? NO_CHECKS : [CHECKS, ...commandsOf(gates)].join("\n");
  return [
    frame,
    `What is wanted:\n${intent}`,
    ...whatHappened,
    checks,
    guidance.trim(),
    describeCommentRule(input.commentRule, STEPS_FOLLOW_COMMENT_RULE),
    describeWhatFitsOneRun(input.runTimes),
    DONE_BY_BOROS,
    `${answer}\nThe stream has room for ${MAX_STEPS - step} more steps at most.`,
  ]
    .filter((part) => part.length > 0)
    .join("\n\n");
}
