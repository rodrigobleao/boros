import { keepVisibleTextOfEveryLine, oneLine } from "../shared/text.ts";

const NOTHING_VISIBLE = "(no visible text)";
const LIST_INDENT = "  ";
const ENTRY_INDENT = "      ";
const NAMES_JOINED_BY = ", ";

// why: a filler letter and a variation mark show nothing, and are no control or format character; held by "leaves out what cannot be seen, whatever kind of character it is"
const CHARS_THAT_SHOW_NOTHING = /[\p{Default_Ignorable_Code_Point}\u2800]/gu;

export function showWordsOnTheirLines(words: string): string {
  return keepVisibleTextOfEveryLine(words.replace(CHARS_THAT_SHOW_NOTHING, ""));
}

export function showWordsOnOneLine(words: string): string {
  const visible = oneLine(showWordsOnTheirLines(words));
  return visible === "" ? NOTHING_VISIBLE : visible;
}

export function writeFactOfAnswer(label: string, words: string): string {
  return `${label}: ${showWordsOnOneLine(words)}`;
}

export function writeNamesInOneFact(label: string, names: readonly string[]): string[] {
  if (names.length === 0) return [];
  return [`${label}: ${names.map(showWordsOnOneLine).join(NAMES_JOINED_BY)}`];
}

export function writeEntryUnderMark(
  mark: string,
  [first, ...others]: readonly [string, ...string[]],
): string[] {
  return [`${LIST_INDENT}${mark}  ${first}`, ...others.map((fact) => `${ENTRY_INDENT}${fact}`)];
}

export function writeSentencesAsList(sentences: readonly string[]): string[] {
  return sentences.map((sentence) => `${LIST_INDENT}- ${showWordsOnOneLine(sentence)}`);
}
