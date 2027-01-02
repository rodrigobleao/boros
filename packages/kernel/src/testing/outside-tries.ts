import type { Plan } from "../plan/plan.ts";
import type { Policy } from "../policy/policy.ts";
import type { StreamCommand } from "../state/commands.ts";
import type { StreamEvent } from "../state/events.ts";
import type { OutsideTry } from "../state/refused-round.ts";
import { TEST_POLICY } from "./arbitraries.ts";
import { refusedAtOnce, stoppedOutside, verifyingFirstStep } from "./refused-work.ts";
import { reviewingShortMend } from "./short-mends.ts";
import { approved, planned, roundOwed, start, told } from "./telling.ts";
import { type Turn, walkFrom } from "./walk.ts";
import { outsideTryAt } from "./walk-outside-tries.ts";

export const outsideTry = outsideTryAt(0);

export const stoppedByTests = () =>
  told(TEST_POLICY, verifyingFirstStep(), refusedAtOnce, start, stoppedOutside).after;

export function outsideTriesSaidBy(events: readonly StreamEvent[]): OutsideTry[] {
  return events.flatMap((event) =>
    event.type === "StreamResumed" && event.outsideTry !== undefined ? [event.outsideTry] : [],
  );
}

const RUN_STOPPED_OUTSIDE_EVERY = 3;
const PASS_TURNED_INTO_REFUSAL_EVERY = 2;

function meetOutsideCausesOften(command: StreamCommand): StreamCommand {
  if (command.type === "CancelStream" && command.why !== undefined) return outsideTry;
  if (command.type === "ReportGates" && command.outcome.kind === "passed") {
    if (command.ask % PASS_TURNED_INTO_REFUSAL_EVERY !== 0) return command;
    return { ...command, outcome: { kind: "failed", gate: "tests", detail: "1 failed" } };
  }
  if (command.type !== "ReportRun" || command.outcome.kind !== "succeeded") return command;
  if (command.usage.inputTokens % RUN_STOPPED_OUTSIDE_EVERY !== 0) return command;
  return { ...command, outcome: { kind: "blocked_outside", why: "The machine is loaded." } };
}

export function walkThroughOutsideCauses(steps: Plan, limits: Policy, picks: readonly number[]): Turn[] {
  return walkFrom(planned(limits, steps), steps, limits, picks, true, meetOutsideCausesOften);
}

export function walkOutsideCausesOfOwedRound(steps: Plan, limits: Policy, picks: readonly number[]): Turn[] {
  const { after: waiting } = told(TEST_POLICY, reviewingShortMend(), approved, roundOwed);
  return walkFrom(waiting, steps, limits, picks, true, meetOutsideCausesOften);
}
