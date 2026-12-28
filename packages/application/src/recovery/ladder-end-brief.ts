import type { Effect } from "@boros/kernel";
import { clipTo } from "../agent/ask-runtime.ts";
import { failureTold } from "../briefs/earlier-tries-told.ts";
import { describeRefusal, WORK_OF_LAST_ATTEMPT_IS_HERE } from "../briefs/failures-told.ts";
import { countWithNoun, oneLine } from "../shared/text.ts";
import {
  describeAnswerNotTaken,
  describePlanWithState,
  describeRounds,
  describeStepsLeft,
  describeWhyRepaired,
  listLatestOfKind,
  listWhatMoved,
  ONLY_REPAIR_IS_LEFT,
  SINCE_LAST_ANSWER,
} from "./analyst-brief.ts";
import type { AnalyzedWork } from "./analyzed-work.ts";
import { listFilesTold } from "./rounds.ts";

type AskAtLadderEnd = Extract<Effect, { kind: "AnalyzeLadderEnd" }>;
type RefusalThatMoved = AskAtLadderEnd["moved"]["refusals"][number];

export type LadderEndBriefInput = Pick<
  AskAtLadderEnd,
  "intent" | "step" | "feedback" | "moved" | "goOn" | "refused"
> & { readonly work: AnalyzedWork };

const FRAME =
  "You are the analyst of a piece of work in this repository. The step that the work is at used every try it had, and none of them passed. The work stops for a person unless you say otherwise, and no run of it starts until you answer. Others carry out its steps. You may read and run anything here, and change nothing: the folder is as the last run left it.";

// why: the lines of a refusal are as many as a check printed, and the brief names the refusals of many rounds; held by "the largest brief of an analyst at the end of the ladder parses as a run request with the longest plan, the longest history and the longest refusals there can be"
export const MAX_REFUSAL_THAT_MOVED_CHARS = 600;

const NOTHING_MOVED = `Nothing moved ${SINCE_LAST_ANSWER}: no step was done, no finding of a review was closed, no check that refused the work passes now, and no refusal was of other lines than every earlier one of its step.`;

const WHY_NO_GO_ON: Readonly<Record<Exclude<AskAtLadderEnd["goOn"], "may_be_answered">, string>> = {
  nothing_moved: "You may not answer `go_on`, because nothing moved.",
  let_go_on_already:
    "You may not answer `go_on`, because the last answer to this question was to go on, after this same refusal of the same lines.",
};

const HOW_TO_GO_ON =
  "`go_on`: the step gets its attempts anew, as when a person takes the work up again, and the work goes on as it is planned. It is the answer when the tries were getting somewhere: each round was refused on other lines than the one before, or only a clash with the trunk is left. Say why in a sentence or two. You are asked again when the new attempts are used up too, and it is not taken twice in a row after the same refusal of the same lines.";

const HOW_TO_REPLAN_OR_STOP = [
  "`replan`: the step that the work is at and every step after it are planned again, when it is what they ask that keeps the work from passing. Give the reason in one sentence: a planner reads it, and answers with the new steps. The steps that are done stay as they are, and what the runs of this step left in the folder is put aside. It is refused when every step is done, since nothing is left to plan.",
  "`stop`: the work stops here for a person, when neither more attempts nor a new plan would get it to pass. Give the reason in one sentence: it is what that person will read. No run starts after it, the branch and the folder of the work are kept, and only a person takes it up again.",
];

function describeWorkLeft({ step, feedback, work }: LadderEndBriefInput): string {
  const { plan, repairedFor, judgeOfChange } = work;
  if (repairedFor === undefined) return describeStepsLeft(step, plan.length);
  if (repairedFor.kind === feedback.kind) return ONLY_REPAIR_IS_LEFT;
  return `${ONLY_REPAIR_IS_LEFT} ${describeWhyRepaired(repairedFor, judgeOfChange)}`;
}

function describeFilesOfClash(feedback: AskAtLadderEnd["feedback"]): string[] {
  if (feedback.kind !== "conflict" || feedback.clashing === undefined) return [];
  const { count, paths } = feedback.clashing;
  return [`The two clash in ${countWithNoun(count, "file")}:`, ...listFilesTold(paths, count)];
}

function describeWhatStandsNow({
  feedback,
  work: { refusal, isWorkInFolder, judgeOfChange },
}: LadderEndBriefInput): string[] {
  const failure = `What stands against the work now is the failure of its last try. ${failureTold(feedback, judgeOfChange)}`;
  const isToldAlready = refusal === undefined || feedback.kind === "gate_failed";
  return [
    [failure, ...describeFilesOfClash(feedback)].join("\n"),
    ...(isToldAlready ? [] : [`The last refusal of a check still stands too. ${describeRefusal(refusal)}`]),
    ...(isWorkInFolder ? [WORK_OF_LAST_ATTEMPT_IS_HERE] : []),
  ];
}

function nameRefusalThatMoved(refusal: RefusalThatMoved): string {
  const who = refusal.kind === "gate" ? `The check ${refusal.gate}` : "A clash with the trunk";
  const lines = refusal.lines.length === 0 ? "it named no line" : refusal.lines.join(", ");
  return clipTo(oneLine(`${who}, at step ${refusal.step + 1}: ${lines}`), MAX_REFUSAL_THAT_MOVED_CHARS);
}

function describeWhatMovedAtLadderEnd({ moved, goOn }: LadderEndBriefInput): string {
  if (goOn === "nothing_moved") return NOTHING_MOVED;
  return [
    ...listWhatMoved(moved),
    listLatestOfKind(
      "Refusals of other lines than every earlier one of their step",
      moved.refusals.map(nameRefusalThatMoved),
    ),
  ].join("\n");
}

export function writeLadderEndBrief(input: LadderEndBriefInput): string {
  const { intent, work, refused, goOn } = input;
  return [
    FRAME,
    `The goal of the whole work:\n${intent}`,
    describePlanWithState(input),
    describeRounds(work.rounds),
    describeWorkLeft(input),
    ...describeWhatStandsNow(input),
    describeWhatMovedAtLadderEnd(input),
    ...describeAnswerNotTaken(refused),
    ...(goOn === "may_be_answered"
      ? ["Answer `go_on`, `replan` or `stop`.", HOW_TO_GO_ON]
      : [WHY_NO_GO_ON[goOn], "Answer `replan` or `stop`."]),
    ...HOW_TO_REPLAN_OR_STOP,
  ].join("\n\n");
}
