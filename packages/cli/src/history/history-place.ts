import type { StoredEvent } from "@boros/application";
import { endedRunShown } from "./history-steps.ts";

type GivingOfPlace = Extract<StoredEvent["body"], { type: "StreamGivingPlace" | "PlaceGiven" }>;

export function describeGivingOfPlace(event: GivingOfPlace): string {
  const run = endedRunShown(event);
  if (event.type === "StreamGivingPlace") return `run told to give its place, ${run}`;
  return `run gave its place, ${run}${event.agentBegan ? "" : ", before its agent began"}`;
}
