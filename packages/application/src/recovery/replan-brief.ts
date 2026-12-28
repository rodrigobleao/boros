import {
  type Diagnosis,
  type Feedback,
  type Finding,
  type GateFailure,
  MAX_STEPS,
  type PartOfRequest,
  type Plan,
  type StepFailure,
} from "@boros/kernel";
import { clipTo } from "../agent/ask-runtime.ts";
import type { RunTimes } from "../agent/run-times.ts";
import { commandsOf } from "../briefs/brief.ts";
import { type CommentRule, describeCommentRule } from "../briefs/comment-rule.ts";
import { diagnosisTold } from "../briefs/diagnosis-told.ts";
import { DONE_BY_BOROS } from "../briefs/done-by-boros.ts";
import { failureTold, refusalsTold } from "../briefs/earlier-tries-told.ts";
import { listFindingsWithEvidence } from "../briefs/findings-told.ts";
import { isLastPart } from "../briefs/part-told.ts";
import { describeWhyStepIsPlannedAgain, listEarlierRunsPastLimit } from "../briefs/past-limit-told.ts";
import { listStepsByNumber, tellHowToSeeEveryStep } from "../briefs/refused-once-committed.ts";
import { describeWhatFitsOneRun } from "../briefs/run-times-told.ts";
import type { FailedAttempt } from "../log/history.ts";
import { STEPS_FOLLOW_COMMENT_RULE } from "../planning/plan-brief.ts";
import type { GateSpec } from "../project/project.ts";
import { countWithNoun } from "../shared/text.ts";

export type ReplanBriefInput = {
  readonly intent: string;
  /** The plan as it was, whole. */
  readonly plan: Plan;
  readonly step: number;
  readonly part?: PartOfRequest | undefined;
  readonly maxStepsPerStream?: number | undefined;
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

function describeWhyWorkIsPlannedAgain(failure: StepFailure): string {
  switch (failure.kind) {
    case "out_of_reach":
      return LEFT_OUT_OF_REACH;
    case "past_limit":
      return describeWhyStepIsPlannedAgain(failure);
    default:
      return TRIED_IN_EVERY_WAY;
  }
}

function describeWorkPlannedAgain(failure: StepFailure): string {
  return `You are planning again what is left of a piece of work in this repository. ${describeWhyWorkIsPlannedAgain(failure)}, so that step and the steps after it get a new plan. You may read and run anything here, and change nothing.`;
}

export function describeStateOfStep(index: number, stepAtWork: number, stateAtWork: string): string {
  if (index < stepAtWork) return "done and committed";
  return index === stepAtWork ? stateAtWork : "not started";
}

function listStepsWithTheirState(plan: Plan, step: number, stateOfStep: string): string {
  const lines = plan.map(
    ({ title }, index) => `${index + 1}. ${title} (${describeStateOfStep(index, step, stateOfStep)})`,
  );
  const sealed =
    step === 0
      ? "None of its steps is done."
      : "The steps that are done stay as they are, and are not planned again.";
  return ["The plan as it was:", ...lines, sealed].join("\n");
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

function describeStepThatFailed(input: ReplanBriefInput, failure: StepFailure): ReplanBriefParts {
  const { plan, step } = input;
  return {
    frame: describeWorkPlannedAgain(failure),
    whatHappened: [
      listStepsWithTheirState(plan, step, "failed"),
      `The step that failed was asked like this:\n${showStepAsAsked(plan, step)}`,
      laterTold(plan, step),
      `${failureTold(failure)}\n${HERE}`,
      listEarlierRunsPastLimit(input.attempts ?? [], failure),
      refusalsTold(input.refusals ?? [], failure),
      diagnosisTold(input.diagnosis),
    ],
    answer: failure.kind === "past_limit" ? ANSWER_WITH_STEPS_THAT_FIT_A_RUN : ANSWER,
  };
}

function tellWhyAnalystAskedForPlan(why: string): string {
  return `Why the analyst asked for a new plan:\n${why}`;
}

const FRAME_OF_WORK_AT_LADDER_END =
  "You are planning again what is left of a piece of work in this repository. One of its steps used every try it had and never passed, and an analyst that read the work asked for a new plan of the rest, so that step and the steps after it get a new plan. You may read and run anything here, and change nothing.";

function describeWorkAtLadderEnd(
  input: ReplanBriefInput,
  why: string,
  ladderEndedOn: StepFailure,
): ReplanBriefParts {
  const { whatHappened, answer } = describeStepThatFailed(input, ladderEndedOn);
  return {
    frame: FRAME_OF_WORK_AT_LADDER_END,
    whatHappened: [tellWhyAnalystAskedForPlan(why), ...whatHappened],
    answer,
  };
}

const FRAME_OF_WORK_PAST_FORECAST =
  "You are planning again what is left of a piece of work in this repository. The work has cost more than was forecast, and an analyst that read it asked for a new plan of the rest, so the step that the work is at and the steps after it get a new plan. You may read and run anything here, and change nothing.";

const LEFT_BY_RUNS_OF_STEP =
  "What earlier runs of this step left, when there was one, is in this folder, not committed: `git status` and `git diff` show it. It is put aside before the first of the new steps starts.";

const ANSWER_PAST_FORECAST =
  "Answer with the steps that take the place of the step that the work is at and of every step after it, in the order they are carried out. Say what you took for granted where the request did not say.";

function describeWorkPastForecast(input: ReplanBriefInput, why: string): ReplanBriefParts {
  const { plan, step } = input;
  return {
    frame: FRAME_OF_WORK_PAST_FORECAST,
    whatHappened: [
      tellWhyAnalystAskedForPlan(why),
      listStepsWithTheirState(plan, step, "the work is at this step"),
      `The step that the work is at was asked like this:\n${showStepAsAsked(plan, step)}`,
      laterTold(plan, step),
      LEFT_BY_RUNS_OF_STEP,
      listEarlierRunsPastLimit(input.attempts ?? [], input.feedback),
      refusalsTold(input.refusals ?? []),
      diagnosisTold(input.diagnosis),
    ],
    answer: ANSWER_PAST_FORECAST,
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

function describeWhyPlannedAgain(input: ReplanBriefInput): ReplanBriefParts {
  const { feedback } = input;
  switch (feedback.kind) {
    case "review_rejected":
      return describeReviewedChange(input, feedback.findings);
    case "asked_by_analyst":
      return feedback.ladderEndedOn === undefined
        ? describeWorkPastForecast(input, feedback.why)
        : describeWorkAtLadderEnd(input, feedback.why, feedback.ladderEndedOn);
    case "run_failed":
    case "out_of_reach":
    case "past_limit":
    case "gate_failed":
    case "conflict":
    case "broken_after_rebase":
    case "change_refused":
      return describeStepThatFailed(input, feedback);
  }
}

function tellPlannerOfPart(part: PartOfRequest | undefined): string {
  if (part === undefined) return "";
  const place = `What you plan again is part ${part.number} of ${part.count} of that request`;
  const alone = "The plan below is all of this part: plan what is left of it alone";
  if (!isLastPart(part))
    return `${place}, and the other parts are carried out by other streams. ${alone}, and leave the rest of the request to them.`;
  return `${place}, the last one. The other parts are carried out by other streams, and what they did is already in this folder. ${alone}, and nothing more of the request unless a review of this work found that it is still missing.`;
}

function describeRoomForNewSteps({ step, part, maxStepsPerStream }: ReplanBriefInput): string {
  const room = MAX_STEPS - step;
  if (part === undefined || maxStepsPerStream === undefined) {
    return `The stream has room for ${room} more steps at most.`;
  }
  const roomOfPart = countWithNoun(Math.min(room, maxStepsPerStream), "more step");
  return `The stream has room for ${roomOfPart} at most: a longer plan is refused, so all that is left of this part goes into that many.`;
}

export function replanBriefOf(input: ReplanBriefInput): string {
  const { intent, gates, guidance } = input;
  const { frame, whatHappened, answer } = describeWhyPlannedAgain(input);
  const checks = gates.length === 0 ? NO_CHECKS : [CHECKS, ...commandsOf(gates)].join("\n");
  return [
    frame,
    `What is wanted:\n${intent}`,
    tellPlannerOfPart(input.part),
    ...whatHappened,
    checks,
    guidance.trim(),
    describeCommentRule(input.commentRule, STEPS_FOLLOW_COMMENT_RULE),
    describeWhatFitsOneRun(input.runTimes),
    DONE_BY_BOROS,
    `${answer}\n${describeRoomForNewSteps(input)}`,
  ]
    .filter((part) => part.length > 0)
    .join("\n\n");
}
