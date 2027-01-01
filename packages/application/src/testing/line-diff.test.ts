import { describe, expect, it } from "vitest";
import { compareLinesOfTexts, listHunksOfTexts } from "./line-diff.ts";

describe("the comparison of the lines of two texts, as the world in memory makes it", () => {
  it("takes a line that repeats one of the text before for an added line, where git does", () => {
    expect(compareLinesOfTexts("a\nb\n", "a\nb\na\n")).toEqual({
      added: [{ line: 3, text: "a" }],
      removed: 0,
    });
  });

  it("takes a line that moved for one removed and one added", () => {
    expect(compareLinesOfTexts("a\nb\n", "b\na\n")).toEqual({ added: [{ line: 2, text: "a" }], removed: 1 });
  });

  it("keeps the lines that both texts hold in order, and finds nothing between equal texts", () => {
    expect(compareLinesOfTexts("a\nb\nc\n", "a\nx\nc\ny\n")).toEqual({
      added: [
        { line: 2, text: "x" },
        { line: 4, text: "y" },
      ],
      removed: 1,
    });
    expect(compareLinesOfTexts("a\nb\n", "a\nb\n")).toEqual({ added: [], removed: 0 });
  });

  it("takes a last line that lost what ends it for a line that changed", () => {
    expect(compareLinesOfTexts("a\nb\n", "a\nb")).toEqual({ added: [{ line: 2, text: "b" }], removed: 1 });
  });

  it("tells each hunk by the lines it took out and put in, without what ends them", () => {
    expect(listHunksOfTexts("a\nb\nc\nd\n", "x\na\ny\nd\nz")).toEqual([
      { removed: [], added: ["x"] },
      { removed: ["b", "c"], added: ["y"] },
      { removed: [], added: ["z"] },
    ]);
  });
});
