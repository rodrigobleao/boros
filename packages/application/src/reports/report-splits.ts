import type { CommitId, PolicyHash } from "@boros/kernel";
import type { StoredEvent } from "../ports.ts";

type Histories = readonly (readonly StoredEvent[])[];
type SaidAtStart = {
  readonly policyHash?: PolicyHash | undefined;
  readonly borosCommit?: CommitId | undefined;
};
type ReadCondition<Condition> = (said: SaidAtStart) => Condition | undefined;

export const FIRST_PLAN_SIZES = ["one", "two", "three_or_more"] as const;
type FirstPlanSize = (typeof FIRST_PLAN_SIZES)[number];

const SIZE_OF_SMALL_PLAN_BY_STEPS: ReadonlyMap<number, FirstPlanSize> = new Map([
  [1, "one"],
  [2, "two"],
]);

type StreamsOfFirstPlanSize = {
  readonly firstPlanSteps: FirstPlanSize;
  readonly planned: Histories;
};

export type StreamsUnderCondition<Condition> = {
  readonly condition: Condition | undefined;
  readonly started: Histories;
  readonly firstReviewed: Histories;
};

function conditionsSaidByStart(body: StoredEvent["body"]): SaidAtStart {
  switch (body.type) {
    case "PlanningStarted":
    case "RunStarted":
    case "DiagnosisStarted":
    case "ChangeAssessed":
      return body;
    default:
      return {};
  }
}

function startOfFirstReviewWithVerdict(history: readonly StoredEvent[]): StoredEvent | undefined {
  const verdict = history.findIndex(
    ({ body }) => body.type === "ReviewPassed" || body.type === "ReviewRejected",
  );
  if (verdict === -1) return undefined;
  return history.slice(0, verdict).findLast(({ body }) => body.type === "ChangeAssessed");
}

export function groupStreamsByStartCondition<Condition>(
  histories: Histories,
  readCondition: ReadCondition<Condition>,
): readonly StreamsUnderCondition<Condition>[] {
  type Group = { started: (readonly StoredEvent[])[]; firstReviewed: (readonly StoredEvent[])[] };
  const groups = new Map<Condition | undefined, Group>();
  const groupUnder = (condition: Condition | undefined): Group => {
    const group = groups.get(condition) ?? { started: [], firstReviewed: [] };
    groups.set(condition, group);
    return group;
  };
  for (const history of histories) {
    const [startedUnder] = history.flatMap(({ body }) => readCondition(conditionsSaidByStart(body)) ?? []);
    groupUnder(startedUnder).started.push(history);
    const review = startOfFirstReviewWithVerdict(history);
    if (review) groupUnder(readCondition(conditionsSaidByStart(review.body))).firstReviewed.push(history);
  }
  return [...groups].map(([condition, group]) => ({ condition, ...group }));
}

function sizeOfFirstPlan(history: readonly StoredEvent[]): FirstPlanSize | undefined {
  const [firstPlan] = history.flatMap(({ body }) => (body.type === "StreamPlanned" ? [body.plan] : []));
  if (firstPlan === undefined) return undefined;
  return SIZE_OF_SMALL_PLAN_BY_STEPS.get(firstPlan.length) ?? "three_or_more";
}

export function groupStreamsByFirstPlanSize(histories: Histories): readonly StreamsOfFirstPlanSize[] {
  return FIRST_PLAN_SIZES.map((firstPlanSteps) => ({
    firstPlanSteps,
    planned: histories.filter((history) => sizeOfFirstPlan(history) === firstPlanSteps),
  }));
}
