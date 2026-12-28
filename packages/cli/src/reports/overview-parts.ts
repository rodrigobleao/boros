import { countWithNoun } from "@boros/application";
import type { NamesOfParts, PartOfRequest } from "@boros/kernel";
import { withoutTerminalSequences } from "../history/history.ts";

export function describePartsOfDivided(parts: NamesOfParts): string {
  return withoutTerminalSequences(
    `divided in ${countWithNoun(parts.length, "part")}, each a stream of its own: ${parts.join("; ")}`,
  );
}

export function describePlaceAsPart(part: PartOfRequest | undefined): string {
  if (part === undefined) return "";
  return withoutTerminalSequences(`  part ${part.number} of ${part.count} of ${part.original}`);
}
