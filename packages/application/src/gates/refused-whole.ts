import type { JudgeOfWholeChange, WholeChange } from "../briefs/refused-once-committed.ts";
import { stateOf } from "../log/history.ts";
import type { StoredEvent } from "../ports.ts";
import type { ProjectConfig } from "../project/project.ts";

export function readWholeChangeRefusedOnceSealed(
  { trunk }: Pick<ProjectConfig, "trunk">,
  history: readonly StoredEvent[],
): WholeChange | undefined {
  const refusal = history.findLast(({ body }) => body.type === "GatesFailed");
  if (!refusal) return undefined;
  const refused = stateOf(history.slice(0, history.indexOf(refusal)));
  const isJudgedWhole =
    refused.status === "checking" ||
    refused.status === "proving" ||
    (refused.status === "reverifying" && refused.awaits === "checks");
  return isJudgedWhole ? { trunk, plan: refused.plan } : undefined;
}

export function readJudgeOfRefusedChange(history: readonly StoredEvent[]): JudgeOfWholeChange {
  const refusal = history.findLast(
    ({ body }) => body.type === "GatesFailed" && (body.purpose === "change" || body.purpose === "entry"),
  )?.body;
  return refusal?.type === "GatesFailed" && refusal.purpose === "entry" ? "entry_gates" : "checks_at_remote";
}
