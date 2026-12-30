import { LINE_THAT_OPENS_REFUSED_LINES, WORDS_OF_LINES_LEFT_OUT } from "@boros/kernel";
import { readPlacedText } from "./refused-line-lists.ts";

export const MAX_KEPT_LISTS_CHARS = 30_000;

export type KeptLists = { readonly text: string; readonly isInList?: boolean | undefined } | undefined;

export const NO_LISTS_YET: KeptLists = { text: "" };

export function keepLineOfRefusedLists(kept: KeptLists, lineUnlessCut: string | undefined): KeptLists {
  if (kept === undefined) return undefined;
  if (lineUnlessCut === undefined) return kept.isInList ? undefined : kept;
  const shown = lineUnlessCut.replace(/\r$/, "");
  const isOpening = shown === LINE_THAT_OPENS_REFUSED_LINES;
  if (!kept.isInList && !isOpening && !shown.includes(WORDS_OF_LINES_LEFT_OUT)) return kept;
  const text = `${kept.text}${shown}\n`;
  if (text.length > MAX_KEPT_LISTS_CHARS) return undefined;
  return { text, isInList: isOpening || (kept.isInList && readPlacedText(shown) !== undefined) };
}

export function readKeptLists(kept: KeptLists): string {
  return kept?.text ?? "";
}
