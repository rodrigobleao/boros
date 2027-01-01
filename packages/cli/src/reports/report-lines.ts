import {
  countWithNoun,
  durationShown,
  oneLine,
  type WorkReport,
  withoutTerminalSequences,
} from "@boros/application";

type CountsOfRework = Pick<WorkReport, "streams" | "merged" | "rework">;
type ReviewsByChangeRead = WorkReport["reviewsByChangeRead"];
type FirstPlanGroup = WorkReport["byFirstPlanSize"][number];

const WORDS_OF_FIRST_PLAN_STEPS: Readonly<Record<FirstPlanGroup["firstPlanSteps"], string>> = {
  one: "one step",
  two: "two steps",
  three_or_more: "three or more steps",
};

function describeEndingsOfReviews({ approved, rejected, noVerdict }: ReviewsByChangeRead["whole"]): string {
  return `${approved} approved, ${rejected} rejected, ${noVerdict} with no verdict`;
}

export function changeReadLines({ whole, sinceApproval, notRecorded }: ReviewsByChangeRead): string[] {
  return [
    `readings  ${countWithNoun(whole.reviews, "review")} of the whole change: ${describeEndingsOfReviews(whole)}`,
    `readings  ${countWithNoun(sinceApproval.reviews, "review")} of what changed since an approval: ${describeEndingsOfReviews(sinceApproval)}`,
    ...(notRecorded === 0
      ? []
      : [`readings  ${countWithNoun(notRecorded, "review")} whose reading was not recorded`]),
  ];
}

function describeMedianTime(ms: number | undefined): string {
  return ms === undefined ? "none yet" : durationShown(ms);
}

export function remoteRoundLines(rounds: WorkReport["roundsOfRemoteChecks"]): string[] {
  if (rounds === undefined) return [];
  const { sent, medianMsToBeSent, medianMsAtForge } = rounds;
  const waited = `median wait in boros to be sent ${describeMedianTime(medianMsToBeSent)}`;
  const judged = `median time at the forge ${describeMedianTime(medianMsAtForge)}`;
  return [`rounds    ${countWithNoun(sent, "round")} of remote checks sent, ${waited}, ${judged}`];
}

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
