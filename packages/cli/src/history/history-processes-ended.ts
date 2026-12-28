import type { StoredEvent } from "@boros/application";

type ProcessesEnded = Extract<StoredEvent["body"], { type: "ProcessesEnded" }>;

const WORK_IN_WORDS: Readonly<Record<ProcessesEnded["work"], string>> = {
  run: "the run",
  gates: "the round of gates",
};

export function describeProcessesEnded({ work, effect, count }: ProcessesEnded): string {
  const left = `left by ${WORK_IN_WORDS[work]} ${effect}`;
  return count === 1 ? `1 process ${left} was ended` : `${count} processes ${left} were ended`;
}
