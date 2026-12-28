export const FRAME_TOLD_AT_LADDER_END =
  "You are the analyst of a piece of work in this repository. The step that the work is at used every try it had, and none of them passed. The work stops for a person unless you say otherwise, and no run of it starts until you answer. Others carry out its steps. You may read and run anything here, and change nothing: the folder is as the last run left it.";

export const NOTHING_MOVED_TOLD_AT_LADDER_END =
  "Nothing moved since the last answer of an analyst that was taken, or since the work was planned when there was none: no step was done, no finding of a review was closed, no check that refused the work passes now, and no refusal was of other lines than every earlier one of its step.";

export const HOW_TO_GO_ON_TOLD_AT_LADDER_END = [
  "Answer `go_on`, `replan` or `stop`.",
  "`go_on`: the step gets its attempts anew, as when a person takes the work up again, and the work goes on as it is planned. It is the answer when the tries were getting somewhere: each round was refused on other lines than the one before, or only a clash with the trunk is left. Say why in a sentence or two. You are asked again when the new attempts are used up too, and it is not taken twice in a row after the same refusal of the same lines.",
];

export const HOW_TO_REPLAN_OR_STOP_TOLD_AT_LADDER_END = [
  "`replan`: the step that the work is at and every step after it are planned again, when it is what they ask that keeps the work from passing. Give the reason in one sentence: a planner reads it, and answers with the new steps. The steps that are done stay as they are, and what the runs of this step left in the folder is put aside. It is refused when every step is done, since nothing is left to plan.",
  "`stop`: the work stops here for a person, when neither more attempts nor a new plan would get it to pass. Give the reason in one sentence: it is what that person will read. No run starts after it, the branch and the folder of the work are kept, and only a person takes it up again.",
];
