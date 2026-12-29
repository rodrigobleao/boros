import { countWithNoun, type OpenTrouble, writeInstantAsDate } from "@boros/application";
import { MAX_STATUS_DETAIL_CHARS } from "../constants.ts";
import { shortened } from "../shared/format.ts";
import { joinVisibleLines } from "./why-queue-stopped.ts";

const TITLE_OF_OPEN_TROUBLES = "open troubles, the oldest first:";

export function describeCountOfOpenTroubles(troubles: readonly OpenTrouble[]): string {
  return troubles.length === 0 ? "" : `, ${countWithNoun(troubles.length, "open trouble")}`;
}

function describeOpenTrouble({ since, words }: OpenTrouble): string {
  return `  since ${writeInstantAsDate(since)}: ${shortened(joinVisibleLines(words), MAX_STATUS_DETAIL_CHARS)}`;
}

export function listLinesOfOpenTroubles(troubles: readonly OpenTrouble[]): string[] {
  return troubles.length === 0 ? [] : [TITLE_OF_OPEN_TROUBLES, ...troubles.map(describeOpenTrouble)];
}
