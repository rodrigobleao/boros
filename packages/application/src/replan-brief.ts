import { type Diagnosis, type Feedback, type GateFailure, MAX_STEPS, type Plan } from "@boros/kernel";
import { clipTo } from "./ask-runtime.ts";
import { commandsOf, diagnosisTold, failureTold, refusalsTold } from "./brief.ts";
import type { GateSpec } from "./project.ts";

export type ReplanBriefInput = {
  readonly intent: string;
  /** The plan as it was, whole. */
  readonly plan: Plan;
  /** The step that nothing finished. The steps before it are sealed. */
  readonly step: number;
  readonly gates: readonly GateSpec[];
  /** How to plan here: the text of the `plan` skill. */
  readonly guidance: string;
  /** The failure that the step could not get past. */
  readonly feedback: Feedback;
  readonly diagnosis?: Diagnosis | undefined;
  /** What the gates answered to the attempts at the step, each distinct refusal once. */
  readonly refusals?: readonly GateFailure[] | undefined;
};

/**
 * The most that is shown of the instructions of the step that failed. A step is at most twenty
 * thousand characters, and the brief holds the plan, the failure and the diagnosis besides.
 */
const MAX_FAILED_STEP_CHARS = 12_000;

/** The most that is shown of each step that was never started: enough to know what it was for. */
const MAX_LATER_STEP_CHARS = 600;

const FRAME =
  "You are planning again what is left of a piece of work in this repository. One of its steps was tried in every way there was and never passed, so that step and the steps after it get a new plan. You may read and run anything here, and change nothing.";

const NO_CHECKS = "No automatic check runs on the steps of this project.";

const CHECKS = "When a step is done, these checks of the project run on it, and every one has to pass:";

const HERE =
  "The work of the last attempt is in this folder, not committed: `git diff` shows it. It is put aside before the first of the new steps starts.";

const ANSWER =
  "Answer with the steps that take the place of the step that failed and of every step after it, in the order they are carried out: smaller steps, or the same work asked rightly when the step asked for the wrong thing. Say what you took for granted where the request did not say.";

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

/**
 * What a planner is told to plan again what is left: what was wanted, the plan as it was, the step
 * that failed as it was asked, why it failed, and how many steps the stream still has room for.
 */
export function replanBriefOf(input: ReplanBriefInput): string {
  const { intent, plan, step, gates, guidance, feedback, diagnosis } = input;
  // The first of the steps that are left is the one that failed.
  const [asked] = plan
    .slice(step)
    .map(({ title, instructions }) => `${title}\n${clipTo(instructions, MAX_FAILED_STEP_CHARS)}`);
  const checks = gates.length === 0 ? NO_CHECKS : [CHECKS, ...commandsOf(gates)].join("\n");
  const sealed =
    step === 0
      ? "None of its steps is done."
      : "The steps that are done stay as they are, and are not planned again.";
  return [
    FRAME,
    `What is wanted:\n${intent}`,
    `${planTold(plan, step)}\n${sealed}`,
    `The step that failed was asked like this:\n${asked}`,
    laterTold(plan, step),
    `${failureTold(feedback)}\n${HERE}`,
    refusalsTold(input.refusals ?? [], feedback),
    diagnosisTold(diagnosis),
    checks,
    guidance.trim(),
    `${ANSWER}\nThe stream has room for ${MAX_STEPS - step} more steps at most.`,
  ]
    .filter((part) => part.length > 0)
    .join("\n\n");
}
