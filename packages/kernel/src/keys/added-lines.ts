export type AddedLine = Readonly<{ path: string; line: number; text: string }>;

export type HunkOfFile = Readonly<{ newStart: number; newCount: number; rows: readonly string[] }>;

export type PatchByFile = Readonly<{
  addedLines: readonly AddedLine[];
  removedCountByOldPath: ReadonlyMap<string, number>;
  hunksByNewPath: ReadonlyMap<string, readonly HunkOfFile[]>;
}>;

export const PATH_OF_UNNAMED_FILE = "";

const LINES_OF_HUNK_WITHOUT_COUNT = 1;
const OCTAL_ESCAPE_DIGITS = 3;
const OCTAL_RADIX = 8;
const HEX_RADIX = 16;
const HEX_DIGITS_OF_BYTE = 2;
const START_OF_FILE_HEADER = "diff --git ";
const OLD_PATH_HEADER = "--- ";
const OLD_SIDE_PREFIX = "a/";
const NEW_PATH_HEADER = "+++ ";
const NEW_SIDE_PREFIX = "b/";
const QUOTE = '"';
const TAB_AND_ALL_AFTER_PATH = /\t.*/s;
const HUNK_HEADER = /^@@ -\d+(?:,(?<oldCount>\d+))? \+(?<newStart>\d+)(?:,(?<newCount>\d+))? @@/;
const PIECE_OF_QUOTED_PATH = /\\([0-7]{3}|.)|[^\\]+/gs;

const BYTE_OF_ESCAPE_LETTER: Readonly<Record<string, number>> = {
  a: 0x07,
  b: 0x08,
  t: 0x09,
  n: 0x0a,
  v: 0x0b,
  f: 0x0c,
  r: 0x0d,
};

type HunkReading = {
  readonly rows: string[];
  nextNewLine: number;
  oldLinesLeft: number;
  newLinesLeft: number;
};

type PatchReading = {
  readonly addedLines: AddedLine[];
  readonly removedCountByOldPath: Map<string, number>;
  readonly hunksByNewPath: Map<string, HunkOfFile[]>;
  oldPath: string | undefined;
  newPath: string | undefined;
  hunk?: HunkReading;
};

function byteOfEscape(escaped: string): number {
  if (escaped.length === OCTAL_ESCAPE_DIGITS) return Number.parseInt(escaped, OCTAL_RADIX);
  return BYTE_OF_ESCAPE_LETTER[escaped] ?? escaped.charCodeAt(0);
}

function percentEncodedByte(byte: number): string {
  return `%${byte.toString(HEX_RADIX).padStart(HEX_DIGITS_OF_BYTE, "0")}`;
}

function unquoteGitPath(quoted: string): string {
  try {
    const pieces = [...quoted.slice(QUOTE.length, -QUOTE.length).matchAll(PIECE_OF_QUOTED_PATH)];
    return decodeURIComponent(
      pieces
        .map(([piece, escaped]) =>
          escaped === undefined ? encodeURIComponent(piece) : percentEncodedByte(byteOfEscape(escaped)),
        )
        .join(""),
    );
  } catch {
    return quoted;
  }
}

function pathNamedByHeader(patchLine: string, header: string, sidePrefix: string): string {
  const named = patchLine.slice(header.length).replace(TAB_AND_ALL_AFTER_PATH, "");
  const written = named.startsWith(QUOTE) ? unquoteGitPath(named) : named;
  return written.startsWith(sidePrefix) ? written.slice(sidePrefix.length) : written;
}

function countRemovedLine({ oldPath, newPath, removedCountByOldPath }: PatchReading): void {
  if (oldPath === undefined || newPath === undefined) return;
  removedCountByOldPath.set(oldPath, (removedCountByOldPath.get(oldPath) ?? 0) + 1);
}

function readLineOfHunk(reading: PatchReading, hunk: HunkReading, patchLine: string): void {
  if (patchLine.startsWith("\\")) return;
  hunk.rows.push(patchLine);
  if (patchLine.startsWith("-")) {
    countRemovedLine(reading);
    hunk.oldLinesLeft -= 1;
    return;
  }
  if (patchLine.startsWith("+")) {
    const path = reading.newPath ?? PATH_OF_UNNAMED_FILE;
    reading.addedLines.push({ path, line: hunk.nextNewLine, text: patchLine.slice(1) });
  } else hunk.oldLinesLeft -= 1;
  hunk.nextNewLine += 1;
  hunk.newLinesLeft -= 1;
}

function readPathHeader(reading: PatchReading, patchLine: string): void {
  if (patchLine.startsWith(START_OF_FILE_HEADER)) {
    reading.oldPath = undefined;
    reading.newPath = undefined;
  }
  if (patchLine.startsWith(OLD_PATH_HEADER))
    reading.oldPath = pathNamedByHeader(patchLine, OLD_PATH_HEADER, OLD_SIDE_PREFIX);
  if (patchLine.startsWith(NEW_PATH_HEADER))
    reading.newPath = pathNamedByHeader(patchLine, NEW_PATH_HEADER, NEW_SIDE_PREFIX);
}

function readHunkHeader(reading: PatchReading, patchLine: string): void {
  const header = HUNK_HEADER.exec(patchLine)?.groups;
  if (header === undefined) return;
  const newStart = Number(header["newStart"]);
  const newCount = Number(header["newCount"] ?? LINES_OF_HUNK_WITHOUT_COUNT);
  const oldLinesLeft = Number(header["oldCount"] ?? LINES_OF_HUNK_WITHOUT_COUNT);
  const rows: string[] = [];
  reading.hunk = { rows, nextNewLine: newStart, oldLinesLeft, newLinesLeft: newCount };
  if (reading.newPath === undefined) return;
  const hunksBefore = reading.hunksByNewPath.get(reading.newPath) ?? [];
  reading.hunksByNewPath.set(reading.newPath, [...hunksBefore, { newStart, newCount, rows }]);
}

export function readPatchByFile(patch: string): PatchByFile {
  const reading: PatchReading = {
    addedLines: [],
    removedCountByOldPath: new Map(),
    hunksByNewPath: new Map(),
    oldPath: undefined,
    newPath: undefined,
  };
  for (const patchLine of patch.split("\n")) {
    const hunk = reading.hunk;
    if (hunk !== undefined && (hunk.oldLinesLeft > 0 || hunk.newLinesLeft > 0)) {
      readLineOfHunk(reading, hunk, patchLine);
    } else {
      readPathHeader(reading, patchLine);
      readHunkHeader(reading, patchLine);
    }
  }
  const { addedLines, removedCountByOldPath, hunksByNewPath } = reading;
  return { addedLines, removedCountByOldPath, hunksByNewPath };
}

export function addedLinesOfPatch(patch: string): AddedLine[] {
  return [...readPatchByFile(patch).addedLines];
}
