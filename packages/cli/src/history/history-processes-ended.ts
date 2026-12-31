import type { StoredEvent } from "@boros/application";
import { WORK_IN_WORDS } from "./history-words.ts";

type ProcessesEnded = Extract<StoredEvent["body"], { type: "ProcessesEnded" }>;

export function describeProcessesEnded({ work, effect, count }: ProcessesEnded): string {
  const left = `left by ${WORK_IN_WORDS[work]} ${effect}`;
  return count === 1 ? `1 process ${left} was ended` : `${count} processes ${left} were ended`;
}
