import { listHunksBetween, listLinesPossiblyRemoved } from "./line-moves.ts";

const MAX_LINES_OF_SIDE_TO_JOIN = 1_000;

export const LINES_SHOWN_AROUND_JOINED_PLACE = 10;

export const MAX_SUBJECTS_OF_JOINED_FILE = 10;

export type PlaceOfClash = Readonly<{
  base: readonly string[] | undefined;
  trunk: readonly string[];
  stream: readonly string[];
}>;

export type JoinedPlace =
  Readonly<{ kind: "joined"; lines: readonly string[] }> | Readonly<{ kind: "cannot_be_joined" }>;

export type TextsOfJoinedPlace = Readonly<{ base: string; trunk: string; stream: string; result: string }>;

export type LinesAroundPlace = Readonly<{ before: string; after: string }>;

function hasLineTouchedByBoth(base: readonly string[], { trunk, stream }: PlaceOfClash): boolean {
  // why: which of several equal lines a side deleted cannot be told, so each that it may have deleted counts; held by "never joins when both sides deleted one line, also among equal lines"
  const touchedByTrunk = new Set(listLinesPossiblyRemoved(base, trunk));
  return listLinesPossiblyRemoved(base, stream).some((line) => touchedByTrunk.has(line));
}

function placeChangesInOrderOfBase(base: readonly string[], { trunk, stream }: PlaceOfClash): string[] {
  const changes = [...listHunksBetween(base, trunk), ...listHunksBetween(base, stream)];
  const untouched = [...base.entries()]
    .filter(([line]) => !changes.some(({ from, until }) => from <= line && line < until))
    .map(([line, text]) => ({ from: line, added: [text] }));
  const additionsBeforeReplacements = changes.toSorted((one, other) => one.until - other.until);
  return [...additionsBeforeReplacements, ...untouched]
    .toSorted((one, other) => one.from - other.from)
    .flatMap(({ added }) => added);
}

export function joinChangesOfBothSides(place: PlaceOfClash): JoinedPlace {
  const { base, trunk, stream } = place;
  if (base === undefined) return { kind: "cannot_be_joined" };
  const isTooLarge = [base, trunk, stream].some(({ length }) => length > MAX_LINES_OF_SIDE_TO_JOIN);
  if (isTooLarge || hasLineTouchedByBoth(base, place)) return { kind: "cannot_be_joined" };
  const lines = placeChangesInOrderOfBase(base, place);
  const isLineGlued = lines.slice(0, -1).some((line) => !line.endsWith("\n"));
  return isLineGlued ? { kind: "cannot_be_joined" } : { kind: "joined", lines };
}

export function canJoinedPlacesBeRead(places: readonly TextsOfJoinedPlace[], maxChars: number): boolean {
  const texts = places.flatMap(({ base, trunk, stream, result }) => [base, trunk, stream, result]);
  return texts.join("").length <= maxChars;
}

export function cutLinesAroundPlace(
  file: readonly string[],
  { from, until }: Readonly<{ from: number; until: number }>,
): LinesAroundPlace {
  const firstShown = Math.max(0, from - LINES_SHOWN_AROUND_JOINED_PLACE);
  return {
    before: file.slice(firstShown, from).join(""),
    after: file.slice(until, until + LINES_SHOWN_AROUND_JOINED_PLACE).join(""),
  };
}
