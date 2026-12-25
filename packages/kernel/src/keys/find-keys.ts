import { type AddedLine, addedLinesOfPatch, type FileOfAddedLine } from "./added-lines.ts";
import { KEY_KINDS, type KeyKind, MADE_UP_WORDS, PATTERN_OF_KEY_KIND } from "./formats.ts";

export const LINE_TOO_LONG_TO_CHECK = "line too long to check";

// why: a pattern that takes a run of any length is tried at each place it may start, which grows with the square of the line; held by "refuses a line over the limit by name, and looks for no key in it"
export const MAX_CHECKED_LINE_CHARS = 5_000;

export type KeyFindingKind = KeyKind | typeof LINE_TOO_LONG_TO_CHECK;

export type KeyFinding = Readonly<{ file: FileOfAddedLine; line: number; kind: KeyFindingKind }>;

type PlaceOfKey = Readonly<{ kind: KeyKind; start: number; end: number }>;

export function isMadeUpValue(value: string): boolean {
  const lowered = value.toLowerCase();
  return MADE_UP_WORDS.some((word) => lowered.includes(word));
}

function findKeysOfKind(kind: KeyKind, text: string): PlaceOfKey[] {
  return [...text.matchAll(PATTERN_OF_KEY_KIND[kind])]
    .filter((match) => !isMadeUpValue(match[0]))
    .map((match) => ({ kind, start: match.index, end: match.index + match[0].length }));
}

export function kindsOfKeysInText(text: string): KeyKind[] {
  return KEY_KINDS.filter((kind) => findKeysOfKind(kind, text).length > 0);
}

function nameKeyByKind(kind: KeyFindingKind): string {
  return `[a key: ${kind}]`;
}

function replaceKeysInLineWithKinds(line: string): string {
  if (line.length > MAX_CHECKED_LINE_CHARS)
    return `${nameKeyByKind(LINE_TOO_LONG_TO_CHECK)}${line.endsWith("\r") ? "\r" : ""}`;
  const places = KEY_KINDS.flatMap((kind) => findKeysOfKind(kind, line));
  let replaced = "";
  let copiedUpTo = 0;
  for (const { kind, start, end } of places.sort((one, other) => one.start - other.start)) {
    replaced += `${line.slice(copiedUpTo, start)}${nameKeyByKind(kind)}`;
    copiedUpTo = Math.max(copiedUpTo, end);
  }
  return `${replaced}${line.slice(copiedUpTo)}`;
}

export function replaceKeysInTextWithKinds(text: string): string {
  return text.split("\n").map(replaceKeysInLineWithKinds).join("\n");
}

export function findKeysInAddedLines(addedLines: readonly AddedLine[]): KeyFinding[] {
  return addedLines.flatMap(({ file, line, text }): KeyFinding[] =>
    text.length > MAX_CHECKED_LINE_CHARS
      ? [{ file, line, kind: LINE_TOO_LONG_TO_CHECK }]
      : kindsOfKeysInText(text).map((kind) => ({ file, line, kind })),
  );
}

export function findKeysInPatch(patch: string): KeyFinding[] {
  return findKeysInAddedLines(addedLinesOfPatch(patch));
}
