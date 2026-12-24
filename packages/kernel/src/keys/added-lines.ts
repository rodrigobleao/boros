export type AddedLine = Readonly<{ path: string; line: number; text: string }>;

const LINES_OF_HUNK_WITHOUT_COUNT = 1;
const OCTAL_ESCAPE_DIGITS = 3;
const OCTAL_RADIX = 8;
const HEX_RADIX = 16;
const HEX_DIGITS_OF_BYTE = 2;
const NEW_PATH_HEADER = "+++ ";
const NEW_SIDE_PREFIX = "b/";
const QUOTE = '"';
const TAB_AFTER_PATH_WITH_SPACE = /\t$/;
const HUNK_HEADER = /^@@ -\d+(?:,\d+)? \+(?<newStart>\d+)(?:,(?<newCount>\d+))? @@/;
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

type HunkReading = { nextNewLine: number; newLinesLeft: number };

type PatchReading = { readonly added: AddedLine[]; path: string; hunk?: HunkReading };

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

function pathAfterChange(header: string): string {
  const named = header.replace(TAB_AFTER_PATH_WITH_SPACE, "");
  const written = named.startsWith(QUOTE) ? unquoteGitPath(named) : named;
  return written.startsWith(NEW_SIDE_PREFIX) ? written.slice(NEW_SIDE_PREFIX.length) : written;
}

function readLineOfHunk(reading: PatchReading, hunk: HunkReading, patchLine: string): void {
  const isAdded = patchLine.startsWith("+");
  if (isAdded) reading.added.push({ path: reading.path, line: hunk.nextNewLine, text: patchLine.slice(1) });
  if (isAdded || !(patchLine.startsWith("-") || patchLine.startsWith("\\"))) {
    hunk.nextNewLine += 1;
    hunk.newLinesLeft -= 1;
  }
}

function readHeaderLine(reading: PatchReading, patchLine: string): void {
  if (patchLine.startsWith(NEW_PATH_HEADER))
    reading.path = pathAfterChange(patchLine.slice(NEW_PATH_HEADER.length));
  const header = HUNK_HEADER.exec(patchLine)?.groups;
  if (header === undefined) return;
  const { newStart, newCount } = header;
  reading.hunk = {
    nextNewLine: Number(newStart),
    newLinesLeft: newCount === undefined ? LINES_OF_HUNK_WITHOUT_COUNT : Number(newCount),
  };
}

export function addedLinesOfPatch(patch: string): AddedLine[] {
  const reading: PatchReading = { added: [], path: "" };
  for (const patchLine of patch.split("\n")) {
    const hunk = reading.hunk;
    if (hunk !== undefined && hunk.newLinesLeft > 0) readLineOfHunk(reading, hunk, patchLine);
    else readHeaderLine(reading, patchLine);
  }
  return reading.added;
}
