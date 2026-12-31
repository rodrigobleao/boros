import type { Feedback } from "@boros/kernel";
import type { RunRequest } from "../agent/run-contract.ts";
import type { FailedAttempt } from "../log/history.ts";

type FeedbackPastLimit = Extract<Feedback, { kind: "past_limit" }>;
type TimeWentTo = FeedbackPastLimit["timeWentTo"];

const STOPPED_PAST_LIMIT = "passed its time limit and was stopped";

const WHERE_ITS_TIME_WENT: Readonly<Record<TimeWentTo, string>> = {
  commands: "most of its time went to commands and waiting, not to the work",
  model: "most of its time went to the model, not to commands and waiting",
  not_known: "where its time went is not known",
};

const WHY_STEP_IS_PLANNED_AGAIN: Readonly<Record<TimeWentTo, string>> = {
  commands: "A second run of one of its steps passed the time limit, as an earlier one had",
  model:
    "One of its steps was too large for one run: the run passed its time limit, with most of its time spent by the model",
  not_known: "A run of one of its steps passed its time limit, and where its time went is not known",
};

const GO_ON_FROM_THE_FOLDER = "Look at what is in this folder and go on from there.";

const CHECKS_ARE_RUN_AFTERWARDS =
  "Do not run those commands again, because the checks of the step are run for it after your run ends.";

const NOTHING_IS_RUN_AFTERWARDS = "Do not run those commands again.";

const RUN_ONLY_WHAT_TELLS = "Run only what tells you whether what you still change is right.";

const EARLIER_RUNS =
  "Earlier runs of this step that passed the time limit and were stopped, the oldest first:";

const GO_ON_AFTER_MAKING_ROOM =
  "Your session was cut short to make room for other work, and nothing you did was judged. Go on from where you stopped, and answer in the form that was asked.";

export function briefSessionThatOnlyReads(
  opening: string,
  { session }: Pick<RunRequest, "session">,
): Pick<RunRequest, "brief" | "session"> {
  if (session === undefined) return { brief: { opening } };
  return { brief: { opening, followUp: GO_ON_AFTER_MAKING_ROOM }, session };
}

export function describeEndOfRunPastLimit(timeWentTo: TimeWentTo): string {
  return `${STOPPED_PAST_LIMIT}, and ${WHERE_ITS_TIME_WENT[timeWentTo]}`;
}

export function describeWhyStepIsPlannedAgain({ timeWentTo }: FeedbackPastLimit): string {
  return WHY_STEP_IS_PLANNED_AGAIN[timeWentTo];
}

export function tellNextRunToGoOn(
  whoseRun: string,
  { timeWentTo }: FeedbackPastLimit,
  isStepChecked: boolean,
): string {
  if (timeWentTo !== "commands") return `${whoseRun} ${STOPPED_PAST_LIMIT}.\n${GO_ON_FROM_THE_FOLDER}`;
  const notAgain = isStepChecked ? CHECKS_ARE_RUN_AFTERWARDS : NOTHING_IS_RUN_AFTERWARDS;
  return [
    `${whoseRun} ${describeEndOfRunPastLimit(timeWentTo)}.`,
    GO_ON_FROM_THE_FOLDER,
    `${notAgain} ${RUN_ONLY_WHAT_TELLS}`,
  ].join("\n");
}

export function listEarlierRunsPastLimit(attempts: readonly FailedAttempt[], feedback: Feedback): string {
  const earlier = feedback.kind === "past_limit" ? attempts.slice(0, -1) : attempts;
  const lines = earlier.flatMap(({ attempt, by, stopped }) =>
    stopped.kind === "past_limit"
      ? [`- Attempt ${attempt}, by ${by}: ${WHERE_ITS_TIME_WENT[stopped.timeWentTo]}`]
      : [],
  );
  return lines.length === 0 ? "" : [EARLIER_RUNS, ...lines].join("\n");
}
