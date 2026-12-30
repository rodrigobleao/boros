import { type Instant, MAX_OWN_REQUEST_CHARS, TARGET_OWN_REQUEST_CHARS } from "@boros/kernel";
import { z } from "zod";

export const OWN_STREAM_PREFIX = "improve-";

const MAX_FITTED_NAME_CHARS = 40;

export const HOW_LONG_A_REQUEST_IS = `Aim at ${TARGET_OWN_REQUEST_CHARS} characters: passing that refuses nothing, and ${MAX_OWN_REQUEST_CHARS} is the most`;

// why: a shorter quote is found in almost any text, and says nothing of which one was meant; held by "makes a judgment of a quote just under the least length, and keeps one exactly on it"
export const MIN_QUOTE_CHARS = 12;

const ESCAPE = "\u001b";
const BELL = "\u0007";
const TERMINAL_SEQUENCES = new RegExp(
  `${ESCAPE}\\[[0-?]*[ -/]*[@-~]|${ESCAPE}\\][^${BELL}${ESCAPE}]*(?:${BELL}|${ESCAPE}\\\\)?`,
  "g",
);
const UNSEEN = /[\p{Cc}\p{Cf}]/gu;

export function oneLine(text: string): string {
  return text.replaceAll(/\s+/g, " ").trim();
}

export function withoutTerminalSequences(text: string): string {
  return text.replace(TERMINAL_SEQUENCES, "").replace(UNSEEN, "");
}

function keepWhatIsSeenOfLine(line: string): string {
  // why: a tab is an unseen mark too, and the words beside it would be joined; held by "keeps a space where a tab stood between two words"
  return oneLine(oneLine(line).replace(UNSEEN, ""));
}

export function splitIntoVisibleLines(printed: string): string[] {
  return printed
    .replace(TERMINAL_SEQUENCES, "")
    .split(/[\r\n]+/)
    .map(keepWhatIsSeenOfLine)
    .filter((line) => line !== "");
}

export function writeInstantAsDate(instant: Instant): string {
  return z.coerce.date().parse(instant).toISOString();
}

export function countWithNoun(count: number, thing: string): string {
  return `${count} ${thing}${count === 1 ? "" : "s"}`;
}

export function keepFirstTextsThatFit(
  texts: readonly string[],
  separator: string,
  mostChars: number,
): readonly string[] {
  const isPastRoom = (_: string, index: number) =>
    texts.slice(0, index + 1).join(separator).length > mostChars;
  const firstLeftOut = texts.findIndex(isPastRoom);
  return firstLeftOut === -1 ? texts : texts.slice(0, firstLeftOut);
}

export function fitNameOfStream(name: string): string {
  const words = name.toLowerCase().match(/[a-z0-9]+/g) ?? [];
  return words.join("-").slice(0, MAX_FITTED_NAME_CHARS);
}
