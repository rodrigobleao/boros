import type { Feedback } from "@boros/kernel";
import { commandsOf, failureTold } from "./brief.ts";
import type { FailedAttempt } from "./history.ts";
import type { GateSpec } from "./project.ts";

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
  readonly feedback: Feedback;
  /** The attempts at the step that failed, in the order they were made. */
  readonly attempts: readonly FailedAttempt[];
};

const FRAME =
  "You are finding out why one step of a larger piece of work in this repository keeps failing. Others tried the step, and others will try it after you. You may read and run anything here, and change nothing.";

const NO_CHECKS = "No automatic check runs on this step.";

const CHECKS = "When a run of the step ends, these checks run on its work, and every one has to pass:";

const HERE =
  "The work of the last attempt is in this folder, not committed: `git status` and `git diff` show it.";

const ANSWER =
  "Answer with the cause, in a sentence or two; the evidence, which is what you read or ran that shows it; and the advice for whoever tries the step next.";

/** How one attempt ended, in one line: the whole of the last failure is told apart. */
function ended(failure: Feedback): string {
  switch (failure.kind) {
    case "run_failed":
      return `it stopped and said: ${failure.why}`;
    case "gate_failed":
      return `the check ${failure.gate} refused its work`;
    case "review_rejected":
      return "a review found problems in its work";
    case "conflict":
      return "the trunk took other work that changed the same lines";
  }
}

function tried(attempts: readonly FailedAttempt[]): string {
  if (attempts.length === 0) return "";
  const lines = attempts.map(
    ({ attempt, by, failure }) => `- Attempt ${attempt}, by ${by}: ${ended(failure)}`,
  );
  return ["What was tried:", ...lines].join("\n");
}

/**
 * What whoever diagnoses a step is told: the step as it was asked, how each attempt at it ended,
 * the last failure whole, and where the failed work is. It is asked for a cause that can be
 * checked, not for the work.
 */
export function diagnoseBriefOf(input: DiagnoseBriefInput): string {
  const { intent, step, steps, title, instructions, gates, guidance, feedback, attempts } = input;
  const checks = gates.length === 0 ? NO_CHECKS : [CHECKS, ...commandsOf(gates)].join("\n");
  return [
    FRAME,
    `The goal of the whole work:\n${intent}`,
    `Step ${step + 1} of ${steps}: ${title}\n${instructions}`,
    checks,
    tried(attempts),
    `${failureTold(feedback)}\n${HERE}`,
    guidance.trim(),
    ANSWER,
  ]
    .filter((part) => part.length > 0)
    .join("\n\n");
}
