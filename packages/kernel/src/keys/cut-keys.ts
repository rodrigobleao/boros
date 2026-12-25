import { kindsOfKeysInText, MAX_CHECKED_LINE_CHARS } from "./find-keys.ts";
import { CHARACTER_OF_STANDING_KEY } from "./formats.ts";
import { spansOfPrivateKeyBlocks } from "./private-key-blocks.ts";

function startOfKeySplitOnLine(text: string, cut: number): number {
  let start = cut;
  while (CHARACTER_OF_STANDING_KEY.test(text.charAt(start - 1))) start -= 1;
  let end = cut;
  while (CHARACTER_OF_STANDING_KEY.test(text.charAt(end))) end += 1;
  if (end === cut) return cut;
  const run = text.slice(start, end);
  return run.length <= MAX_CHECKED_LINE_CHARS && kindsOfKeysInText(run).length > 0 ? start : cut;
}

function startOfBlockSplitAt(text: string, cut: number): number {
  return spansOfPrivateKeyBlocks(text).find((span) => cut < span.end)?.start ?? cut;
}

function endBeforeAnyKeySplitAt(text: string, cut: number): number {
  const earlier = Math.min(startOfKeySplitOnLine(text, cut), startOfBlockSplitAt(text, cut));
  return earlier === cut ? cut : endBeforeAnyKeySplitAt(text, earlier);
}

export function cutTextBeforeSplitKey(text: string, maxChars: number): string {
  return text.slice(0, endBeforeAnyKeySplitAt(text, maxChars));
}

function endOfKeySplitOnLine(text: string, cut: number): number {
  let start = cut;
  while (CHARACTER_OF_STANDING_KEY.test(text.charAt(start - 1))) start -= 1;
  if (start === cut) return cut;
  let end = cut;
  while (CHARACTER_OF_STANDING_KEY.test(text.charAt(end))) end += 1;
  const run = text.slice(start, end);
  return run.length <= MAX_CHECKED_LINE_CHARS && kindsOfKeysInText(run).length > 0 ? end : cut;
}

function endOfBlockSplitAt(text: string, cut: number): number {
  const before = spansOfPrivateKeyBlocks(text).filter((span) => span.start < cut);
  return Math.max(cut, before.at(-1)?.end ?? cut);
}

function startAfterAnyKeySplitAt(text: string, cut: number): number {
  const later = Math.max(endOfKeySplitOnLine(text, cut), endOfBlockSplitAt(text, cut));
  return later === cut ? cut : startAfterAnyKeySplitAt(text, later);
}

export function endOfTextAfterSplitKey(text: string, maxChars: number): string {
  return text.slice(startAfterAnyKeySplitAt(text, Math.max(0, text.length - maxChars)));
}
