import { joinChangesOfBothSides, type TextsOfJoinedPlace } from "../merge/joined-place.ts";
import { type HunkBetweenLines, listHunksBetween } from "../merge/line-moves.ts";

const BYTE_OF_NO_TEXT = "\0";

type Lines = readonly string[];

type VersionsOfFile = Readonly<{ base: string; trunk: string; stream: string }>;

type Stretch = Readonly<{ from: number; until: number }>;

export type PlaceInMemory = TextsOfJoinedPlace & Readonly<{ line: number }>;

export type FileJoinedInMemory = Readonly<{ text: string; places: readonly PlaceInMemory[] }>;

export function splitTextIntoLines(text: string): string[] {
  return text.split(/(?<=\n)/).filter((line) => line !== "");
}

function findStretchesThatSidesChanged(hunks: readonly Stretch[]): Stretch[] {
  const stretches: { from: number; until: number }[] = [];
  for (const { from, until } of hunks.toSorted((one, other) => one.from - other.from)) {
    const last = stretches.at(-1);
    if (last && from <= last.until) last.until = Math.max(last.until, until);
    else stretches.push({ from, until });
  }
  return stretches;
}

function writeStretchOfSide(base: Lines, { from, until }: Stretch, hunks: readonly HunkBetweenLines[]) {
  const within = hunks.filter((hunk) => hunk.from >= from && hunk.until <= until);
  const kept = [from, ...within.map((hunk) => hunk.until)].map((start, index) =>
    base.slice(start, within[index]?.from ?? until),
  );
  return kept.flatMap((lines, index) => [...lines, ...(within[index]?.added ?? [])]);
}

function joinPlaceInMemory(base: Lines, trunk: Lines, stream: Lines): TextsOfJoinedPlace | undefined {
  const joined = joinChangesOfBothSides({ base, trunk, stream });
  if (joined.kind !== "joined") return undefined;
  const [before, ours, theirs, result] = [base, trunk, stream, joined.lines].map((lines) => lines.join(""));
  return { base: before ?? "", trunk: ours ?? "", stream: theirs ?? "", result: result ?? "" };
}

function joinWholeFileAsOnePlace(base: Lines, trunk: Lines, stream: Lines): FileJoinedInMemory | undefined {
  const place = joinPlaceInMemory(base, trunk, stream);
  return place && { text: place.result, places: [{ ...place, line: 1 }] };
}

export function joinFileInMemory(versions: VersionsOfFile): FileJoinedInMemory | undefined {
  if (Object.values(versions).some((text) => text.includes(BYTE_OF_NO_TEXT))) return undefined;
  const base = splitTextIntoLines(versions.base);
  const trunk = splitTextIntoLines(versions.trunk);
  const stream = splitTextIntoLines(versions.stream);
  const ofTrunk = listHunksBetween(base, trunk);
  const ofStream = listHunksBetween(base, stream);
  const places: PlaceInMemory[] = [];
  let text = "";
  let next = 0;
  for (const stretch of findStretchesThatSidesChanged([...ofTrunk, ...ofStream])) {
    const before = base.slice(stretch.from, stretch.until).join("");
    const ours = writeStretchOfSide(base, stretch, ofTrunk);
    const theirs = writeStretchOfSide(base, stretch, ofStream);
    text += base.slice(next, stretch.from).join("");
    next = stretch.until;
    if (ours.join("") === before || ours.join("") === theirs.join("")) text += theirs.join("");
    else if (theirs.join("") === before) text += ours.join("");
    else {
      const place = joinPlaceInMemory(base.slice(stretch.from, stretch.until), ours, theirs);
      if (!place) return undefined;
      places.push({ ...place, line: splitTextIntoLines(text).length + 1 });
      text += place.result;
    }
  }
  if (places.length === 0) return joinWholeFileAsOnePlace(base, trunk, stream);
  return { text: text + base.slice(next).join(""), places };
}
