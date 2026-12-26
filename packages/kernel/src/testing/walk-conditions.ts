import type { GateOutcome } from "../work/commands.ts";
import type { CommitId, Plan } from "../work/plan.ts";
import type { Finding } from "../work/run.ts";
import { FINDING } from "./walk-examples.ts";

export function baseReportedAt(turn: number, commit: CommitId) {
  return turn % 3 === 0 ? {} : { base: commit };
}

export function passedAt(turn: number, commit: CommitId): GateOutcome {
  const gates = [undefined, [], ["types", "tests"]][turn % 3];
  return {
    kind: "passed",
    ...(turn % 5 < 2 ? {} : { commit }),
    ...(gates === undefined ? {} : { gates }),
    ...(turn % 7 < 3 ? {} : { remote: true }),
  };
}

export function findingsAgainstPlanAt(turn: number, steps: Plan): Finding[] {
  return [FINDING, { ...FINDING, againstStep: turn % (steps.length + 1) }];
}
