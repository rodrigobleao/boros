import { describe, expect, it } from "vitest";
import { ESC, wholly } from "../../testing/log-reading.ts";
import { LOG_TAIL_CHARS, LogCutter } from "../log-tail.ts";

describe("what is held of a log while it is read", () => {
  it.each([
    [
      "a line being read: all of it, how it starts, and the end of it that the words are looked for in",
      "a".repeat(100),
      100 + 9 + 34,
    ],
    ["a line that ended: the line and its newline, and nothing of the line", "abc\n", 4],
    ["the start of an instant, besides what came before it", "x\n2026-12", 2 + 7],
    ["the start of a style, besides the line it is in", `a${ESC}[12`, 3 + 4],
    [
      "a line twice as long as what is kept, which is not cut yet",
      "a".repeat(2 * LOG_TAIL_CHARS),
      2 * LOG_TAIL_CHARS + 9 + 34,
    ],
    [
      "a line one character longer, cut to what is kept",
      "a".repeat(2 * LOG_TAIL_CHARS + 1),
      LOG_TAIL_CHARS + 9 + 34,
    ],
    [
      "lines twice as long as what is kept, which are not cut yet",
      `${"a".repeat(LOG_TAIL_CHARS - 1)}\n`.repeat(2),
      2 * LOG_TAIL_CHARS,
    ],
    [
      "lines one character longer, cut to what is kept",
      `\n${`${"a".repeat(LOG_TAIL_CHARS - 1)}\n`.repeat(2)}`,
      LOG_TAIL_CHARS,
    ],
    [
      "an instant that never ends, twice as long as what is kept",
      `2026-12-22T${"1".repeat(2 * LOG_TAIL_CHARS - 11)}`,
      2 * LOG_TAIL_CHARS,
    ],
    [
      "an instant that never ends, one character longer",
      `2026-12-22T${"1".repeat(2 * LOG_TAIL_CHARS - 10)}`,
      LOG_TAIL_CHARS,
    ],
    [
      "a style that never ends, twice as long as what is kept",
      `${ESC}[${"1".repeat(2 * LOG_TAIL_CHARS - 2)}`,
      2 * LOG_TAIL_CHARS,
    ],
    [
      "a style that never ends, one character longer",
      `${ESC}[${"1".repeat(2 * LOG_TAIL_CHARS - 1)}`,
      LOG_TAIL_CHARS,
    ],
  ])("is, for %s, all it holds", (_what, read, chars) => {
    const cutter = new LogCutter();
    cutter.push(read);
    expect(cutter.held).toBe(chars);
  });

  it("stays a small multiple of what is kept, however long the log or one line of it", () => {
    for (const [start, run] of [
      ["", "a line that does not end "],
      ["2026-12-22T", "0123456789"],
      [`${ESC}[`, "1;2;3"],
    ] as const) {
      const cutter = new LogCutter();
      cutter.push(start);
      let most = 0;
      for (let piece = 0; piece < 5_000; piece++) {
        cutter.push(run);
        most = Math.max(most, cutter.held);
      }
      expect(most).toBeLessThanOrEqual(3 * LOG_TAIL_CHARS);
      // What is held is what is read, up to the bound: a cutter that held nothing would say nothing.
      expect(cutter.held).toBeGreaterThanOrEqual(LOG_TAIL_CHARS);
      const all = `${start}${run.repeat(5_000)}`;
      expect(cutter.end()).toEqual(wholly(all));
    }
  });
});
