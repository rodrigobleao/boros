import { MARK_OF_PRINTED_KEY, PRINTED_KEY } from "@boros/application/testing";
import { describe, expect, it } from "vitest";
import { ESC, everyBytes, streamed } from "../../testing/log-reading.ts";
import { LOG_TAIL_CHARS, LogCutter } from "../log-tail.ts";

const OPENING = "The mutation gate refused these lines of the change:";
const LONG_OUTPUT = "tidy up\n".repeat(LOG_TAIL_CHARS);

const readLists = async (log: string) => (await streamed(everyBytes(log, 997))).refusedLists;

describe("the refused lines that a log lists", () => {
  it("are read also far before the end that is kept of it, without instants and colours", async () => {
    const list = `2026-12-22T10:00:00.1Z ${ESC}[31m${OPENING}${ESC}[0m\r\nsrc/a.ts:1 one\n\n`;
    const read = await streamed(everyBytes(`${list}${LONG_OUTPUT}${OPENING}\nsrc/b.ts:2 two`, 997));
    expect(read.refusedLists).toBe(`${OPENING}\nsrc/a.ts:1 one\n\n${OPENING}\nsrc/b.ts:2 two\n`);
    expect(read.tail).not.toContain("src/a.ts");
  });

  it("are lost when one of them is too long for its start to be kept", async () => {
    const long = `src/b.ts:2 ${"w".repeat(2 * LOG_TAIL_CHARS + 3_000)}`;
    expect(await readLists(`${OPENING}\nsrc/a.ts:1 one\n${long}\n${OPENING}\nsrc/c.ts:3 three`)).toBe("");
    expect(await readLists(`${long}\n${OPENING}\nsrc/c.ts:3 three`)).toBe(`${OPENING}\nsrc/c.ts:3 three\n`);
  });

  it("hold no key that a program printed", async () => {
    expect(await readLists(`${OPENING}\nsrc/a.ts:1 ${PRINTED_KEY}`)).toBe(
      `${OPENING}\n${MARK_OF_PRINTED_KEY}\n`,
    );
  });

  it("are counted in what is held of the log", () => {
    const cutter = new LogCutter();
    cutter.push(`${OPENING}\n`);
    expect(cutter.held).toBe(2 * `${OPENING}\n`.length);
  });
});
