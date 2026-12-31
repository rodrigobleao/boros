import { type StoredEvent, splitIntoVisibleLines } from "@boros/application";
import { MS_PER_SECOND } from "@boros/kernel";
import { durationShown } from "../shared/format.ts";
import { WORK_IN_WORDS } from "./history-words.ts";

type WorkStartLost = Extract<StoredEvent["body"], { type: "WorkStartLost" }>;

function describeEndingOfProcess(ending: WorkStartLost["ending"]): string {
  switch (ending.kind) {
    case "exit_code":
      return `its process ended with the exit code ${ending.exitCode}`;
    case "signal":
      return `its process was ended by the signal ${ending.signal}`;
    case "ended_by_boros":
      return "boros ended its process";
    case "not_known":
      return "boros does not know how its process ended";
  }
}

function describeTimeRun(ranForMs: number): string {
  return ranForMs < MS_PER_SECOND ? "less than 1s" : durationShown(ranForMs);
}

export function describeWorkStartLost(event: WorkStartLost): string {
  const { work, effect, ending, lastAliveAt, ranForMs, outputEnd } = event;
  const facts = [`a start of ${WORK_IN_WORDS[work]} ${effect} was lost: ${describeEndingOfProcess(ending)}`];
  if (lastAliveAt !== undefined) facts.push(`last alive at ${new Date(lastAliveAt).toISOString()}`);
  if (ranForMs !== undefined) facts.push(`had run for ${describeTimeRun(ranForMs)}`);
  const printed = splitIntoVisibleLines(outputEnd ?? "").join(" ");
  if (printed !== "") facts.push(`the end of what it printed: ${printed}`);
  return facts.join(", ");
}
