import { GateNameSchema } from "@boros/kernel";
import { z } from "zod";
import type { StoredEvent } from "../ports.ts";

type Histories = readonly (readonly StoredEvent[])[];

const count = z.number().int().nonnegative();

const GateRefusalsSchema = z.object({ gate: GateNameSchema, streams: count });
type GateRefusals = z.infer<typeof GateRefusalsSchema>;

export const ReworkReportSchema = z.object({
  mergedWithoutRetryOrNewPlan: count,
  retriesGranted: count,
  retriesForTrunkClash: count,
  streamsRetriedForTrunkClash: count,
  streamsRefusedByGate: z.array(GateRefusalsSchema),
  streamsCancelled: count,
});
type ReworkReport = z.infer<typeof ReworkReportSchema>;

function isRetry({ body }: StoredEvent): boolean {
  return body.type === "StepRetryGranted";
}

function isRetryForTrunkClash({ body }: StoredEvent): boolean {
  return body.type === "StepRetryGranted" && body.feedback.kind === "conflict";
}

function isNewPlan({ body }: StoredEvent): boolean {
  return body.type === "StreamReplanned";
}

function isCancel({ body }: StoredEvent): boolean {
  return body.type === "StreamParked" && body.reason === "cancelled";
}

function gatesThatRefusedStream(history: readonly StoredEvent[]): string[] {
  return [...new Set(history.flatMap(({ body }) => (body.type === "GatesFailed" ? [body.gate] : [])))];
}

function streamsRefusedByEachGate(histories: Histories): GateRefusals[] {
  const gatesInOrderOfName = histories.flatMap(gatesThatRefusedStream).sort();
  return [...Map.groupBy(gatesInOrderOfName, (gate) => gate)]
    .map(([gate, refusals]) => ({ gate, streams: refusals.length }))
    .sort((one, other) => other.streams - one.streams);
}

export function countReworkOfStreams(histories: Histories, merged: Histories): ReworkReport {
  const events = histories.flat();
  return {
    mergedWithoutRetryOrNewPlan: merged.filter(
      (history) => !history.some((event) => isRetry(event) || isNewPlan(event)),
    ).length,
    retriesGranted: events.filter(isRetry).length,
    retriesForTrunkClash: events.filter(isRetryForTrunkClash).length,
    streamsRetriedForTrunkClash: histories.filter((history) => history.some(isRetryForTrunkClash)).length,
    streamsRefusedByGate: streamsRefusedByEachGate(histories),
    streamsCancelled: histories.filter((history) => history.some(isCancel)).length,
  };
}
