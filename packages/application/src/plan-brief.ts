import { commandsOf } from "./brief.ts";
import type { GateSpec } from "./project.ts";

export type PlanBriefInput = {
  readonly intent: string;
  readonly gates: readonly GateSpec[];
  /** How to plan here: the text of the `plan` skill. */
  readonly guidance: string;
};

const FRAME =
  "You are planning a piece of work in this repository before anyone starts it. You may read and run anything here, and change nothing.";

const NO_CHECKS = "No automatic check runs on the steps of this project.";

const CHECKS = "When a step is done, these checks of the project run on it, and every one has to pass:";

const ANSWER =
  "Answer with the steps, in the order they are carried out, and with what you took for granted where the request did not say.";

/**
 * What a planner is told. It says what is wanted and how each step will be judged, and leaves the
 * reading of the repository to the planner.
 */
export function planBriefOf(input: PlanBriefInput): string {
  const { intent, gates, guidance } = input;
  const checks = gates.length === 0 ? NO_CHECKS : [CHECKS, ...commandsOf(gates)].join("\n");
  return [FRAME, `What is wanted:\n${intent}`, checks, guidance.trim(), ANSWER]
    .filter((part) => part.length > 0)
    .join("\n\n");
}
