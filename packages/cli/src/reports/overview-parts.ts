import {
  changedNothing,
  countWithNoun,
  type PositionInEntryLine,
  type StoredEvent,
  withoutTerminalSequences,
} from "@boros/application";
import type { CommitId, NamesOfParts, PartOfRequest } from "@boros/kernel";
import { shortCommitShown } from "../history/history-words.ts";

const REQUEST_HELD_ALREADY = "the request already held, nothing was changed";

export function describeMergedStream(commit: CommitId, history: readonly StoredEvent[]): string {
  const merged = `merged at ${shortCommitShown(commit)}`;
  return changedNothing(history) ? `${merged}: ${REQUEST_HELD_ALREADY}` : merged;
}

export function describePartsOfDivided(parts: NamesOfParts): string {
  return withoutTerminalSequences(
    `divided in ${countWithNoun(parts.length, "part")}, each a stream of its own: ${parts.join("; ")}`,
  );
}

export function describePositionInEntryLine(found: PositionInEntryLine | undefined): string {
  return found === undefined ? "" : `, ${found.position} of ${found.streamsInLine} in the line to the trunk`;
}

export function describePlaceAsPart(part: PartOfRequest | undefined): string {
  if (part === undefined) return "";
  return withoutTerminalSequences(`  part ${part.number} of ${part.count} of ${part.original}`);
}
