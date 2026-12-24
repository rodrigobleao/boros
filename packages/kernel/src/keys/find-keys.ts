import { type AddedLine, addedLinesOfPatch } from "./added-lines.ts";
import { KEY_KINDS, type KeyKind, MADE_UP_WORDS, PATTERN_OF_KEY_KIND } from "./formats.ts";

export const LINE_TOO_LONG_TO_CHECK = "line too long to check";

// why: a pattern that takes a run of any length is tried at each place it may start, which grows with the square of the line; held by "refuses a line over the limit by name, and looks for no key in it"
export const MAX_CHECKED_LINE_CHARS = 5_000;

export type KeyFindingKind = KeyKind | typeof LINE_TOO_LONG_TO_CHECK;

export type KeyFinding = Readonly<{ path: string; line: number; kind: KeyFindingKind }>;

export function isMadeUpValue(value: string): boolean {
  const lowered = value.toLowerCase();
  return MADE_UP_WORDS.some((word) => lowered.includes(word));
}

export function kindsOfKeysInText(text: string): KeyKind[] {
  return KEY_KINDS.filter((kind) =>
    [...text.matchAll(PATTERN_OF_KEY_KIND[kind])].some((match) => !isMadeUpValue(match[0])),
  );
}

export function findKeysInAddedLines(addedLines: readonly AddedLine[]): KeyFinding[] {
  return addedLines.flatMap(({ path, line, text }): KeyFinding[] =>
    text.length > MAX_CHECKED_LINE_CHARS
      ? [{ path, line, kind: LINE_TOO_LONG_TO_CHECK }]
      : kindsOfKeysInText(text).map((kind) => ({ path, line, kind })),
  );
}

export function findKeysInPatch(patch: string): KeyFinding[] {
  return findKeysInAddedLines(addedLinesOfPatch(patch));
}
