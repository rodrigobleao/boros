import { isTrunkRead } from "@boros/kernel";
import type { StoredEvent } from "../ports.ts";

const EVENTS_BESIDE_WORK: ReadonlySet<StoredEvent["body"]["type"]> = new Set([
  "ProcessesEnded",
  "UrgencySaid",
  "UrgencyTakenBack",
]);

export function leaveOutEventsBesideWork(history: readonly StoredEvent[]): readonly StoredEvent[] {
  return history.filter(({ body }) => !EVENTS_BESIDE_WORK.has(body.type));
}

export function eventsUpToEntryIntoTrunk(history: readonly StoredEvent[]): readonly StoredEvent[] {
  return leaveOutEventsBesideWork(history).filter(({ body }) => !isTrunkRead(body));
}

type RefusalAskedAgain = Pick<StoredEvent, "meta"> & {
  readonly body: Extract<StoredEvent["body"], { type: "GatesAskedAgain" }>;
};

export function refusalsNotRepeated(history: readonly StoredEvent[]): readonly RefusalAskedAgain[] {
  const found: RefusalAskedAgain[] = [];
  let doubted: RefusalAskedAgain[] = [];
  for (const { meta, body } of history.filter((event) => event.body.type.startsWith("Gates"))) {
    if (body.type === "GatesAskedAgain") {
      doubted.push({ meta, body });
      continue;
    }
    if (body.type === "GatesCouldNotRun") continue;
    if (body.type === "GatesPassed") found.push(...doubted);
    doubted = [];
  }
  return found;
}
