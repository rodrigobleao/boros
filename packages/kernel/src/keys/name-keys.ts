import { isMadeUpValue, LINE_TOO_LONG_TO_CHECK, MAX_CHECKED_LINE_CHARS } from "./find-keys.ts";
import { KEY_KINDS, type KeyKind, PATTERN_OF_KEY_KIND } from "./formats.ts";
import { type SpanOfText, spansOfPrivateKeyBlocks } from "./private-key-blocks.ts";

const KEY_MARK_WORDS = "a key";

const LINE_END = "\n";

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

function spansOfKeysOfKind(text: string, kind: KeyKind): SpanOfText[] {
  if (kind === "private key block") return spansOfPrivateKeyBlocks(text);
  return [...text.matchAll(PATTERN_OF_KEY_KIND[kind])]
    .filter((match) => !isMadeUpValue(match[0]))
    .map((match) => ({ start: match.index, end: match.index + match[0].length }));
}

function nameKeysOfKind(text: string, kind: KeyKind): string {
  const pieces: string[] = [];
  let copiedUpTo = 0;
  for (const span of spansOfKeysOfKind(text, kind)) {
    pieces.push(text.slice(copiedUpTo, span.start), markOfKeyKind(kind));
    copiedUpTo = span.end;
  }
  pieces.push(text.slice(copiedUpTo));
  return pieces.join("");
}

export function withKeysNamed(text: string): string {
  const named = KEY_KINDS.reduce(nameKeysOfKind, markLinesTooLongToCheck(text));
  return named === text ? named : withKeysNamed(named);
}
