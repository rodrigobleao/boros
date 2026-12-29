import { MAX_PART_OF_KEY_CHARS } from "@boros/application";
import {
  holdsPartOfPrintedKey,
  MARK_OF_PRINTED_KEY,
  PRINTED_KEY,
  TEXT_WITH_KEY,
  TEXT_WITH_MARK,
  writeTextsWithKeyAtCut,
} from "@boros/application/testing";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ESC, encoded, everyBytes, streamed } from "../../testing/log-reading.ts";
import { LOG_TAIL_CHARS } from "../log-tail.ts";

afterEach(() => vi.unstubAllGlobals());

const PIECE_BYTES = 700;
const LINE_IS_CUT_AFTER_CHARS = 2 * LOG_TAIL_CHARS;
const KEPT_OF_LONG_LINE_CHARS = LOG_TAIL_CHARS + MAX_PART_OF_KEY_CHARS;

async function readTail(log: string): Promise<string> {
  return (await streamed(everyBytes(log, PIECE_BYTES))).tail;
}

describe("the end of a log that holds a key", () => {
  it("has a mark in place of the line that holds it, with or without a newline after it", async () => {
    expect(await readTail(TEXT_WITH_KEY)).toBe(TEXT_WITH_MARK);
    expect(await readTail(`${TEXT_WITH_KEY}\n${PRINTED_KEY}`)).toBe(
      `${TEXT_WITH_MARK}\n${MARK_OF_PRINTED_KEY}`,
    );
    expect(await readTail(`first\n${ESC}[31m${PRINTED_KEY}${ESC}[0m\n##[error]it failed\nafter\n`)).toBe(
      `first\n${MARK_OF_PRINTED_KEY}\n##[error]it failed\n`,
    );
  });

  it("holds no part of a key that is where it is cut", async () => {
    for (const log of writeTextsWithKeyAtCut(LOG_TAIL_CHARS)) {
      const tail = await readTail(log);
      expect(tail).toContain(MARK_OF_PRINTED_KEY);
      expect(holdsPartOfPrintedKey(tail)).toBe(false);
    }
  });

  it("holds no part of a key that is where the lines are cut while they are read", async () => {
    for (const partChars of [1, 9, 20, PRINTED_KEY.length - 1]) {
      const after = ".".repeat(LOG_TAIL_CHARS - partChars - 1);
      const before = ".".repeat(LINE_IS_CUT_AFTER_CHARS - LOG_TAIL_CHARS);
      const tail = await readTail(`${before}\n${PRINTED_KEY}\n${after}`);
      expect(tail).toBe(`${before}\n${MARK_OF_PRINTED_KEY}\n${after}`.slice(-LOG_TAIL_CHARS));
    }
  });

  it("has the mark also when a long log goes on after the last error", async () => {
    const failed = `${PRINTED_KEY}\n##[error]it failed\n`;
    const tail = await readTail(`${failed}${"tidy up\n".repeat(LOG_TAIL_CHARS)}`);
    expect(tail).toBe(`${MARK_OF_PRINTED_KEY}\n##[error]it failed\n`);
  });

  it("holds no part of a key that is where a line without end is cut while it is read", async () => {
    for (const partChars of [1, 9, 20, PRINTED_KEY.length - 1]) {
      const afterKey = ` ${".".repeat(KEPT_OF_LONG_LINE_CHARS - partChars - 1)}`;
      const start = ".".repeat(LINE_IS_CUT_AFTER_CHARS - PRINTED_KEY.length - afterKey.length);
      const { tail } = await streamed([encoded(`${start} `), encoded(`${PRINTED_KEY}${afterKey}`)]);
      expect(tail).toBe(".".repeat(LOG_TAIL_CHARS));
      const { tail: tailOfKeys } = await streamed([
        encoded(`${start} `),
        encoded(`${PRINTED_KEY}${afterKey}`),
        encoded(` ${PRINTED_KEY}\nlast`),
      ]);
      expect(tailOfKeys).toBe(`${MARK_OF_PRINTED_KEY}\nlast`);
    }
  });
});
