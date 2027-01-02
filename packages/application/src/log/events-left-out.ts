import { isTrunkRead } from "@boros/kernel";
import type { StoredEvent } from "../ports.ts";

const EVENTS_BESIDE_WORK: ReadonlySet<StoredEvent["body"]["type"]> = new Set([
  "ProcessesEnded",
  "ShortMendOpened",
  "MendWent",
  "ChecksSent",
  "ChecksToldStuck",
  "StuckChecksWentOn",
  "TrunkCompared",
  "UrgencySaid",
  "UrgencyTakenBack",
  "WorkStartLost",
]);

export function leaveOutEventsBesideWork(history: readonly StoredEvent[]): readonly StoredEvent[] {
  return history.filter(({ body }) => !EVENTS_BESIDE_WORK.has(body.type));
}

export function eventsUpToEntryIntoTrunk(history: readonly StoredEvent[]): readonly StoredEvent[] {
  return leaveOutEventsBesideWork(history).filter(({ body }) => !isTrunkRead(body));
}
