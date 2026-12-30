import {
  LINE_THAT_OPENS_REFUSED_LINES,
  WORDS_OF_EXCUSE_BEYOND_LIMIT,
  WORDS_OF_EXCUSE_WITHOUT_KIND,
  WORDS_OF_LINES_LEFT_OUT,
} from "@boros/kernel";
import { MAX_CLOSING_CHARS, MAX_GROWN_CLOSING_CHARS } from "../constants.ts";
import type { Mutant } from "../mutants/mutant.ts";
import type { Outcome } from "../runs/outcome.ts";
import { countWithOneOrMany } from "../shared/count-words.ts";
import type { Verdict } from "./verdict.ts";

export type RefusedLine = { readonly place: string; readonly wrong: string };

type WrongAtLine = { readonly file: string; readonly line: number; readonly wrong: string };

export const BETWEEN_WRONGS_OF_LINE = "; ";

const WHY_NONE_COULD = new Map([
  ["unreached", ", in code that no test of its package runs"],
  ["unheld", ", in a file whose tests pass even when it is broken at its top"],
]);

export function describeWrongChange({ mutant, result }: Outcome): string {
  return `${mutant.shown}${WHY_NONE_COULD.get(result) ?? ""}`;
}

export function describeInEveryWay({ shown }: Pick<Mutant, "shown">): string[] {
  return [shown, ...[...WHY_NONE_COULD.values()].map((why) => `${shown}${why}`)];
}

function compareByFileThenLine(one: WrongAtLine, other: WrongAtLine): number {
  return one.file.localeCompare(other.file) || one.line - other.line;
}

export function listRefusedLines({ unnoticed, unkinded, excused, mayBeExcused }: Verdict): RefusedLine[] {
  const excusedBeyondLimit = excused.length > mayBeExcused ? excused : [];
  const wrongs: WrongAtLine[] = [
    ...unnoticed.map((outcome) => ({
      file: outcome.mutant.file,
      line: outcome.mutant.line,
      wrong: describeWrongChange(outcome),
    })),
    ...unkinded.map(({ file, line, reason }) => ({
      file,
      line,
      wrong: `${WORDS_OF_EXCUSE_WITHOUT_KIND}: ${reason}`,
    })),
    ...excusedBeyondLimit.map(({ file, line, reason }) => ({
      file,
      line,
      wrong: `${WORDS_OF_EXCUSE_BEYOND_LIMIT}: ${reason}`,
    })),
  ];
  const wrongsOfEachPlace = Map.groupBy(
    wrongs.sort(compareByFileThenLine),
    ({ file, line }) => `${file}:${line}`,
  );
  return [...wrongsOfEachPlace].map(([place, wrongsThere]) => ({
    place,
    wrong: wrongsThere.map(({ wrong }) => wrong).join(BETWEEN_WRONGS_OF_LINE),
  }));
}

function sayHowManyAreLeftOut(count: number): string[] {
  if (count === 0) return [];
  return [
    `${countWithOneOrMany(count, "refused line is", "refused lines are")} ${WORDS_OF_LINES_LEFT_OUT}: the list further up in the output has all of them.`,
  ];
}

function describeLinesWhileRoomLasts(refused: readonly RefusedLine[], roomChars: number): string[] {
  let room = roomChars;
  return refused.map(({ place, wrong }) => {
    const described = `${place} ${wrong}`;
    room -= described.length - place.length;
    return room >= 0 ? described : place;
  });
}

export function closeWithRefusedLines(sentences: readonly string[], refused: readonly RefusedLine[]): string {
  const composeWithList = (list: readonly string[]): string =>
    [
      ...sentences,
      ...sayHowManyAreLeftOut(refused.length - list.length),
      LINE_THAT_OPENS_REFUSED_LINES,
      ...list,
    ].join("\n");
  const places = refused.map(({ place }) => place);
  let kept = refused.length;
  while (kept > 1 && composeWithList(places.slice(0, kept)).length > MAX_GROWN_CLOSING_CHARS) kept -= 1;
  const charsWithPlacesAlone = composeWithList(places.slice(0, kept)).length;
  const mostChars = charsWithPlacesAlone <= MAX_CLOSING_CHARS ? MAX_CLOSING_CHARS : MAX_GROWN_CLOSING_CHARS;
  return composeWithList(
    describeLinesWhileRoomLasts(refused.slice(0, kept), mostChars - charsWithPlacesAlone),
  );
}
