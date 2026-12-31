import {
  IMPROVEMENT_ID_LETTER,
  MARKET_ID_LETTER,
  POINT_ID_LETTER,
  STAGE_ID_LETTER,
  STATEMENT_ID_LETTER,
} from "./interview-answer.ts";

const ID_LETTER_OF_LIST = new Map<string | undefined, string>([
  ["behaviour", STATEMENT_ID_LETTER],
  ["decided", POINT_ID_LETTER],
  ["improvements", IMPROVEMENT_ID_LETTER],
  ["market", MARKET_ID_LETTER],
  ["stages", STAGE_ID_LETTER],
]);

const WORDS_OF_LIST_THAT_KEEPS_FIRST_ENTRIES = new Map<string | undefined, string>([
  ["said", "settled by the command"],
  ["market", "what others do"],
  ["out", "what is out"],
]);

function countPlaceFromOne(part: string): string {
  const place = Number(part);
  return Number.isNaN(place) ? part : String(place + 1);
}

function nameCutText(field: string): string {
  const [list, ...within] = field.split(".");
  const told = within.map(countPlaceFromOne).join(" ");
  const letter = ID_LETTER_OF_LIST.get(list);
  if (letter !== undefined) return `${letter}${told}`;
  return `${WORDS_OF_LIST_THAT_KEEPS_FIRST_ENTRIES.get(list) ?? list} ${told}`.trimEnd();
}

export function describeCutFields(cutFields: readonly string[]): string[] {
  const lists = cutFields.flatMap((field) => WORDS_OF_LIST_THAT_KEEPS_FIRST_ENTRIES.get(field) ?? []);
  const texts = cutFields.filter((field) => !WORDS_OF_LIST_THAT_KEEPS_FIRST_ENTRIES.has(field));
  return [
    ...(texts.length === 0 ? [] : [`  texts cut to their longest: ${texts.map(nameCutText).join(", ")}`]),
    ...(lists.length === 0 ? [] : [`  lists that keep their first entries alone: ${lists.join(", ")}`]),
  ];
}
