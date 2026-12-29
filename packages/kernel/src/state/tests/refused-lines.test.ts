import { describe, expect, it } from "vitest";
import { readLinesNamedInRefusal } from "../refused-lines.ts";

const at = (path: string, line: number) => ({ path, line });

describe("the lines that a refusal names", () => {
  it.each([
    ["alone", "packages/a/src/b.ts:12", [at("packages/a/src/b.ts", 12)]],
    ["with a column", "packages/a/src/b.ts:12:3", [at("packages/a/src/b.ts", 12)]],
    ["with what is wrong there", "src/b.ts:12: survived", [at("src/b.ts", 12)]],
    ["after a word and a colon", "error:src/b.ts:12", [at("src/b.ts", 12)]],
    ["at the end of a sentence", "See src/b.ts:12.", [at("src/b.ts", 12)]],
    [
      "between quotes",
      `"src/b.ts:12" 'src/c.ts:3' \`d.ts:4\``,
      [at("src/b.ts", 12), at("src/c.ts", 3), at("d.ts", 4)],
    ],
    ["on lines of their own", "src/b.ts:12\r\nsrc/c.ts:3\n", [at("src/b.ts", 12), at("src/c.ts", 3)]],
    ["in a list", "src/b.ts:12,src/c.ts:3;d.ts:4", [at("src/b.ts", 12), at("src/c.ts", 3), at("d.ts", 4)]],
    ["and never from the middle of what is glued to one", "src/b.ts:12/c.ts:3", [at("src/b.ts", 12)]],
    ["twice", "src/b.ts:12 src/b.ts:12:9 src/b.ts:13", [at("src/b.ts", 12), at("src/b.ts", 13)]],
    ["apart when a path ends in a digit", "src/b1:2 src/b:12", [at("src/b1", 2), at("src/b", 12)]],
    ["with marks in the path", "app/(shop)/[id].tsx:7", [at("app/(shop)/[id].tsx", 7)]],
  ])("are read %s", (_how, printed, lines) => {
    expect(readLinesNamedInRefusal(printed)).toEqual(lines);
  });

  it("are read also without what a check prints right before a path, since a path may start with it", () => {
    expect(readLinesNamedInRefusal("at price (src/b.ts:12:3)")).toEqual([
      at("(src/b.ts", 12),
      at("src/b.ts", 12),
    ]);
    expect(readLinesNamedInRefusal("[<{./src/b.ts:12")).toEqual([
      at("[<{./src/b.ts", 12),
      at("src/b.ts", 12),
    ]);
    expect(readLinesNamedInRefusal(".env.ts:2")).toEqual([at(".env.ts", 2)]);
    expect(readLinesNamedInRefusal("src/./(b).ts:2")).toEqual([at("src/./(b).ts", 2)]);
    expect(readLinesNamedInRefusal("(:3 (((:4")).toEqual([at("(", 3), at("(((", 4)]);
  });

  it.each([
    "3 wrong changes went unnoticed",
    "src/b.ts:0",
    "src/b.ts:012",
    "src/b.ts:",
    "src/b.ts:12px",
    "src/b.ts: 12",
    "src/b.ts :12",
    "src/b.ts(12,7)",
    ":12",
    "",
  ])("are none in %j", (printed) => {
    expect(readLinesNamedInRefusal(printed)).toEqual([]);
  });
});
