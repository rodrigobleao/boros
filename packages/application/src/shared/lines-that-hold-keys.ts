import { type KeyKind, kindsOfKeysInText, MAX_SUMMARY_CHARS } from "@boros/kernel";

export const MAX_PART_OF_KEY_CHARS = 1_000;

const START_OF_KEY_MARK = "[a key: ";

const ESCAPE = String.fromCharCode(27);
const TERMINAL_STYLE = new RegExp(`${ESCAPE}\\[[\\d;]*m`, "g");
const LINE_END = /(\r?\n)/;
const PART_OF_KEY_AT_START = new RegExp(`^[\\w-]{1,${MAX_PART_OF_KEY_CHARS}}`);
const PART_OF_KEY_AT_END = new RegExp(`[\\w-]{1,${MAX_PART_OF_KEY_CHARS}}$`);

function findKindsOfPrintedKeys(printed: string): KeyKind[] {
  // why: a style ends with a letter, and a key right after a letter is taken for the rest of a longer word; held by "finds a key that a program printed in colour"
  return kindsOfKeysInText(printed.replace(TERMINAL_STYLE, " "));
}

function replaceLineThatHoldsKey(line: string, kind: KeyKind): string {
  const kinds = findKindsOfPrintedKeys(line);
  return kinds.includes(kind) ? kinds.map((held) => `${START_OF_KEY_MARK}${held}]`).join(" ") : line;
}

function replaceLinesThatHoldKind(text: string, kind: KeyKind): string {
  const lines = text.split(LINE_END);
  return lines.map((line) => replaceLineThatHoldsKey(line, kind)).join("");
}

export function replaceLinesThatHoldKeys(text: string): string {
  return findKindsOfPrintedKeys(text).reduce(replaceLinesThatHoldKind, text);
}

export function isLineReplacedForKeys(line: string): boolean {
  return line.startsWith(START_OF_KEY_MARK);
}

export function dropPartOfKeyAtStart(cutText: string): string {
  return cutText.replace(PART_OF_KEY_AT_START, "");
}

export function dropPartOfKeyAtEnd(cutText: string): string {
  return cutText.replace(PART_OF_KEY_AT_END, "");
}

export function keepBeginningOfFailure(why: string): string {
  return replaceLinesThatHoldKeys(why).slice(0, MAX_SUMMARY_CHARS);
}
