import { clipTo, oneLine } from "./ask-runtime.ts";
import { MAX_FACT_CHARS } from "./evidence-room.ts";

// why: a quote of a proposer is collapsed to single spaces and must still hold the mark; held by "rests on every fact that one of its quotes is found in, however the quote is spaced, and on five at most"
export const KEY_MARK = " » ";

const STAND_IN_FOR_MARK_CHARACTER = ">";

// why: the words of a run with what starts them fit whole, and a longer subject leaves the rest of the line room; held by "is cut the same at every look when its subject is too long to leave room, and the line keeps its mark"
const MAX_KEY_CHARS = 200;

export function writeFact(key: string, rest: string): string {
  const keyWithoutMark = oneLine(key.replaceAll(KEY_MARK.trim(), STAND_IN_FOR_MARK_CHARACTER));
  return clipTo(`${clipTo(keyWithoutMark, MAX_KEY_CHARS)}${KEY_MARK}${oneLine(rest)}`, MAX_FACT_CHARS);
}

export function readFactKey(line: string): string {
  const end = line.indexOf(KEY_MARK);
  return end === -1 ? line : line.slice(0, end);
}
