import { stateOf } from "./history.ts";
import type { StoredEvent } from "./ports.ts";
import type { ProjectConfig } from "./project.ts";
import type { WholeChange } from "./refused-once-committed.ts";

export function readWholeChangeRefusedByRemote(
  { trunk }: Pick<ProjectConfig, "trunk">,
  history: readonly StoredEvent[],
): WholeChange | undefined {
  const refusal = history.findLast(({ body }) => body.type === "GatesFailed");
  if (!refusal) return undefined;
  const refused = stateOf(history.slice(0, history.indexOf(refusal)));
  const isJudgedAtRemote =
    refused.status === "checking" || (refused.status === "reverifying" && refused.awaits === "checks");
  return isJudgedAtRemote ? { trunk, plan: refused.plan } : undefined;
}
