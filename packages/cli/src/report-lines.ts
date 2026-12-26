import { countWithNoun, oneLine, type WorkReport } from "@boros/application";
import { withoutTerminalSequences } from "./history.ts";

type CountsOfRework = Pick<WorkReport, "streams" | "merged" | "rework">;

function describeRetriesForTrunkClash({ streams, rework }: CountsOfRework): string {
  const { streamsRetriedForTrunkClash, retriesForTrunkClash, retriesGranted } = rework;
  const retried = `${streamsRetriedForTrunkClash} of ${countWithNoun(streams, "stream")} retried for a clash with the trunk`;
  const granted = `${retriesGranted} ${retriesGranted === 1 ? "retry" : "retries"} granted`;
  return `${retried}, which took ${retriesForTrunkClash} of ${granted}`;
}

function describeStreamsRefusedByGate({ streams, rework }: CountsOfRework): string {
  const whole = countWithNoun(streams, "stream");
  if (rework.streamsRefusedByGate.length === 0) return `0 of ${whole} refused by a gate`;
  return rework.streamsRefusedByGate
    .map((each) => `${each.streams} of ${whole} refused by ${withoutTerminalSequences(oneLine(each.gate))}`)
    .join(", ");
}

function describeEachCountOfRework(counts: CountsOfRework) {
  const { streams, merged, rework } = counts;
  return {
    untouched: `${rework.mergedWithoutRetryOrNewPlan} of ${merged} merged with no retry and no new plan`,
    clashes: describeRetriesForTrunkClash(counts),
    refusals: describeStreamsRefusedByGate(counts),
    cancels: `${rework.streamsCancelled} of ${countWithNoun(streams, "stream")} cancelled`,
  };
}

export function reworkLines(counts: CountsOfRework): string[] {
  const { untouched, clashes, refusals, cancels } = describeEachCountOfRework(counts);
  return [`rework    ${untouched}`, `clashes   ${clashes}`, `refusals  ${refusals}`, `cancels   ${cancels}`];
}

export function describeReworkInOneLine(counts: CountsOfRework): string {
  return Object.values(describeEachCountOfRework(counts)).join(", ");
}
