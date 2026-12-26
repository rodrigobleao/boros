import type { StoredEvent } from "@boros/application";
import { shortCommitShown } from "./history-words.ts";

const CHECKS_AT_REMOTE = "the checks at the remote";

type RoundPassed = Extract<StoredEvent["body"], { type: "GatesPassed" }>;

export function describePassedRound({ purpose, commit, gates, remote }: RoundPassed): string {
  const judged = commit === undefined ? "" : ` at ${shortCommitShown(commit)}`;
  const names = gates?.length === 0 ? ["no gate"] : [...(gates ?? [])];
  if (remote) names.push(CHECKS_AT_REMOTE);
  return `gates passed (${purpose})${judged}${names.length === 0 ? "" : `: ${names.join(", ")}`}`;
}
