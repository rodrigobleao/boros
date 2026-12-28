import { clipTo } from "../agent/ask-runtime.ts";
import { oneLine } from "../shared/text.ts";
import { MAX_FACT_CHARS } from "./evidence-room.ts";

// why: a quote of a proposer is collapsed to single spaces and must still hold the mark; held by "rests on every fact that one of its quotes is found in, however the quote is spaced, and on five at most"
export const KEY_MARK = " » ";

const STAND_IN_FOR_MARK_CHARACTER = ">";

// why: what a planner took for granted is followed by words of this length, which stay whole while the line has room; held by "is cut to the length of a line, after the words of its subject that fit and before what follows its mark"
const MIN_REST_CHARS = 33;

const MAX_KEY_CHARS = MAX_FACT_CHARS - KEY_MARK.length - MIN_REST_CHARS;

export function writeFact(key: string, rest: string): string {
  const keyWithoutMark = oneLine(key.replaceAll(KEY_MARK.trim(), STAND_IN_FOR_MARK_CHARACTER));
  const keyAndMark = `${clipTo(keyWithoutMark, MAX_KEY_CHARS)}${KEY_MARK}`;
  return `${keyAndMark}${clipTo(oneLine(rest), MAX_FACT_CHARS - keyAndMark.length)}`;
}

export function readFactKey(line: string): string {
  const end = line.indexOf(KEY_MARK);
  return end === -1 ? line : line.slice(0, end);
}
