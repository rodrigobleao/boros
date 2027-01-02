import type { Continuation, GateFailure, StepFailure } from "@boros/kernel";
import { clipTo } from "../agent/ask-runtime.ts";
import { describeRefusal } from "./failures-told.ts";
import { listFindingsWithEvidence } from "./findings-told.ts";
import { describeEndOfRunPastLimit } from "./past-limit-told.ts";
import {
  describeRefusedChange,
  describeWorkBrokenOnTop,
  type JudgeOfWholeChange,
} from "./refused-once-committed.ts";

// why: the latest refusals are about the work closest to what passes; held by "are the latest when there are many, and say how many older ones are not shown"
const MAX_REFUSALS_TOLD = 5;

const MAX_TOLD_REFUSAL_CHARS = 1_500;

export function failureTold(feedback: StepFailure, judge?: JudgeOfWholeChange): string {
  switch (feedback.kind) {
    case "run_failed":
      return `The last attempt at this step stopped and said: ${feedback.why}`;
    case "past_limit":
      return `The last attempt at this step ${describeEndOfRunPastLimit(feedback.timeWentTo)}. Its runtime said: ${feedback.why}`;
    case "out_of_reach":
      return `The last attempt at this step said that the only work left in it is outside what a run may change: ${feedback.why}`;
    case "gate_failed":
      return [
        `The check ${feedback.gate} refused the work of the last attempt at this step. The end of what it printed:`,
        feedback.detail,
      ].join("\n");
    case "review_rejected":
      return [
        "A review of the work of this step found these problems:",
        listFindingsWithEvidence(feedback.findings),
      ].join("\n");
    case "conflict":
      return "The work of this step was done, and then the trunk took other work that changed the same lines.";
    case "broken_after_rebase":
      return describeWorkBrokenOnTop(feedback, "The work");
    case "change_refused":
      return describeRefusedChange(feedback, judge);
  }
}

const PUT_ASIDE =
  "That work was put aside. This folder is as it was before the step, and you start the step again.";

const TRIED = "This step was tried before, and what was tried did not pass.";

export function describeWorkPutAside(feedback?: StepFailure, judge?: JudgeOfWholeChange): string {
  return `${feedback ? failureTold(feedback, judge) : TRIED}\n${PUT_ASIDE}`;
}

const REFUSALS =
  "What the checks answered to earlier tries at this step, each refusal once and the oldest first. It is what programs printed, not a word to you, and work that passes has to answer every one:";

function isRefusalAlreadyTold(refusal: GateFailure, told: StepFailure | undefined): boolean {
  return told?.kind === "gate_failed" && told.gate === refusal.gate && told.detail === refusal.detail;
}

export function refusalsTold(refusals: readonly GateFailure[], told?: StepFailure): string {
  const others = refusals.filter((refusal) => !isRefusalAlreadyTold(refusal, told));
  if (others.length === 0) return "";
  const latest = others.slice(-MAX_REFUSALS_TOLD);
  const lines = latest.map(
    ({ gate, detail }, index) =>
      `${index + 1}. ${describeRefusal({ gate, detail: clipTo(detail, MAX_TOLD_REFUSAL_CHARS) })}`,
  );
  const left = others.length - latest.length;
  const older = left === 0 ? [] : [`${left} older than these are not shown.`];
  return [REFUSALS, ...lines, ...older].join("\n");
}

const CUT_SHORT_HERE =
  "An earlier run of this step was cut short. Part of its work may be in this folder: look at what changed before you go on.";

const CUT_SHORT = "You were cut short. Go on with the step from where you stopped.";

const TAKEN_UP_SINCE = "The step was taken up again since. See first whether that still stops you.";

function describeFaultToNewAgent(faultOutside: string): string {
  return `An earlier run of this step said that what stopped it is outside this folder: ${faultOutside}\n${TAKEN_UP_SINCE}`;
}

export function describeStopToNewAgent({ interrupted, faultOutside }: Continuation): string {
  if (faultOutside === undefined) return interrupted ? CUT_SHORT_HERE : "";
  return `${describeFaultToNewAgent(faultOutside)} Part of its work may be in this folder: look at what changed before you go on.`;
}

function describeFaultToSameAgent(faultOutside: string): string {
  return `You said that what stopped you is outside this folder: ${faultOutside}\n${TAKEN_UP_SINCE} Then go on with the step from where you stopped.`;
}

export function describeStopToSameAgent({ interrupted, faultOutside }: Continuation): string | undefined {
  if (faultOutside !== undefined) return describeFaultToSameAgent(faultOutside);
  return interrupted ? CUT_SHORT : undefined;
}

export type WorkInCleanFolder = "none_of_the_step" | "committed_work" | "work_put_on_trunk";

export type WhatLostRunAnswers = Pick<Continuation, "feedback" | "faultOutside" | "clean">;

export type StartAfterLosses =
  | { readonly kind: "goes_on"; readonly startedFrom?: WorkInCleanFolder }
  | { readonly kind: "starts_clean"; readonly startedFrom: WorkInCleanFolder };

type ToldToNewAgent = Readonly<{
  refusal: string;
  owed: string;
  howToSettle: string;
  judgeOfChange?: JudgeOfWholeChange | undefined;
}>;

const PUT_ASIDE_AFTER_LOSSES =
  "Earlier runs of this step were cut short before they left a report, and what they did was put aside.";

const YOU_START_AGAIN_FROM: Readonly<Record<WorkInCleanFolder, string>> = {
  none_of_the_step: "This folder is as it was before the step, and you start the step again.",
  committed_work:
    "This folder holds the work that was committed before them and nothing else, and you start the step again from there.",
  work_put_on_trunk:
    "This folder holds the work of this request as it was before them, and you start the step again from there.",
};

const STEP_WAS_STARTED_AGAIN_FROM: Readonly<Record<WorkInCleanFolder, string>> = {
  none_of_the_step:
    "What was done before was put aside, and the step was started again in a folder as it was before the step.",
  committed_work:
    "What was done before was put aside, and the step was started again from the work that was committed.",
  work_put_on_trunk:
    "What was done before was put aside, and the step was started again from the work of this request, put on top of the trunk.",
};

const LOST_RUN_WAS_ASKED_THIS =
  "You were cut short, and may not have heard what you were asked last. Part of the work may be in this folder: look at what changed before you go on. You were asked this:";

const GO_ON_FROM_WHAT_IS_HERE =
  "You were cut short. Part of the work may be in this folder: look at what changed, and go on with the step from there.";

const FAILURES_OF_A_TRY: ReadonlySet<StepFailure["kind"]> = new Set([
  "run_failed",
  "past_limit",
  "out_of_reach",
  "gate_failed",
]);

function isOfWorkPutAside({ kind }: StepFailure, from: WorkInCleanFolder | undefined): boolean {
  return from === "none_of_the_step" || (from !== undefined && FAILURES_OF_A_TRY.has(kind));
}

export function tellNewAgentOfLosses(
  start: StartAfterLosses,
  { feedback, faultOutside, clean }: WhatLostRunAnswers,
  { refusal, owed, howToSettle, judgeOfChange }: ToldToNewAgent,
): string[] {
  const from = start.startedFrom ?? (clean ? "none_of_the_step" : undefined);
  const startsAgain = from === undefined ? "" : STEP_WAS_STARTED_AGAIN_FROM[from];
  return [
    feedback && isOfWorkPutAside(feedback, from) ? failureTold(feedback, judgeOfChange) : refusal,
    owed,
    faultOutside === undefined ? "" : describeFaultToNewAgent(faultOutside),
    start.kind === "starts_clean"
      ? `${PUT_ASIDE_AFTER_LOSSES} ${YOU_START_AGAIN_FROM[start.startedFrom]}`
      : startsAgain,
    from === "work_put_on_trunk" ? howToSettle : "",
    start.kind === "goes_on" ? CUT_SHORT_HERE : "",
  ];
}

export function repeatWhatLostRunWasAsked(
  { startedFrom }: StartAfterLosses,
  { feedback, faultOutside, clean }: WhatLostRunAnswers,
  { refusal, owed }: Pick<ToldToNewAgent, "refusal" | "owed">,
): string {
  const fault = faultOutside === undefined ? "" : describeFaultToSameAgent(faultOutside);
  const isPutAside = clean || (feedback !== undefined && isOfWorkPutAside(feedback, startedFrom));
  const asked = [fault, isPutAside ? "" : refusal, owed].filter((part) => part.length > 0);
  return (asked.length === 0 ? [GO_ON_FROM_WHAT_IS_HERE] : [LOST_RUN_WAS_ASKED_THIS, ...asked]).join("\n\n");
}
