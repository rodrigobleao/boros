import type { JudgeOfWholeChange, WholeChange } from "../briefs/refused-once-committed.ts";
import { stateOf } from "../log/history.ts";
import { isWaitingForRemoteOnceSealed, readLogBeforeLastRefusal } from "../log/refused-change.ts";
import { areStepsInOneCommit } from "../log/steps-in-one-commit.ts";
import type { StoredEvent } from "../ports.ts";
import type { ProjectConfig } from "../project/project.ts";

export function readWholeChangeRefusedOnceSealed(
  { trunk }: Pick<ProjectConfig, "trunk">,
  history: readonly StoredEvent[],
): WholeChange | undefined {
  const before = readLogBeforeLastRefusal(history);
  const refused = stateOf(before);
  if (refused.status !== "proving" && !isWaitingForRemoteOnceSealed(refused)) return undefined;
  return { trunk, plan: refused.plan, ...(areStepsInOneCommit(before) ? { isOneCommit: true } : {}) };
}

export function readJudgeOfRefusedChange(history: readonly StoredEvent[]): JudgeOfWholeChange {
  const refusal = history.findLast(
    ({ body }) => body.type === "GatesFailed" && (body.purpose === "change" || body.purpose === "entry"),
  )?.body;
  return refusal?.type === "GatesFailed" && refusal.purpose === "entry" ? "entry_gates" : "checks_at_remote";
}
