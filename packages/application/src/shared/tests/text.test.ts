import { describe, expect, it } from "vitest";
import {
  durationShown,
  keepFirstTextsThatFit,
  keepVisibleTextOfEveryLine,
  splitIntoVisibleLines,
  withoutTerminalSequences,
} from "../text.ts";

describe("the first texts that fit in a room", () => {
  it("are all of them when they fill it to the last character, with what is put between them", () => {
    expect(keepFirstTextsThatFit(["abc", "def", "gh"], ", ", 12)).toEqual(["abc", "def", "gh"]);
    expect(keepFirstTextsThatFit(["abc", "def", "gh"], ", ", 11)).toEqual(["abc", "def"]);
  });

  it("end at the first one that does not fit, though a later one would", () => {
    expect(keepFirstTextsThatFit(["a", "long", "b"], "", 3)).toEqual(["a"]);
    expect(keepFirstTextsThatFit(["long", "b"], "", 3)).toEqual([]);
  });

  it("are none of none", () => {
    expect(keepFirstTextsThatFit([], ", ", 0)).toEqual([]);
  });
});

describe("how long something took, as a person reads it", () => {
  it.each([
    [400, "0s"],
    [59_499, "59s"],
    [59_500, "1m 0s"],
    [61_000, "1m 1s"],
    [3_422_250, "57m 2s"],
  ])("is in whole seconds, and in minutes from the first one on: %i ms", (ms, shown) => {
    expect(durationShown(ms)).toBe(shown);
  });
});

const ESC = "\u001b";

describe("a text that was printed, as text that only shows", () => {
  it.each([
    { sent: "a colour", printed: `a${ESC}[31mb` },
    { sent: "a colour of several numbers", printed: `a${ESC}[1;38:5:9mb` },
    { sent: "a private mode", printed: `a${ESC}[?25lb` },
    { sent: "a shape of the cursor, with a space inside", printed: `a${ESC}[4 qb` },
    { sent: "a move that ends with a mark", printed: `a${ESC}[2~b` },
    { sent: "a move that ends with an at sign", printed: `a${ESC}[3@b` },
    { sent: "a title that ends with a bell", printed: `a${ESC}]0;owned\u0007b` },
    { sent: "a link that ends with its own mark", printed: `a${ESC}]8;;https://x.test${ESC}\\b` },
    { sent: "two sequences in a row", printed: `a${ESC}[1m${ESC}[31mb` },
    { sent: "a bell and a mark that turns the line around", printed: "a\u0007\u202eb" },
    { sent: "a control of one character", printed: "a\u009bb" },
  ])("has $sent taken out, and nothing beside it", ({ printed }) => {
    expect(withoutTerminalSequences(printed)).toBe("ab");
    expect(splitIntoVisibleLines(printed)).toEqual(["ab"]);
  });

  it("loses what follows a title that is never ended, up to the next sequence", () => {
    expect(withoutTerminalSequences(`a${ESC}]0;owned${ESC}[31mb`)).toBe("ab");
    expect(withoutTerminalSequences(`a${ESC}]0;owned`)).toBe("a");
  });

  it("is told line by line, whatever ends a line, without the lines that show nothing", () => {
    expect(splitIntoVisibleLines(`one\r\ntwo\rthree\n\n \u200b \n${ESC}[31m\nfour`)).toEqual([
      "one",
      "two",
      "three",
      "four",
    ]);
    expect(splitIntoVisibleLines("")).toEqual([]);
  });

  it("keeps a space where a tab stood between two words", () => {
    expect(splitIntoVisibleLines("\tbooks\tand \u202e maps ")).toEqual(["books and maps"]);
  });
});

describe("a text of several lines, as text that only shows", () => {
  it("keeps every line and what a line starts with, whatever ends a line", () => {
    expect(
      keepVisibleTextOfEveryLine("one\r\n\r\n  two\n\tthree\rfour\vfive\fsix\u0085\u2028\u2029seven\n"),
    ).toBe("one\n\n  two\n three\nfour\nfive\nsix\n\n\nseven\n");
  });

  it.each([
    { sent: "a colour", printed: `a${ESC}[1;31mb${ESC}[0m` },
    { sent: "a title that ends with a bell", printed: `a${ESC}]0;owned\u0007b` },
    { sent: "a word between two titles", printed: `${ESC}]0;x\u0007ab${ESC}]0;y\u0007` },
    { sent: "two links that end with their own mark", printed: `${ESC}]8;;x${ESC}\\a${ESC}]8;;${ESC}\\b` },
    {
      sent: "control characters and a mark that turns the line around",
      printed: "a\u0000\u0007\u009b\u202eb",
    },
  ])("has $sent taken out, and nothing beside it", ({ printed }) => {
    expect(keepVisibleTextOfEveryLine(`${printed}\n${printed}`)).toBe("ab\nab");
  });

  it("keeps what follows a title that is never ended", () => {
    expect(keepVisibleTextOfEveryLine(`a${ESC}]0;sell maps\nand books\u0007`)).toBe(
      "a]0;sell maps\nand books",
    );
  });
});
