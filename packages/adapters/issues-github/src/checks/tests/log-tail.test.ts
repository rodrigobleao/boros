import * as fc from "fast-check";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  COULD_NOT_TELL_LINE,
  IMAGE_NOT_PULLED_LINE,
  SCANNER_IMAGE_NOT_PULLED_LINE,
} from "../../constants.ts";
import { cut, ESC, encoded, everyBytes, streamed, wholly } from "../../testing/log-reading.ts";
import { LOG_TAIL_CHARS } from "../log-tail.ts";

afterEach(() => vi.unstubAllGlobals());

const TIME_LIMIT =
  "##[error]The job running on runner A has exceeded the maximum execution time of 360 minutes.";

/** Pieces of which a log of GitHub is made: instants, whole or not, styles, whole or not, marks and words. */
const PIECE = fc.constantFrom(
  "2026-12-22T10:00:00.1234567Z ",
  "2026-12-22T10:00:00Z",
  "2026-12-22TZ ",
  "2026-1",
  "1999-01-01T1:2.3Z ",
  `${ESC}[31m`,
  `${ESC}[1;39m`,
  `${ESC}[m`,
  `${ESC}[3`,
  `${ESC}${ESC}[0m`,
  ESC,
  `${ESC}m`,
  "##[error]",
  "##[error]Process completed with exit code 1.",
  TIME_LIMIT,
  "exceeded the maximum",
  " execution time",
  COULD_NOT_TELL_LINE,
  IMAGE_NOT_PULLED_LINE,
  IMAGE_NOT_PULLED_LINE.slice(0, 30),
  SCANNER_IMAGE_NOT_PULLED_LINE,
  "\n",
  "\r\n",
  "\r",
  "\u2028",
  "é",
  "😀",
  "€uro",
  "Post job cleanup.",
  " ",
  "x",
  "42",
);
const LOGS = fc.array(PIECE, { maxLength: 60 }).map((pieces) => pieces.join(""));

describe("the log of a check, read as it comes", () => {
  it("says what reading it whole says, wherever its pieces are cut", async () => {
    await fc.assert(
      fc.asyncProperty(LOGS, fc.array(fc.nat(), { maxLength: 12 }), async (log, places) => {
        expect(await streamed(cut(encoded(log), places))).toEqual(wholly(log));
      }),
    );
  });

  it("says what reading it whole says of a long log that comes in many pieces and repeats itself", async () => {
    await fc.assert(
      fc.asyncProperty(LOGS, fc.integer({ min: 1, max: 400 }), async (log, times) => {
        const long = log.repeat(times);
        expect(await streamed(everyBytes(long, 997))).toEqual(wholly(long));
      }),
      { numRuns: 30 },
    );
  });

  it("keeps what came up to its last error, far from its end, and not the long tidy-up after", async () => {
    const before = Array.from({ length: 2_000 }, (_, line) => `2026-12-22T10:00:00.0000000Z step ${line}`);
    const after = Array.from({ length: 5_000 }, (_, line) => `2026-12-22T10:01:00.0000000Z tidy ${line}`);
    const log = [...before, `2026-12-22T10:00:59.0000000Z ${TIME_LIMIT}`, ...after, ""].join("\n");
    const read = await streamed(everyBytes(log, 1_024));

    expect(read).toEqual(wholly(log));
    expect(read.tail).toHaveLength(LOG_TAIL_CHARS);
    expect(read.tail.endsWith(`step 1999\n${TIME_LIMIT}\n`)).toBe(true);
    expect(read.ranOutOfTime).toBe(true);
  });

  it("keeps the end of a line far longer than what is kept", async () => {
    const line = Array.from({ length: 30_000 }, (_, index) => `${index % 10}${ESC}[3${index % 7}m`).join("");
    const log = `2026-12-22T10:00:00.0000000Z ##[error]${line}\n${COULD_NOT_TELL_LINE}\r\ncleanup`;
    const read = await streamed(everyBytes(log, 4_096));

    expect(read).toEqual(wholly(log));
    expect(read.couldTellNothing).toBe(true);
  });

  it("reads a character whose bytes are split between two pieces", async () => {
    const log = `${"a".repeat(LOG_TAIL_CHARS)}\n##[error]prix: 3 €\n😀 ${COULD_NOT_TELL_LINE}\n`;
    const bytes = encoded(log);
    const euro = bytes.length - encoded(`€\n😀 ${COULD_NOT_TELL_LINE}\n`).length;
    const read = await streamed(cut(bytes, [euro + 1, euro + 2, euro + 5]));

    expect(read).toEqual(wholly(log));
    expect(read.tail.endsWith("prix: 3 €\n")).toBe(true);
  });

  it("says that the last character was cut short, as reading it whole does", async () => {
    const bytes = encoded("##[error]3 €");
    expect(await streamed([bytes.slice(0, -1)])).toEqual(wholly("##[error]3 \uFFFD"));
  });

  it("says what reading it whole says of an instant and a style that never end, and are long", async () => {
    const digits = "0123456789".repeat(3_000);
    for (const log of [
      `x\n2026-12-22T${digits}`,
      `x\n2026-12-22T${digits}Z\n${COULD_NOT_TELL_LINE}`,
      `x\n2026-12-22T${digits}Z `,
      `##[error]${ESC}[${digits};`,
      `x${ESC}[${digits}m##[error]a`,
      `${ESC}[${digits}${ESC}[0m${ESC}`,
    ]) {
      expect(await streamed(everyBytes(log, 1_000))).toEqual(wholly(log));
    }
  });

  it("says what reading it whole says of logs that end or turn where a line or a piece of what is kept does", async () => {
    for (const log of [
      `${COULD_NOT_TELL_LINE}\rx\n`,
      `${COULD_NOT_TELL_LINE}\r`,
      `${TIME_LIMIT}\n##[error]Process completed with exit code 1.\n`,
      "step: exceeded the maximum execution time\n##[error]Process completed with exit code 1.\n",
      `##[error]exceeded the maximum execution tim${ESC}[0me\n`,
      "x".repeat(2 * LOG_TAIL_CHARS + 1),
      `2026-12-22T${"1".repeat(2 * LOG_TAIL_CHARS - 10)}`,
      `${ESC}[${"1".repeat(2 * LOG_TAIL_CHARS - 1)}`,
      "2026-12-22T1Z1Z x\n",
      "2026-12-22T1ZZ x\n",
      "2026-12-22T1Zx\n",
      `2026-12-22T1x\n${COULD_NOT_TELL_LINE}\n`,
      "2026-12-22T1xZ y\n",
      `x${ESC}[0m${COULD_NOT_TELL_LINE}\n`,
      `${"x".repeat(COULD_NOT_TELL_LINE.length)}\n`,
      `${"x".repeat(COULD_NOT_TELL_LINE.length + 1)}\n`,
      `${IMAGE_NOT_PULLED_LINE}\r`,
      `${IMAGE_NOT_PULLED_LINE}\rx\n`,
      `${IMAGE_NOT_PULLED_LINE}.\n`,
      `${"x".repeat(IMAGE_NOT_PULLED_LINE.length)}\n`,
      `${"x".repeat(IMAGE_NOT_PULLED_LINE.length + 1)}\n`,
      `${"x".repeat(IMAGE_NOT_PULLED_LINE.length + 2)}\n`,
      `${COULD_NOT_TELL_LINE}${IMAGE_NOT_PULLED_LINE}\n`,
      `${"x".repeat(SCANNER_IMAGE_NOT_PULLED_LINE.length + 1)}\n`,
      `${SCANNER_IMAGE_NOT_PULLED_LINE}.\n`,
    ]) {
      expect(await streamed([encoded(log)])).toEqual(wholly(log));
    }
  });

  it("tells that a job ran out of time wherever the pieces of its line are cut", async () => {
    const log = `2026-12-22T10:00:00.0000000Z ${TIME_LIMIT}\nPost job cleanup.\n`;
    const bytes = encoded(log);
    for (let at = 0; at <= bytes.length; at++) {
      expect(await streamed(cut(bytes, [at]))).toMatchObject({ ranOutOfTime: true });
    }
  });

  it("tells that a check could tell nothing by any of its lines of their own, and by no other", async () => {
    for (const log of [
      `${COULD_NOT_TELL_LINE}\n`,
      `${IMAGE_NOT_PULLED_LINE}\r\n`,
      IMAGE_NOT_PULLED_LINE,
      `${SCANNER_IMAGE_NOT_PULLED_LINE}\n`,
    ]) {
      expect(await streamed(everyBytes(log, 7))).toMatchObject({ couldTellNothing: true });
    }
    for (const log of [
      `${IMAGE_NOT_PULLED_LINE.slice(0, -1)}\n`,
      `x${IMAGE_NOT_PULLED_LINE}\n`,
      `${SCANNER_IMAGE_NOT_PULLED_LINE.slice(0, -1)}\n`,
      "x\n",
    ]) {
      expect(await streamed(everyBytes(log, 7))).toMatchObject({ couldTellNothing: false });
    }
  });
});
