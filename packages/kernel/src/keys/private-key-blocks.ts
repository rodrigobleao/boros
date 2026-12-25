import { isMadeUpValue } from "./find-keys.ts";
import { PATTERN_OF_KEY_KIND } from "./formats.ts";

export type SpanOfText = Readonly<{ start: number; end: number }>;

type PieceOfLine = Readonly<{ start: number; end: number; raw: string; contentEnd: number; content: string }>;

type LinesOfText = Readonly<{ before: readonly PieceOfLine[]; last: PieceOfLine }>;

type KindOfPiece = "body" | "header" | "empty" | "other";

const FIRST_LINE_START = "-----BEGIN ";
const END_LINE_OF_BLOCK = /-----END (?:[A-Z0-9]+ )*PRIVATE KEY-----/;
const END_LINES_OF_BLOCKS = new RegExp(END_LINE_OF_BLOCK.source, "g");
const BREAK_OF_LINE = /\r?\n|\\r\\n|\\n/g;
const ONE_BREAK_OF_LINE = new RegExp(BREAK_OF_LINE.source);
const MARKS_BEFORE_CONTENT = /^[\s"'`+>#*/,-]+/;
const MARKS_AFTER_CONTENT = /[\s"'`,;\\]+$/;
const BODY_CONTENT = /^[A-Za-z0-9+/=\\]+$/;
const HEADER_CONTENT = /^(?:Proc-Type: \d+,[A-Z]+|DEK-Info: [A-Z0-9-]+(?:,[0-9A-Fa-f]+)?)$/;
const NOT_ONLY_LETTERS = /[^A-Za-z]/;
const MIN_FULL_BODY_LINE_CHARS = 40;

function pieceOfLine(text: string, start: number, end: number): PieceOfLine {
  const raw = text.slice(start, end);
  const unled = raw.replace(MARKS_BEFORE_CONTENT, "");
  const content = unled.replace(MARKS_AFTER_CONTENT, "");
  return { start, end, raw, contentEnd: start + raw.length - unled.length + content.length, content };
}

function linesOfText(text: string, from: number): LinesOfText {
  const before: PieceOfLine[] = [];
  let start = from;
  for (const found of text.slice(from).matchAll(BREAK_OF_LINE)) {
    before.push(pieceOfLine(text, start, from + found.index));
    start = from + found.index + found[0].length;
  }
  return { before, last: pieceOfLine(text, start, text.length) };
}

function piecesOfLines(text: string, from: number): PieceOfLine[] {
  const { before, last } = linesOfText(text, from);
  return [...before, last];
}

function kindOfPiece(piece: PieceOfLine): KindOfPiece {
  if (piece.content === "") return "empty";
  if (BODY_CONTENT.test(piece.content)) return "body";
  return HEADER_CONTENT.test(piece.content) ? "header" : "other";
}

function hasLengthOfBodyLine(piece: PieceOfLine): boolean {
  return piece.content.length >= MIN_FULL_BODY_LINE_CHARS;
}

function endOfEndLineIn(piece: PieceOfLine): number | undefined {
  const found = END_LINE_OF_BLOCK.exec(piece.raw);
  if (!found) return undefined;
  const before = pieceOfLine(piece.raw, 0, found.index);
  return kindOfPiece(before) === "other" ? undefined : piece.start + found.index + found[0].length;
}

function endOfClosedBlock(text: string, firstLineEnd: number): number | undefined {
  for (const piece of piecesOfLines(text, firstLineEnd)) {
    const closed = endOfEndLineIn(piece);
    if (closed !== undefined) return closed;
    if (kindOfPiece(piece) === "other") return undefined;
  }
  return undefined;
}

function isFullBodyLine(piece: PieceOfLine, isLastOfText: boolean, hasBodyBefore: boolean): boolean {
  if (hasLengthOfBodyLine(piece)) return true;
  return isLastOfText && (hasBodyBefore || NOT_ONLY_LETTERS.test(piece.content));
}

function endOfLinesOfBody(text: string, firstLineEnd: number, start: number): number {
  let end = firstLineEnd;
  let sawHeader = false;
  let sawBody = false;
  for (const piece of piecesOfLines(text, start)) {
    const kind = kindOfPiece(piece);
    if (kind === "header" && !sawBody) {
      sawHeader = true;
      end = piece.contentEnd;
    } else if (kind === "body" && isFullBodyLine(piece, piece.end === text.length, sawBody || sawHeader)) {
      sawBody = true;
      end = piece.contentEnd;
    } else if (kind !== "empty" || !sawHeader || sawBody) return end;
  }
  return end;
}

function endOfBlockAfterFirstLine(text: string, firstLineEnd: number): number {
  const closed = endOfClosedBlock(text, firstLineEnd);
  if (closed !== undefined) return closed;
  const found = ONE_BREAK_OF_LINE.exec(text.slice(firstLineEnd));
  if (!found || pieceOfLine(text, firstLineEnd, firstLineEnd + found.index).content !== "")
    return firstLineEnd;
  return endOfLinesOfBody(text, firstLineEnd, firstLineEnd + found.index + found[0].length);
}

function startOfBodyBeforeEndLine(text: string, endLineStart: number): number | undefined {
  const { before, last } = linesOfText(text.slice(0, endLineStart), 0);
  if (last.content !== "") return undefined;
  let start: number | undefined;
  let sawFullLine = false;
  for (const [distance, piece] of [...before].reverse().entries()) {
    const isFull = hasLengthOfBodyLine(piece);
    const isTaken = kindOfPiece(piece) === "body" && (distance === 0 || piece.start === 0 || isFull);
    if (!isTaken) return piece.raw.includes(FIRST_LINE_START) || !sawFullLine ? undefined : start;
    start = piece.start;
    sawFullLine = sawFullLine || isFull;
  }
  return start;
}

function blocksFromFirstLines(text: string): SpanOfText[] {
  return [...text.matchAll(PATTERN_OF_KEY_KIND["private key block"])]
    .filter((match) => !isMadeUpValue(match[0]))
    .map((match) => ({
      start: match.index,
      end: endOfBlockAfterFirstLine(text, match.index + match[0].length),
    }));
}

function blocksWithoutFirstLines(text: string, closed: readonly SpanOfText[]): SpanOfText[] {
  return [...text.matchAll(END_LINES_OF_BLOCKS)].flatMap((match): SpanOfText[] => {
    const end = match.index + match[0].length;
    const isClosedAlready = closed.some((span) => span.end === end);
    if (isClosedAlready || isMadeUpValue(match[0])) return [];
    const start = startOfBodyBeforeEndLine(text, match.index);
    return start === undefined ? [] : [{ start, end }];
  });
}

export function spansOfPrivateKeyBlocks(text: string): SpanOfText[] {
  const fromFirstLines = blocksFromFirstLines(text);
  const withoutFirstLines = blocksWithoutFirstLines(text, fromFirstLines);
  return [...fromFirstLines, ...withoutFirstLines].sort((one, other) => one.start - other.start);
}
