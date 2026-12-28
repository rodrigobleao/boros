import { isTrunkRead } from "@boros/kernel";
import type { StoredEvent } from "../ports.ts";

export function leaveOutProcessesEnded(history: readonly StoredEvent[]): readonly StoredEvent[] {
  return history.filter(({ body }) => body.type !== "ProcessesEnded");
}

export function eventsUpToEntryIntoTrunk(history: readonly StoredEvent[]): readonly StoredEvent[] {
  return leaveOutProcessesEnded(history).filter(({ body }) => !isTrunkRead(body));
}
