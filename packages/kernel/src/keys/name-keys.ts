import { isMadeUpValue, LINE_TOO_LONG_TO_CHECK, MAX_CHECKED_LINE_CHARS } from "./find-keys.ts";
import { KEY_KINDS, type KeyKind, PATTERN_OF_KEY_KIND } from "./formats.ts";

const KEY_MARK_WORDS = "a key";

const LINE_END = "\n";
const PRIVATE_KEY_BODY_AND_END =
  /(?:\r?\n[A-Za-z0-9+/=]+(?=\r?\n|$))*(?:\r?\n-----END (?:[A-Z0-9]+ )*PRIVATE KEY-----)?/;

function markInPlaceOf(words: string): string {
  return `[${words}]`;
}

function markOfKeyKind(kind: KeyKind): string {
  return markInPlaceOf(`${KEY_MARK_WORDS}: ${kind}`);
}

function markLinesTooLongToCheck(text: string): string {
  return text
    .split(LINE_END)
    .map((line) => (line.length > MAX_CHECKED_LINE_CHARS ? markInPlaceOf(LINE_TOO_LONG_TO_CHECK) : line))
    .join(LINE_END);
}

function endOfKeyStartingBlock(text: string, kind: KeyKind, matchEnd: number): number {
  if (kind !== "private key block") return matchEnd;
  return text.length - text.slice(matchEnd).replace(PRIVATE_KEY_BODY_AND_END, "").length;
}

function nameKeysOfKind(text: string, kind: KeyKind): string {
  const pieces: string[] = [];
  let copiedUpTo = 0;
  for (const match of text.matchAll(PATTERN_OF_KEY_KIND[kind])) {
    if (isMadeUpValue(match[0])) continue;
    pieces.push(text.slice(copiedUpTo, match.index), markOfKeyKind(kind));
    copiedUpTo = endOfKeyStartingBlock(text, kind, match.index + match[0].length);
  }
  pieces.push(text.slice(copiedUpTo));
  return pieces.join("");
}

export function withKeysNamed(text: string): string {
  const named = KEY_KINDS.reduce(nameKeysOfKind, markLinesTooLongToCheck(text));
  return named === text ? named : withKeysNamed(named);
}
