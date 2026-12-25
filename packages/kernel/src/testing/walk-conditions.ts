import type { GateOutcome } from "../work/commands.ts";
import type { CommitId } from "../work/plan.ts";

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
