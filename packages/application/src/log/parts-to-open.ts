import { FIRST_PART, type Plan, type StreamCommand, type StreamId } from "@boros/kernel";
import type { StoredEvent } from "../ports.ts";
import { autonomyNamed, restingOn } from "./history.ts";
import { streamsNamedUntilFirstStart } from "./named-streams.ts";

export type PartToOpen = {
  readonly stream: StreamId;
  readonly command: Extract<StreamCommand, { readonly type: "PlanStream" }>;
};

const STEPS_OF_PART_WHEN_NOT_SAID = 1;

function sumStepsOfParts(stepsOfParts: readonly number[]): number {
  return stepsOfParts.reduce((sum, steps) => sum + steps, 0);
}

function selectStepsOfPart(plan: Plan, stepsOfParts: readonly number[], index: number): Plan {
  return plan.slice(
    sumStepsOfParts(stepsOfParts.slice(0, index)),
    sumStepsOfParts(stepsOfParts.slice(0, index + 1)),
  );
}

function copyUnlessEmpty<Value>(values: readonly Value[]): Value[] | undefined {
  return values.length === 0 ? undefined : [...values];
}

export function listPartsToOpen(
  original: StreamId,
  historyBefore: readonly StoredEvent[],
  happened: readonly StoredEvent[],
): PartToOpen[] {
  const history = [...historyBefore, ...happened];
  const divisions = happened.flatMap(({ body }) => (body.type === "StreamDivided" ? [body] : []));
  const names = divisions.flatMap(({ parts }) => parts);
  const stepsOfParts = divisions.flatMap(
    ({ parts, stepsOfParts: said }) => said ?? parts.map(() => STEPS_OF_PART_WHEN_NOT_SAID),
  );
  const plans = happened.flatMap(({ body }) => (body.type === "StreamPlanned" ? [body] : []));
  const evidence = copyUnlessEmpty(history.flatMap(restingOn));
  const autonomy = autonomyNamed(history);
  return plans.flatMap(({ intent, plan, assumptions = [], plannedOn }) =>
    names.map((stream, index): PartToOpen => {
      const comesAfter = index === 0 ? streamsNamedUntilFirstStart(history) : names.slice(index - 1, index);
      return {
        stream,
        command: {
          type: "PlanStream",
          intent,
          plan: selectStepsOfPart(plan, stepsOfParts, index),
          assumptions: copyUnlessEmpty(assumptions),
          evidence,
          autonomy,
          after: copyUnlessEmpty(comesAfter),
          part: { original, number: FIRST_PART + index, count: names.length },
          plannedOn,
        },
      };
    }),
  );
}
