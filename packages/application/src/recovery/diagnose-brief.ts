import type { StepFailure } from "@boros/kernel";
import { CHECK_NOT_GIVEN_WHAT_IT_NEEDS, commandsOf } from "../briefs/brief.ts";
import { failureTold } from "../briefs/earlier-tries-told.ts";
import { WORK_OF_LAST_ATTEMPT_IS_HERE } from "../briefs/failures-told.ts";
import { describeEndOfRunPastLimit } from "../briefs/past-limit-told.ts";
import type { FailedAttempt } from "../log/history.ts";
import type { GateSpec } from "../project/project.ts";

export type DiagnoseBriefInput = {
  readonly intent: string;
  readonly step: number;
  readonly steps: number;
  readonly title: string;
  readonly instructions: string;
  readonly gates: readonly GateSpec[];
  /** How to diagnose here: the text of the `diagnose` skill. */
  readonly guidance: string;
  /** The failure that the step could not get past. */
  readonly feedback: StepFailure;
  /** The attempts at the step that failed, in the order they were made. */
  readonly attempts: readonly FailedAttempt[];
};

const FRAME =
  "You are finding out why one step of a larger piece of work in this repository keeps failing. Others tried the step, and others will try it after you. You may read and run anything here, and change nothing.";

const NO_CHECKS = "No automatic check runs on this step.";

const CHECKS = "When a run of the step ends, these checks run on its work, and every one has to pass:";

const HERE = `${WORK_OF_LAST_ATTEMPT_IS_HERE} It will be put aside: whoever tries the step next starts it again from the last commit that passed, without this work, and is told what you answer.`;

/**
 * What a run may do. A diagnosis that does not know it advises what no run can follow: one said to
 * commit the step as a series of commits, and the two runs that followed it both stopped.
 */
const RUNS =
  "A run of a step writes files in its folder and cannot commit. The checks are run on its work after it ends, and the step is committed as one commit when they pass. So advice that asks for a commit, or for anything else a run cannot do, cannot be followed. When the step cannot pass as it is asked, say so and say what it needs: a new plan of the step may follow.";

const ANSWER =
  "Answer with the cause, in a sentence or two; the evidence, which is what you read or ran that shows it; and the advice for whoever tries the step next.";

/** How one attempt ended, in one line: the whole of the last failure is told apart. */
export function describeHowAttemptEnded(stopped: FailedAttempt["stopped"]): string {
  switch (stopped.kind) {
    case "run_failed":
      return `it stopped and said: ${stopped.why}`;
    case "out_of_reach":
      return `it said that the only work left is outside what a run may change: ${stopped.why}`;
    case "past_limit":
      return `it ${describeEndOfRunPastLimit(stopped.timeWentTo)}`;
    case "gate_failed":
      return `the check ${stopped.gate} refused its work`;
  }
}

function tried(attempts: readonly FailedAttempt[]): string {
  if (attempts.length === 0) return "";
  const lines = attempts.map(
    ({ attempt, by, stopped }) => `- Attempt ${attempt}, by ${by}: ${describeHowAttemptEnded(stopped)}`,
  );
  return ["What was tried:", ...lines].join("\n");
}

/**
 * The last failure, told whole, and where the failed work is. A run that stopped is already told
 * whole in the list of what was tried, with what it said, and is not told a second time.
 */
function lastFailure(feedback: StepFailure, attempts: readonly FailedAttempt[]): string {
  const saidAbove = attempts.at(-1)?.stopped.kind === "run_failed";
  return saidAbove ? HERE : `${failureTold(feedback)}\n${HERE}`;
}

/**
 * What whoever diagnoses a step is told: the step as it was asked, how each attempt at it ended,
 * the last failure whole, where the failed work is and what becomes of it, and what a run may do.
 * It is asked for a cause that can be checked, not for the work.
 */
export function diagnoseBriefOf(input: DiagnoseBriefInput): string {
  const { intent, step, steps, title, instructions, gates, guidance, feedback, attempts } = input;
  const checks =
    gates.length === 0 ? NO_CHECKS : [CHECKS, ...commandsOf(gates), CHECK_NOT_GIVEN_WHAT_IT_NEEDS].join("\n");
  return [
    FRAME,
    `The goal of the whole work:\n${intent}`,
    `Step ${step + 1} of ${steps}: ${title}\n${instructions}`,
    checks,
    tried(attempts),
    lastFailure(feedback, attempts),
    RUNS,
    guidance.trim(),
    ANSWER,
  ]
    .filter((part) => part.length > 0)
    .join("\n\n");
}
