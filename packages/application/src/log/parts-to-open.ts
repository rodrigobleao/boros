import { FIRST_PART, type StreamCommand, type StreamId } from "@boros/kernel";
import type { StoredEvent } from "../ports.ts";
import { autonomyNamed, restingOn } from "./history.ts";
import { streamsNamedUntilFirstStart } from "./named-streams.ts";

export type PartToOpen = {
  readonly stream: StreamId;
  readonly command: Extract<StreamCommand, { readonly type: "PlanStream" }>;
};

function copyUnlessEmpty<Value>(values: readonly Value[]): Value[] | undefined {
  return values.length === 0 ? undefined : [...values];
}

export function listPartsToOpen(
  original: StreamId,
  historyBefore: readonly StoredEvent[],
  happened: readonly StoredEvent[],
): PartToOpen[] {
  const history = [...historyBefore, ...happened];
  const names = happened.flatMap(({ body }) => (body.type === "StreamDivided" ? body.parts : []));
  const plans = happened.flatMap(({ body }) => (body.type === "StreamPlanned" ? [body] : []));
  const evidence = copyUnlessEmpty(history.flatMap(restingOn));
  const autonomy = autonomyNamed(history);
  return plans.flatMap(({ intent, plan, assumptions = [] }) =>
    names.map((stream, index): PartToOpen => {
      const comesAfter = index === 0 ? streamsNamedUntilFirstStart(history) : names.slice(index - 1, index);
      return {
        stream,
        command: {
          type: "PlanStream",
          intent,
          plan: plan.slice(index, index + 1),
          assumptions: copyUnlessEmpty(assumptions),
          evidence,
          autonomy,
          after: copyUnlessEmpty(comesAfter),
          part: { original, number: FIRST_PART + index, count: names.length },
        },
      };
    }),
  );
}
