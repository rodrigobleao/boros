import { oneLine, type StoredEvent } from "@boros/application";
import { routeShown } from "./history-routes.ts";
import { describeClashingFiles, describeProblemFound, shortCommitShown } from "./history-words.ts";

type OfJoinedClash = Extract<
  StoredEvent["body"],
  { type: "ClashJoined" | "JoinedReviewAsked" | "JoiningUndone" }
>;
type BodyOf<Type extends OfJoinedClash["type"]> = Extract<OfJoinedClash, { type: Type }>;

const AFTER_JOINED_REVIEW: Readonly<Record<BodyOf<"JoinedReviewAsked">["next"], string>> = {
  trunk: "the trunk",
  checks: "the checks at the remote",
  checks_and_last_gates: "the checks at the remote and the last gates before the trunk",
};

function describeRefusalOfJoining({ refusal }: BodyOf<"JoiningUndone">): string {
  switch (refusal.kind) {
    case "gate":
      return `refused by gate ${refusal.gate}`;
    case "review":
      return `refused by its review: ${refusal.findings.map(describeProblemFound).join("; ")}`;
    case "no_verdict":
      return `its review gave no verdict: ${oneLine(refusal.why)}`;
    case "clashed_again":
      return "the trunk moved before it was judged and clashed with it";
  }
}

export function describeJoinedClash(event: OfJoinedClash): string {
  switch (event.type) {
    case "ClashJoined":
      return `clash with the trunk at ${shortCommitShown(event.onto)} joined by a program${describeClashingFiles(event.files)}, from ${shortCommitShown(event.from)} to ${shortCommitShown(event.head)}`;
    case "JoinedReviewAsked":
      return `gates of this machine passed the joined work, a review of the joined places is next, reviewer ${routeShown(event.reviewer)}, and then ${AFTER_JOINED_REVIEW[event.next]}`;
    case "JoiningUndone":
      return `joining at ${shortCommitShown(event.head)} undone, back at ${shortCommitShown(event.from)}, ${describeRefusalOfJoining(event)}`;
  }
}

export function detailPrintedOfUndoneJoining({ refusal }: BodyOf<"JoiningUndone">): string {
  return refusal.kind === "gate" ? refusal.detail : "";
}
