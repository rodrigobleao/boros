import { type QueueStop, writeInstantAsDate } from "@boros/application";
import { MAX_STATUS_DETAIL_CHARS } from "../constants.ts";
import { splitIntoVisibleLines } from "../history/history.ts";
import { shortened } from "../shared/format.ts";

export function joinVisibleLines(text: string): string {
  return splitIntoVisibleLines(text).join(" ");
}

export function describeStoppedQueueForStatus({ project, since, gate, firstLines }: QueueStop): string {
  const printed = joinVisibleLines(firstLines);
  const reported = printed === "" ? "It reported nothing." : `It reported: ${printed}`;
  const why = `The command ${joinVisibleLines(gate)} could not run. ${reported}`;
  return `The queue of the project ${project} has been stopped since ${writeInstantAsDate(since)}. ${shortened(why, MAX_STATUS_DETAIL_CHARS)}`;
}
