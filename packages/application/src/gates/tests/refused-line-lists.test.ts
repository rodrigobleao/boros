import { describe, expect, it } from "vitest";
import { gatherRefusedLines } from "../refused-line-lists.ts";

const OPENING = "The mutation gate refused these lines of the change:";

const output = (...lines: readonly string[]) => ({ printed: lines.join("\n") });

const refusedIn = (...outputs: readonly { readonly printed: string }[]) =>
  gatherRefusedLines(outputs)?.refused;

const aroundListsIn = (...lines: readonly string[]) =>
  gatherRefusedLines([output(...lines)])?.aroundListsOfFirst;

describe("the list of refused lines in what a check printed", () => {
  it("is read from the line that opens it, each place with what is wrong there, or alone", () => {
    expect(
      refusedIn(
        output(
          "Mutation: 3 went unnoticed.",
          OPENING,
          "src/a.ts:12 `a();` left out",
          "(app)/[id].tsx:7",
          "b:1 x",
        ),
      ),
    ).toEqual([
      { place: "src/a.ts:12", wrongs: ["`a();` left out"] },
      { place: "(app)/[id].tsx:7", wrongs: [] },
      { place: "b:1", wrongs: ["x"] },
    ]);
  });

  it.each([
    ["an empty line", ""],
    ["the heading of the next shard", "Shard 5 of 16:"],
    ["the line of pnpm", "[ELIFECYCLE] Command failed with exit code 1."],
    ["the older line of pnpm", " ELIFECYCLE  Command failed with exit code 1."],
    ["the error line of the forge", "##[error]Process completed with exit code 1."],
    ["a place that does not start its line", "at src/b.ts:3 here"],
    ["a place after a space", " src/b.ts:3 here"],
    ["a place with a column", "src/b.ts:3:14 here"],
    ["a place with something glued to its number", "src/b.ts:3px here"],
    ["a place with a colon after it", "src/b.ts:3: here"],
    ["a line number of nought", "src/b.ts:0 here"],
    ["a number with a nought before it", "src/b.ts:03 here"],
    ["a path without a line", "src/b.ts: here"],
    ["a line without a path", ":3 here"],
  ])("ends at %s, and nothing after that is of it", (_what, ending) => {
    const lines = ["before", OPENING, "src/a.ts:1 one", ending, "src/c.ts:9 after the end"];
    expect(refusedIn(output(...lines))).toEqual([{ place: "src/a.ts:1", wrongs: ["one"] }]);
    expect(aroundListsIn(...lines)).toBe(`before\n${ending}\nsrc/c.ts:9 after the end`);
  });

  it("ends where the output does, with or without an end of line", () => {
    const refused = [{ place: "src/a.ts:1", wrongs: ["one"] }];
    expect(refusedIn(output(OPENING, "src/a.ts:1 one"))).toEqual(refused);
    expect(refusedIn(output(OPENING, "src/a.ts:1 one", ""))).toEqual(refused);
  });

  it("is read the same with a carriage return at the end of each line, and only there is one taken away", () => {
    const printed = ["before", OPENING, "src/a.ts:1", "src/b.ts:2 said\rthen", "", "after"].join("\r\n");
    expect(gatherRefusedLines([{ printed: `${printed}\r` }])).toMatchObject({
      refused: [
        { place: "src/a.ts:1", wrongs: [] },
        { place: "src/b.ts:2", wrongs: ["said\rthen"] },
      ],
      aroundListsOfFirst: "before\n\nafter",
    });
  });

  it("starts at the first line that opens one when the output starts inside a list", () => {
    const lines = [
      "c/cut.ts:4 `cut();` left out",
      "src/lost.ts:5 `lost();` left out",
      "",
      "Shard 2 of 16:",
      OPENING,
      "src/a.ts:1 one",
    ];
    expect(refusedIn(output(...lines))).toEqual([{ place: "src/a.ts:1", wrongs: ["one"] }]);
    expect(aroundListsIn(...lines)).toBe(
      "c/cut.ts:4 `cut();` left out\nsrc/lost.ts:5 `lost();` left out\n\nShard 2 of 16:",
    );
  });

  it("may be one of several in an output, also when nothing stands between them", () => {
    const lines = [
      OPENING,
      "src/a.ts:1 one",
      "",
      "Shard 2 of 16:",
      OPENING,
      "src/b.ts:2 two",
      OPENING,
      "src/c.ts:3",
    ];
    expect(refusedIn(output(...lines))?.map(({ place }) => place)).toEqual([
      "src/a.ts:1",
      "src/b.ts:2",
      "src/c.ts:3",
    ]);
    expect(aroundListsIn(...lines)).toBe("Shard 2 of 16:");
  });

  it.each([
    ["nothing", []],
    ["places that no line opens a list for", ["src/a.ts:1 one", "src/b.ts:2"]],
    ["an opening line with no place below it", [OPENING, "", "src/a.ts:1 one"]],
    ["an opening line that is only part of a line", [`- ${OPENING}`, "src/a.ts:1 one"]],
    ["an opening line that goes on", [`${OPENING} two`, "src/a.ts:1 one"]],
  ])("is not found in %s", (_what, lines) => {
    expect(gatherRefusedLines([output(...lines)])).toBeUndefined();
  });
});

describe("the refused lines of several checks", () => {
  it("are gathered from each check that printed a list, and those checks alone are answered", () => {
    const job = output(OPENING, "src/a.ts:1 one", "", OPENING, "src/b.ts:2 two");
    const verify = output("src/c.ts:3 three");
    const shard = output("tried", OPENING, "src/b.ts:2 two", "src/d.ts:4 four");
    const gathered = gatherRefusedLines([verify, job, shard]);
    expect(gathered).toEqual({
      refused: [
        { place: "src/a.ts:1", wrongs: ["one"] },
        { place: "src/b.ts:2", wrongs: ["two"] },
        { place: "src/d.ts:4", wrongs: ["four"] },
      ],
      checksWithLists: [job, shard],
      aroundListsOfFirst: "",
    });
    expect(gathered?.checksWithLists[0]).toBe(job);
  });

  it("are one entry for each place, which says every wrong change that the lists describe there, each once", () => {
    const first = output(OPENING, "src/a.ts:1 `a < b` taken as true; `a();` left out", "src/b.ts:2 two");
    const second = output(OPENING, "src/a.ts:1 `a < b` taken as false", "src/a.ts:1 `a();` left out");
    const third = output(OPENING, "src/a.ts:1", "src/a.ts:11 other", "src/a.ts:1 `a < b` taken as false");
    expect(refusedIn(first, second, third)).toEqual([
      { place: "src/a.ts:1", wrongs: ["`a < b` taken as true; `a();` left out", "`a < b` taken as false"] },
      { place: "src/b.ts:2", wrongs: ["two"] },
      { place: "src/a.ts:11", wrongs: ["other"] },
    ]);
  });
});

describe("what a check printed around its lists", () => {
  it("says with a refused line what an output with a list says of it outside the list", () => {
    const shard = output(
      "Every wrong change that no test noticed:",
      "src/a.ts:1 one",
      "src/b.ts:2 two",
      "src/b.ts:2 three",
      "src/z.ts:9 of no list",
      "",
      "The work is refused.",
      OPENING,
      "src/a.ts:1 one",
      "src/b.ts:2",
    );
    const verify = output("src/a.ts:1 of a check without a list");
    const gathered = gatherRefusedLines([shard, verify]);
    expect(gathered?.refused).toEqual([
      { place: "src/a.ts:1", wrongs: ["one"] },
      { place: "src/b.ts:2", wrongs: ["two", "three"] },
    ]);
    expect(gathered?.aroundListsOfFirst).toBe(
      "Every wrong change that no test noticed:\nsrc/z.ts:9 of no list\n\nThe work is refused.",
    );
  });

  it("tells once what the job that sums the shards up printed for each of them", () => {
    const blockOf = (shard: number) => [
      "",
      `Shard ${shard} of 16:`,
      "What to do.",
      OPENING,
      `src/a.ts:${shard} one`,
      "[ELIFECYCLE] Failed.",
    ];
    expect(aroundListsIn("Refused.", ...blockOf(1), ...blockOf(2), "##[error]Ended.", "")).toBe(
      "Refused.\n\nShard 1 of 16:\n\nShard 2 of 16:\nWhat to do.\n[ELIFECYCLE] Failed.\n##[error]Ended.",
    );
  });

  it("is of the first check with a list alone", () => {
    const gathered = gatherRefusedLines([
      output("of no list"),
      output("of the first", OPENING, "src/a.ts:1"),
      output("of the second", OPENING, "src/a.ts:1"),
    ]);
    expect(gathered?.aroundListsOfFirst).toBe("of the first");
  });
});
