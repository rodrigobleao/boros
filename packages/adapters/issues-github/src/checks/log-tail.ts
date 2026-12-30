import {
  dropPartOfKeyAtStart,
  keepLineOfRefusedLists,
  MAX_PART_OF_KEY_CHARS,
  NO_LISTS_YET,
  readKeptLists,
  replaceLinesThatHoldKeys,
} from "@boros/application";
import { LINES_THAT_TELL_NOTHING } from "../constants.ts";

/** How much of the end of a log is brought back. What a report keeps of it is decided elsewhere. */
export const LOG_TAIL_CHARS = 6_000;

/**
 * What GitHub writes, in a line that says an error, in the log of a job that it ended for running
 * past its own time limit. It lists such a job as cancelled, and the job did judge the work: the
 * work hangs, or is too slow.
 */
export const TIME_LIMIT_WORDS = "exceeded the maximum execution time";

/**
 * The shape of the instant that starts each line of a log of GitHub, which says nothing to whoever
 * reads why it failed: a `d` stands for any digit. After it come digits, colons and dots, then `Z`
 * and a space. One is taken away where a line starts, and after a carriage return or another mark
 * that ends a line of text inside a line of the log.
 */
const STAMP_START = "dddd-dd-ddT";
const DIGIT_IN_STAMP_SHAPE = "d";
const STAMP_RUN = /[\d:.]/;
const ZONE_THAT_ENDS_STAMP = "Z";
const GAP_BEFORE_LINE_TEXT = " ";

/** What starts the colours and styles that programs write for a terminal, and what ends one. A reader of a log needs none. */
const ESCAPE = String.fromCharCode(27);
const STYLE_INTRODUCER_AFTER_ESCAPE = "[";
const STYLE_RUN = /[\d;]/;
const FINAL_BYTE_OF_STYLE = "m";

/** Where a line ends, and what is looked for in what is read: a style, or a mark after which an instant may start. */
const NEXT_PIECE = new RegExp(`[${ESCAPE}\\n\\r\\u2028\\u2029]`, "g");

/** What is counted of a line once it is not that line: past its end, where nothing more matches it. */
const NOT_TOLD = Number.POSITIVE_INFINITY;

type LineBeingMatched = { readonly withReturn: string; matchedChars: number };

/** How GitHub starts a line that says an error. The last one of a log ends the step that failed. */
const ERROR_MARK = "##[error]";

export type LogReading = {
  readonly kind: "read";
  /**
   * What the check printed up to the error that ended it, or all of it when no line says an error,
   * without instants and colours: its last `LOG_TAIL_CHARS` characters. After that line GitHub
   * prints what it tidies up, which is long and says nothing of why the check failed: left in, it
   * would be the end of the log, and the end is what is kept.
   */
  readonly tail: string;
  /** Whether a line that says an error says that the forge ended the job for running past its time limit. */
  readonly ranOutOfTime: boolean;
  /** Whether a line of its own says that the gate it ran could tell nothing. */
  readonly couldTellNothing: boolean;
  readonly refusedLists: string;
};

export type UnreadableLog = { readonly kind: "unreadable"; readonly why: string };

export type LogOfCheck = LogReading | { readonly kind: "absent" } | UnreadableLog;

export function hasLogOfTimeLimit(log: LogOfCheck): boolean {
  return log.kind === "read" && log.ranOutOfTime;
}

const TIME_LIMIT_ERROR_NAME = "TimeoutError";

export function sayWhyLogIsUnreadable(thrown: unknown, unlessOutOfTime: string): UnreadableLog {
  const isOutOfTime = Reflect.get(Object(thrown), "name") === TIME_LIMIT_ERROR_NAME;
  return { kind: "unreadable", why: isOutOfTime ? "the time to read it ran out" : unlessOutOfTime };
}

/** A text that is still being read, cut to its end once it is twice as long as what is kept of it. */
function keepEndOfGrowingText(text: string): string {
  return text.length > 2 * LOG_TAIL_CHARS ? text.slice(-LOG_TAIL_CHARS) : text;
}

function keepEndOfGrowingLines(lines: string): string {
  return lines.length > 2 * LOG_TAIL_CHARS ? replaceLinesThatHoldKeys(lines).slice(-LOG_TAIL_CHARS) : lines;
}

function keepEndOfGrowingLine(line: string): string {
  if (line.length <= 2 * LOG_TAIL_CHARS) return line;
  return dropPartOfKeyAtStart(line.slice(-(LOG_TAIL_CHARS + MAX_PART_OF_KEY_CHARS)));
}

/** Whether a text that an instant may start with is still on the way to one with one more character. */
function stampGoesOn(held: string, next: string): boolean {
  const shape = STAMP_START[held.length];
  if (shape !== undefined) return shape === DIGIT_IN_STAMP_SHAPE ? /\d/.test(next) : next === shape;
  if (held.endsWith(ZONE_THAT_ENDS_STAMP)) return false;
  return STAMP_RUN.test(next) || (next === ZONE_THAT_ENDS_STAMP && held.length > STAMP_START.length);
}

/**
 * Reads a log as it comes, a piece at a time, and keeps only what is needed of it: the end of what
 * was printed, and what each line says while the line is read. However long the log, or one of its
 * lines, what it holds stays a small multiple of `LOG_TAIL_CHARS`.
 */
export class LogCutter {
  /** The end of what was printed so far, and that end as it was after the last line that says an error. */
  private kept = "";
  private lineBeingRead = "";
  private wasStartOfLineCut = false;
  private lists = NO_LISTS_YET;
  private atError: string | undefined;
  private outOfTime = false;
  private blind = false;
  /**
   * Of the line being read: how it starts, how much of it is the start of the line that tells
   * nothing while all of it is, its end that the words of the time limit may be split across, and
   * whether it holds them.
   */
  private start = "";
  private readonly told: LineBeingMatched[] = LINES_THAT_TELL_NOTHING.map((line) => ({
    withReturn: `${line}\r`,
    matchedChars: 0,
  }));
  private window = "";
  private timed = false;
  /** What was read that may start an instant or a style, and is said or dropped once that is known. */
  private stamp: string | undefined = "";
  private style: string | undefined;

  /** How many characters it holds. */
  get held(): number {
    const pending = (this.stamp?.length ?? 0) + (this.style?.length ?? 0);
    const lists = readKeptLists(this.lists).length;
    const line = this.lineBeingRead.length + this.start.length + this.window.length;
    return this.kept.length + lists + line + pending;
  }

  push(text: string): void {
    let at = 0;
    while (at < text.length) {
      if (this.stamp !== undefined) at = this.stampFrom(text, at);
      else if (this.style !== undefined) at = this.styleFrom(text, at);
      else at = this.plainFrom(text, at);
    }
  }

  end(): LogReading {
    // An instant or a style that did not end when the log did is said as it was.
    this.said(this.stamp ?? this.style ?? "");
    this.lineEnd(false);
    const tail = replaceLinesThatHoldKeys(this.atError ?? this.kept).slice(-LOG_TAIL_CHARS);
    const refusedLists = replaceLinesThatHoldKeys(readKeptLists(this.lists));
    return { kind: "read", tail, ranOutOfTime: this.outOfTime, couldTellNothing: this.blind, refusedLists };
  }

  private stampFrom(text: string, position: number): number {
    const held = this.stamp ?? "";
    const next = text.charAt(position);
    if (held.endsWith(ZONE_THAT_ENDS_STAMP) && next === GAP_BEFORE_LINE_TEXT) {
      this.stamp = undefined;
      return position + 1;
    }
    if (stampGoesOn(held, next)) {
      this.stamp = keepEndOfGrowingText(held + next);
      return position + 1;
    }
    this.stamp = undefined;
    this.said(held);
    return position;
  }

  private styleFrom(text: string, position: number): number {
    const held = this.style ?? "";
    const next = text.charAt(position);
    const going = held === ESCAPE ? next === STYLE_INTRODUCER_AFTER_ESCAPE : STYLE_RUN.test(next);
    if (going) this.style = keepEndOfGrowingText(held + next);
    else if (held !== ESCAPE && next === FINAL_BYTE_OF_STYLE) this.style = undefined;
    else {
      this.style = undefined;
      this.said(held);
      return position;
    }
    return position + 1;
  }

  private plainFrom(text: string, position: number): number {
    NEXT_PIECE.lastIndex = position;
    const found = NEXT_PIECE.exec(text);
    if (found === null) {
      this.said(text.slice(position));
      return text.length;
    }
    this.said(text.slice(position, found.index));
    if (found[0] === ESCAPE) this.style = ESCAPE;
    else {
      if (found[0] === "\n") this.lineEnd(true);
      else this.said(found[0]);
      this.stamp = "";
    }
    return found.index + 1;
  }

  /** A piece of a line, without instants and styles, that ends no line. */
  private said(piece: string): void {
    this.start = (this.start + piece).slice(0, ERROR_MARK.length);
    for (const line of this.told) {
      const goesOn = line.withReturn.startsWith(piece, line.matchedChars);
      line.matchedChars = goesOn ? line.matchedChars + piece.length : NOT_TOLD;
    }
    const seen = this.window + piece;
    this.timed = this.timed || seen.includes(TIME_LIMIT_WORDS);
    this.window = seen.slice(-(TIME_LIMIT_WORDS.length - 1));
    const line = this.lineBeingRead + piece;
    this.lineBeingRead = keepEndOfGrowingLine(line);
    this.wasStartOfLineCut = this.wasStartOfLineCut || this.lineBeingRead.length < line.length;
  }

  /** The end of a line: what it said is kept, and the next one starts. The last line of a log ends with no newline. */
  private lineEnd(newline: boolean): void {
    this.kept += this.lineBeingRead;
    this.lists = keepLineOfRefusedLists(this.lists, this.wasStartOfLineCut ? undefined : this.lineBeingRead);
    this.lineBeingRead = "";
    this.wasStartOfLineCut = false;
    if (this.start === ERROR_MARK) {
      this.outOfTime = this.outOfTime || this.timed;
      this.atError = `${this.kept}\n`;
    }
    // A carriage return ends a line only together with the newline after it.
    const told = this.told.some(
      ({ withReturn, matchedChars }) =>
        matchedChars === withReturn.length - "\r".length || (newline && matchedChars === withReturn.length),
    );
    this.blind = this.blind || told;
    if (newline) this.kept = keepEndOfGrowingLines(`${this.kept}\n`);
    this.start = "";
    for (const line of this.told) line.matchedChars = 0;
    this.window = "";
    this.timed = false;
  }
}

/** Reads a log as it comes, as text of UTF-8 that a character may be split across two pieces of. */
export async function readLog(body: ReadableStream<Uint8Array> | null): Promise<LogReading | UnreadableLog> {
  const cutter = new LogCutter();
  const decoder = new TextDecoder();
  const reader = body?.getReader();
  try {
    for (;;) {
      const read = await reader?.read();
      if (read === undefined || read.done) break;
      cutter.push(decoder.decode(read.value, { stream: true }));
    }
  } catch (thrown) {
    return sayWhyLogIsUnreadable(thrown, "its download broke off in the middle");
  }
  cutter.push(decoder.decode());
  return cutter.end();
}
