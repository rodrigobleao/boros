import { oneLine, type StoredEvent } from "@boros/application";
import { stepShown } from "./history-steps.ts";
import { earlierRunShown, shortCommitShown } from "./history-words.ts";

type Body = StoredEvent["body"];
type TrunkCompared = Extract<Body, { type: "TrunkCompared" }>;
type Entry = TrunkCompared["entries"][number];

type WordOfTrunk = Extract<
  Body,
  {
    type:
      | "TrunkCompared"
      | "StepRunForTrunkGranted"
      | "TrunkAskedAgain"
      | "TrunkPassed"
      | "TrunkFailed"
      | "TrunkUnread";
  }
>;

function describeEntryTouchingWork({ commit, title, paths, pathsLeftOut }: Entry): string {
  const more = pathsLeftOut === undefined ? "" : ` and ${pathsLeftOut} more`;
  return `${shortCommitShown(commit)} ${oneLine(title)} (${paths.map(oneLine).join(", ")}${more})`;
}

function describeWhatEnteredTrunk({ from, to, entries, entriesLeftOut = 0 }: TrunkCompared): string {
  const touching = entries.filter(({ paths }) => paths.length > 0).map(describeEntryTouchingWork);
  const range = `from ${shortCommitShown(from)} to ${shortCommitShown(to)}`;
  const entered = `${entries.length + entriesLeftOut} entered`;
  const leftOut = entriesLeftOut === 0 ? "" : `, ${entriesLeftOut} not named in the log`;
  const which = touching.length === 0 ? "none touches the work" : `touching the work: ${touching.join("; ")}`;
  return `trunk compared with the work ${range}, ${entered}${leftOut}, ${which}`;
}

export function describeWordOfTrunk(event: WordOfTrunk): string {
  switch (event.type) {
    case "TrunkCompared":
      return describeWhatEnteredTrunk(event);
    case "StepRunForTrunkGranted":
      return `run granted for what entered the trunk, ${stepShown(event.step, event.attempt)}`;
    case "TrunkAskedAgain":
      return `trunk refused after the merge, gate ${event.gate}, asked again`;
    case "TrunkPassed":
      return `trunk read green after the merge${earlierRunShown(event.standsOn)}`;
    case "TrunkFailed":
      return `trunk read red after the merge, gate ${event.gate}`;
    case "TrunkUnread":
      return `trunk not read after the merge: ${oneLine(event.why)}`;
  }
}
