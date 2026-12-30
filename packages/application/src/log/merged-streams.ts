import type { MergedStream, RunUsage } from "@boros/kernel";
import type { Origin, StoredEvent, WorkTransaction } from "../ports.ts";
import { usageOf } from "./history.ts";
import { logOf } from "./log.ts";

type BodyWithAnyUsage = { readonly type: string; readonly usage?: RunUsage | undefined };

export function countStepsOfLastPlan(history: readonly StoredEvent[]): number {
  return history.reduce((steps, { body }) => {
    if (body.type === "StreamPlanned") return body.plan.length;
    return body.type === "StreamReplanned" ? body.step + body.steps.length : steps;
  }, 0);
}

export function isCostOfEverySessionKnown(history: readonly StoredEvent[]): boolean {
  return !history.some(({ body }: { readonly body: BodyWithAnyUsage }) => body.usage?.notKnown);
}

export async function readMergedStreams(
  tx: Pick<WorkTransaction, "streamsOf" | "eventsOf">,
  origin: Origin,
): Promise<MergedStream[]> {
  const merged: MergedStream[] = [];
  for (const stream of await tx.streamsOf(origin)) {
    const { history, state } = await logOf(tx, stream);
    if (state.status !== "merged" || !isCostOfEverySessionKnown(history)) continue;
    merged.push({ steps: countStepsOfLastPlan(history), costMicroUsd: usageOf(history).costMicroUsd });
  }
  return merged;
}
