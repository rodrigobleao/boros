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

export function describeStopToNewAgent({ interrupted, faultOutside }: Continuation): string {
  if (faultOutside === undefined) return interrupted ? CUT_SHORT_HERE : "";
  return `An earlier run of this step said that what stopped it is outside this folder: ${faultOutside}\n${TAKEN_UP_SINCE} Part of its work may be in this folder: look at what changed before you go on.`;
}

function describeFaultToSameAgent(faultOutside: string): string {
  return `You said that what stopped you is outside this folder: ${faultOutside}\n${TAKEN_UP_SINCE} Then go on with the step from where you stopped.`;
}

export function describeStopToSameAgent({ interrupted, faultOutside }: Continuation): string | undefined {
  if (faultOutside !== undefined) return describeFaultToSameAgent(faultOutside);
  return interrupted ? CUT_SHORT : undefined;
}
