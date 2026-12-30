import { MAX_REVIEWED_PLAN_INSTRUCTIONS_CHARS, MAX_STEPS } from "@boros/kernel";
import type { RunTimes } from "../agent/run-times.ts";
import { commandsOf } from "../briefs/brief.ts";
import { type CommentRule, describeCommentRule } from "../briefs/comment-rule.ts";
import { DONE_BY_BOROS } from "../briefs/done-by-boros.ts";
import { describeWhatFitsOneRun } from "../briefs/run-times-told.ts";
import type { GateSpec } from "../project/project.ts";
import { countWithNoun } from "../shared/text.ts";

export type PlanBriefInput = {
  readonly intent: string;
  readonly designNotes?: string | undefined;
  readonly gates: readonly GateSpec[];
  /** How to plan here: the text of the `plan` skill. */
  readonly guidance: string;
  /** The map of the project, when the project asks for one and it could be made. */
  readonly map?: string | undefined;
  readonly commentRule?: CommentRule | undefined;
  readonly runTimes: RunTimes;
  readonly maxStepsPerStream?: number | undefined;
};

const FRAME =
  "You are planning a piece of work in this repository before anyone starts it. You may read and run anything here, and change nothing.";

const NO_CHECKS = "No automatic check runs on the steps of this project.";

const CHECKS = "When a step is done, these checks of the project run on it, and every one has to pass:";

const MAP =
  "A map of the project, made by a program from the files of this folder at this moment, so nothing in it is out of date. Start from it instead of listing the folder:";

export const STEPS_FOLLOW_COMMENT_RULE =
  "The steps follow this rule: no step asks for a comment that it does not allow. Where a comment would hold a promise or a reason, the step asks for a test that holds it.";

const WHAT_A_STREAM_HOLDS = `A stream holds ${MAX_STEPS} steps at most: a longer plan is refused, and work that needs more is more than one stream.`;

const WHO_READS_A_STEP = [
  `A reviewer is shown a plan whole up to ${MAX_REVIEWED_PLAN_INSTRUCTIONS_CHARS} characters of instructions in all; in a longer one the longest steps lose their end, so put early in the instructions of a step whatever must hold in review.`,
  "Whoever carries out a step is shown the request, as the goal of the whole work, and that step: not the other steps of the plan.",
];

function describeDivisionOfLongerPlan(maxStepsPerStream: number | undefined): string[] {
  if (maxStepsPerStream === undefined || maxStepsPerStream === MAX_STEPS) return [];
  const most = countWithNoun(maxStepsPerStream, "step");
  return [
    `A plan of more than ${most} is cut in its order into streams of at most ${most}, each filled before the next one, and each reviewed and taken into the trunk alone and in order. So what each of those streams holds has to stand in the trunk by itself.`,
  ];
}

const ANSWER =
  "Answer with the steps, in the order they are carried out, and with what you took for granted where the request did not say.";

/**
 * What a planner is told. It says what is wanted and how each step will be judged, and leaves the
 * reading of the repository to the planner, with a map to start from when there is one. The map
 * comes before how to plan, so that the last thing read is what to do with it.
 */
export function planBriefOf(input: PlanBriefInput): string {
  const { intent, gates, guidance, map } = input;
  const checks = gates.length === 0 ? NO_CHECKS : [CHECKS, ...commandsOf(gates)].join("\n");
  const mapped = map === undefined ? "" : `${MAP}\n${map}`;
  const readers = [
    WHAT_A_STREAM_HOLDS,
    ...describeDivisionOfLongerPlan(input.maxStepsPerStream),
    ...WHO_READS_A_STEP,
  ].join("\n");
  return [
    FRAME,
    `What is wanted:\n${intent}`,
    checks,
    mapped,
    guidance.trim(),
    input.designNotes ?? "",
    describeCommentRule(input.commentRule, STEPS_FOLLOW_COMMENT_RULE),
    readers,
    describeWhatFitsOneRun(input.runTimes),
    DONE_BY_BOROS,
    ANSWER,
  ]
    .filter((part) => part.length > 0)
    .join("\n\n");
}
