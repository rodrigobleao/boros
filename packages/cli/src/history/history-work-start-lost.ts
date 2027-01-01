import { describeLostStartInFull, type StoredEvent } from "@boros/application";
import { WORK_IN_WORDS } from "./history-words.ts";

type WorkStartLost = Extract<StoredEvent["body"], { type: "WorkStartLost" }>;

export function describeWorkStartLost(event: WorkStartLost): string {
  return `a start of ${WORK_IN_WORDS[event.work]} ${event.effect} was lost: ${describeLostStartInFull(event)}`;
}
