import { isDeepStrictEqual } from "node:util";

const HUNK_HEADER = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/;
const COUNT_WHEN_LEFT_OUT = "1";

const MARK_BEFORE_TRUNK = { mark: "<<<<<<<" };
const MARK_BEFORE_BASE = { mark: "|||||||" };
const MARK_BEFORE_STREAM = { mark: "=======" };
const MARK_AFTER_STREAM = { mark: ">>>>>>>" };

type Lines = readonly string[];

type MarkOfGit = Readonly<{ mark: string }>;

type StretchOfBase = Readonly<{ from: number; until: number }>;

export type HunkOfSide = StretchOfBase & Readonly<{ added: Lines }>;

export type VersionsOfPlace = Readonly<{ base: Lines; trunk: Lines; stream: Lines }>;

export type PartOfFile =
  Readonly<{ kind: "settled"; lines: Lines }> | Readonly<{ kind: "stopped"; place: VersionsOfPlace }>;

export type ChangesOfBothSides = Readonly<{
  base: Lines;
  trunk: readonly HunkOfSide[];
  stream: readonly HunkOfSide[];
}>;

export function splitIntoLinesWithEnds(text: string): string[] {
  return text.split(/(?<=\n)/).filter((line) => line !== "");
}

function findStretchOfHeader(first: string, count: string): StretchOfBase {
  // why: a hunk with no line on a side names the line before it, and any other names its first line; held by "is where the trunk and the stream each added lines at one point"
  const from = count === "0" ? Number(first) : Number(first) - 1;
  return { from, until: from + Number(count) };
}

export function readHunksOfSide(diffWithoutContext: string, side: Lines): HunkOfSide[] {
  return diffWithoutContext.split("\n").flatMap((line) => {
    const header = HUNK_HEADER.exec(line);
    if (!header) return [];
    const [, first = "", removed = COUNT_WHEN_LEFT_OUT, firstAdded = "", added = COUNT_WHEN_LEFT_OUT] =
      header;
    const inSide = findStretchOfHeader(firstAdded, added);
    return [{ ...findStretchOfHeader(first, removed), added: side.slice(inSide.from, inSide.until) }];
  });
}

function joinStretchesThatTouch(stretches: readonly StretchOfBase[]): StretchOfBase[] {
  const joined: StretchOfBase[] = [];
  for (const { from, until } of stretches.toSorted((one, other) => one.from - other.from)) {
    const last = joined.at(-1);
    if (last && from <= last.until)
      joined.splice(-1, 1, { from: last.from, until: Math.max(last.until, until) });
    else joined.push({ from, until });
  }
  return joined;
}

function writeStretchAsSideHasIt(base: Lines, { from, until }: StretchOfBase, hunks: readonly HunkOfSide[]) {
  const lines: string[] = [];
  let next = from;
  for (const hunk of hunks) {
    lines.push(...base.slice(next, hunk.from), ...hunk.added);
    next = hunk.until;
  }
  return [...lines, ...base.slice(next, until)];
}

function settleOrStopAtStretch(changes: ChangesOfBothSides, stretch: StretchOfBase): PartOfFile {
  const hunksWithin = (hunks: readonly HunkOfSide[]) =>
    hunks.filter(({ from, until }) => from >= stretch.from && until <= stretch.until);
  const ofTrunk = hunksWithin(changes.trunk);
  const ofStream = hunksWithin(changes.stream);
  const trunk = writeStretchAsSideHasIt(changes.base, stretch, ofTrunk);
  const stream = writeStretchAsSideHasIt(changes.base, stretch, ofStream);
  if (ofTrunk.length === 0) return { kind: "settled", lines: stream };
  if (ofStream.length === 0 || isDeepStrictEqual(trunk, stream)) return { kind: "settled", lines: trunk };
  const base = changes.base.slice(stretch.from, stretch.until);
  return { kind: "stopped", place: { base, trunk, stream } };
}

export function splitFileWhereSidesTouch(changes: ChangesOfBothSides): PartOfFile[] {
  const parts: PartOfFile[] = [];
  let next = 0;
  for (const stretch of joinStretchesThatTouch([...changes.trunk, ...changes.stream])) {
    parts.push({ kind: "settled", lines: changes.base.slice(next, stretch.from) });
    parts.push(settleOrStopAtStretch(changes, stretch));
    next = stretch.until;
  }
  return [...parts, { kind: "settled", lines: changes.base.slice(next) }];
}

function endEveryLine(lines: Lines): string[] {
  return lines.map((line) => (line.endsWith("\n") ? line : `${line}\n`));
}

export function isWhatGitWrote(parts: readonly PartOfFile[], written: Lines): boolean {
  const expected = parts.flatMap((part): readonly (string | MarkOfGit)[] => {
    if (part.kind === "settled") return part.lines;
    const { base, trunk, stream } = part.place;
    const upToBase = [MARK_BEFORE_TRUNK, ...endEveryLine(trunk), MARK_BEFORE_BASE, ...endEveryLine(base)];
    return [...upToBase, MARK_BEFORE_STREAM, ...endEveryLine(stream), MARK_AFTER_STREAM];
  });
  const read = written.map((line, index) => {
    const wanted = expected[index];
    return typeof wanted === "object" && line.startsWith(wanted.mark) ? wanted : line;
  });
  return isDeepStrictEqual(read, expected);
}
