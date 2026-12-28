import { countWithNoun, oneLine, type WorkReport } from "@boros/application";
import { withoutTerminalSequences } from "../history/history.ts";

type CountsOfRework = Pick<WorkReport, "streams" | "merged" | "rework">;
type FirstPlanGroup = WorkReport["byFirstPlanSize"][number];

const WORDS_OF_FIRST_PLAN_STEPS: Readonly<Record<FirstPlanGroup["firstPlanSteps"], string>> = {
  one: "one step",
  two: "two steps",
  three_or_more: "three or more steps",
};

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

export function describeShareOfFirstPlanGroup(
  { firstPlanSteps, streams }: FirstPlanGroup,
  everyGroup: readonly FirstPlanGroup[],
): string {
  const streamsWithPlan = everyGroup.reduce((total, group) => total + group.streams, 0);
  const share = `${streams} of ${countWithNoun(streamsWithPlan, "stream")} with a plan`;
  return `first plan of ${WORDS_OF_FIRST_PLAN_STEPS[firstPlanSteps]}, ${share}`;
}
