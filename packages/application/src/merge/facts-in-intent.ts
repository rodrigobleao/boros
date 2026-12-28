import { restingOn } from "../log/history.ts";
import type { StoredEvent } from "../ports.ts";

const FACT_KEPT_IN_LOG = "[kept in the log]";

export function replaceFactsInIntent(intent: string, [opened]: readonly StoredEvent[]): string {
  const facts = opened === undefined ? [] : restingOn(opened);
  const lines = intent.split("\n");
  // why: a fact may be a line that a command printed, and an intent that quotes it is sent outside; held by "send nothing outside of what the command printed, and say where it is kept"
  return lines.map((line) => (facts.includes(line) ? FACT_KEPT_IN_LOG : line)).join("\n");
}
