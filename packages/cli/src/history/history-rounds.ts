import { countWithNoun, oneLine, type StoredEvent } from "@boros/application";
import type { JobsToldStuck } from "@boros/kernel";
import { shortCommitShown } from "./history-words.ts";

const CHECKS_AT_REMOTE = "the checks at the remote";
export const CHECKS_TOLD_STUCK = `${CHECKS_AT_REMOTE} were told stuck`;

type ChecksNext = Extract<
  StoredEvent["body"],
  { type: "ChecksAwaited" | "EntryGatesAwaited" | "OwedRoundAwaited" }
>;

export function describeChecksThatAreNext(event: ChecksNext): string {
  if (event.type === "EntryGatesAwaited") return "the last gates before the trunk are next";
  if (event.type === "OwedRoundAwaited") return `${CHECKS_AT_REMOTE} that a short mend put off are next`;
  return event.purpose === "change"
    ? "every step is sealed, the checks at the remote of the whole change are next"
    : `gates of this machine passed (${event.purpose}), ${CHECKS_AT_REMOTE} are next`;
}

type ToldOfRemoteChecks = Extract<
  StoredEvent["body"],
  { type: "ChecksSent" | "ChecksToldStuck" | "StuckChecksWentOn" }
>;

export function describeJobsSeenStuck({ stuckJobs, jobsWaiting, jobsRunning }: JobsToldStuck): string {
  const seen = `${countWithNoun(jobsWaiting, "job")} waited for a machine and ${jobsRunning} ran`;
  return `${seen}: ${stuckJobs.map(oneLine).join(", ")}`;
}

export function describeWhatRemoteChecksDid(event: ToldOfRemoteChecks): string {
  const { purpose, round } = event;
  switch (event.type) {
    case "ChecksSent":
      return `${CHECKS_AT_REMOTE} were sent (${purpose}) at ${shortCommitShown(event.commit)}, round ${round}`;
    case "ChecksToldStuck":
      return `${CHECKS_TOLD_STUCK} (${purpose}) at ${shortCommitShown(event.commit)}, round ${round}, ${describeJobsSeenStuck(event)}`;
    case "StuckChecksWentOn":
      return `${CHECKS_AT_REMOTE} that were told stuck went on (${purpose}), round ${round}`;
  }
}

type RoundRefused = Extract<StoredEvent["body"], { type: "GatesFailed" }>;

export function describeRefusedRound({ purpose, gate, writtenBySteps = [] }: RoundRefused): string {
  const refused = `gates failed (${purpose}), gate ${gate}`;
  if (writtenBySteps.length === 0) return refused;
  const numbers = writtenBySteps.map((step) => step + 1).join(", ");
  return `${refused}, lines of ${writtenBySteps.length === 1 ? "step" : "steps"} ${numbers}`;
}

type RoundPassed = Extract<StoredEvent["body"], { type: "GatesPassed" }>;

export function describePassedRound({ purpose, commit, gates, remote }: RoundPassed): string {
  const judged = commit === undefined ? "" : ` at ${shortCommitShown(commit)}`;
  const names = gates?.length === 0 ? ["no gate"] : [...(gates ?? [])];
  if (remote) names.push(CHECKS_AT_REMOTE);
  return `gates passed (${purpose})${judged}${names.length === 0 ? "" : `: ${names.join(", ")}`}`;
}
