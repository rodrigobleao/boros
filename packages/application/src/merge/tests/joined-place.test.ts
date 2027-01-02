import { describe, expect, it } from "vitest";
import {
  canJoinedPlacesBeRead,
  cutLinesAroundPlace,
  joinChangesOfBothSides,
  LINES_SHOWN_AROUND_JOINED_PLACE,
} from "../joined-place.ts";

const LINES_AT_THE_LIMIT = 1_000;

function linesOf(words: string): string[] {
  return words.split(" ").flatMap((word) => (word === "" ? [] : [`${word}\n`]));
}

function joinWords(base: string, trunk: string, stream: string) {
  return joinChangesOfBothSides({ base: linesOf(base), trunk: linesOf(trunk), stream: linesOf(stream) });
}

function joinedAs(words: string) {
  return { kind: "joined", lines: linesOf(words) };
}

const CANNOT_BE_JOINED = { kind: "cannot_be_joined" };

describe("the order of the changes of two sides that are joined", () => {
  it.each([
    ["both added at one point", "a b", "a t1 t2 b", "a s1 s2 b", "a t1 t2 s1 s2 b"],
    ["both added where the base of the place has no line", "", "t1 t2", "s1", "t1 t2 s1"],
    ["both added the same line", "a", "a x", "a x", "a x x"],
    ["each added at a point of its own", "a b", "a b t", "s a b", "s a b t"],
    ["the trunk replaced the line after an addition", "a b c", "a T c", "a s b c", "a s T c"],
    ["the trunk replaced the line before an addition", "a b c", "a T c", "a b s c", "a T s c"],
    ["the stream replaced the line after an addition", "a b c", "a t b c", "a S c", "a t S c"],
    ["the stream replaced the line before an addition", "a b c", "a b t c", "a S c", "a S t c"],
    ["each replaced a line, one beside the other", "a b", "a T", "S b", "S T"],
    ["a side replaced one line by several", "a b c", "a T1 T2 c", "a b S", "a T1 T2 S"],
    ["the trunk deleted the lines around an addition", "a b c d", "a d", "a b s c d", "a s d"],
    ["the stream deleted the lines around an addition", "a b c d", "a b t c d", "a d", "a t d"],
    ["the trunk replaced the lines around an addition", "a b c d", "a T1 T2 d", "a b s c d", "a T1 T2 s d"],
    ["each deleted a line of its own", "a b c", "b c", "a b", "b"],
    ["both together deleted every line", "a b", "a", "b", ""],
    ["only one side changed the place", "a b", "a b", "a s", "a s"],
  ])("holds when %s", (_, base, trunk, stream, joined) => {
    expect(joinWords(base, trunk, stream)).toEqual(joinedAs(joined));
  });

  it("holds for a place with many changes, where the lines of the base count past nine", () => {
    expect(
      joinWords("a b c d e f g h i j k l", "a t1 b c D e f g h i j t2 k l t3", "a s1 b c d e G h i j s2 k"),
    ).toEqual(joinedAs("a t1 s1 b c D e G h i j t2 s2 k t3"));
  });
});

describe("a line of the base that both sides touched", () => {
  it.each([
    ["changed it each in its own way", "a b", "a T", "a S"],
    ["changed it the same way", "a b", "a x", "a x"],
    ["deleted it", "a b c", "a c", "a c"],
    ["deleted it and one of them put another there", "a b c", "a c", "a S c"],
    ["changed it beside lines that only one of them touched", "a b c d", "T1 T2 c d", "a S1 S2 d"],
  ])("means no joining when both %s", (_, base, trunk, stream) => {
    expect(joinWords(base, trunk, stream)).toEqual(CANNOT_BE_JOINED);
  });
});

describe("equal lines that repeat in the base", () => {
  it("are kept as many times as neither side deleted them", () => {
    expect(joinWords("a x a y a", "a x a T a", "S x a y a")).toEqual(joinedAs("S x a T a"));
    expect(joinWords("a a", "a t a", "a a s")).toEqual(joinedAs("a t a s"));
    expect(joinWords("a a b", "a a a b", "a a S")).toEqual(joinedAs("a a a S"));
  });

  it("mean no joining when both may have deleted the same one of them", () => {
    expect(joinWords("a a", "T a", "a")).toEqual(CANNOT_BE_JOINED);
    expect(joinWords("a a a", "a a", "a a")).toEqual(CANNOT_BE_JOINED);
  });
});

describe("the end of a line", () => {
  it("is kept as each side wrote it", () => {
    expect(
      joinChangesOfBothSides({
        base: ["a\r\n", "b\n"],
        trunk: ["a\r\n", "t\r\n", "b\n"],
        stream: ["a\r\n", "s"],
      }),
    ).toEqual({ kind: "joined", lines: ["a\r\n", "t\r\n", "s"] });
  });

  it("means a changed line when only the end differs", () => {
    expect(joinChangesOfBothSides({ base: ["a\n"], trunk: ["a\r\n"], stream: ["a"] })).toEqual(
      CANNOT_BE_JOINED,
    );
  });

  it("may be missing from the last line, which stays the last", () => {
    expect(
      joinChangesOfBothSides({ base: ["a\n", "b"], trunk: ["t\n", "a\n", "b"], stream: ["S\n", "b"] }),
    ).toEqual({
      kind: "joined",
      lines: ["t\n", "S\n", "b"],
    });
    expect(joinChangesOfBothSides({ base: [], trunk: ["t\n"], stream: ["s"] })).toEqual({
      kind: "joined",
      lines: ["t\n", "s"],
    });
  });

  it("means no joining when a line without one would have another after it", () => {
    expect(joinChangesOfBothSides({ base: [], trunk: ["t"], stream: ["s\n"] })).toEqual(CANNOT_BE_JOINED);
    expect(joinChangesOfBothSides({ base: ["a\n"], trunk: ["a\n", "t"], stream: ["a\n", "s"] })).toEqual(
      CANNOT_BE_JOINED,
    );
  });
});

describe("a place that is never joined", () => {
  it("is one of a file that both sides created", () => {
    expect(joinChangesOfBothSides({ base: undefined, trunk: ["t\n"], stream: ["s\n"] })).toEqual(
      CANNOT_BE_JOINED,
    );
  });

  it("is one with more lines on any side than the limit", () => {
    const linesNumbered = (count: number) => Array.from({ length: count }, (_, line) => `${line}\n`);
    const atLimit = linesNumbered(LINES_AT_THE_LIMIT);
    const overLimit = linesNumbered(LINES_AT_THE_LIMIT + 1);
    const joinedAtLimit = joinChangesOfBothSides({
      base: atLimit,
      trunk: ["T\n", ...atLimit.slice(1)],
      stream: [...atLimit.slice(0, -1), "S\n"],
    });
    expect(joinedAtLimit).toEqual({ kind: "joined", lines: ["T\n", ...atLimit.slice(1, -1), "S\n"] });
    expect(
      joinChangesOfBothSides({ base: overLimit, trunk: overLimit.slice(1), stream: overLimit.slice(0, -1) }),
    ).toEqual(CANNOT_BE_JOINED);
    expect(joinChangesOfBothSides({ base: [], trunk: overLimit, stream: [] })).toEqual(CANNOT_BE_JOINED);
    expect(joinChangesOfBothSides({ base: [], trunk: [], stream: overLimit })).toEqual(CANNOT_BE_JOINED);
  });
});

describe("the joined places of a clash", () => {
  const places = [
    { base: "b", trunk: "tt", stream: "sss", result: "rrrr" },
    { base: "", trunk: "t", stream: "", result: "rrrr" },
  ];

  it.each([
    { maxChars: 14, canBeRead: false },
    { maxChars: 15, canBeRead: true },
    { maxChars: 16, canBeRead: true },
  ])(
    "count the base, both sides and the result of each, and may be read up to $maxChars characters: $canBeRead",
    ({ maxChars, canBeRead }) => {
      expect(canJoinedPlacesBeRead(places, maxChars)).toBe(canBeRead);
    },
  );
});

describe("the lines of a joined file around a place", () => {
  const SHOWN = LINES_SHOWN_AROUND_JOINED_PLACE;
  const linesNamed = (side: string, count: number) =>
    Array.from({ length: count }, (_, index) => `${side} ${index + 1}\n`);

  it.each([
    { around: "one fewer than are shown", count: SHOWN - 1, left: 0 },
    { around: "as many as are shown", count: SHOWN, left: 0 },
    { around: "one more than are shown", count: SHOWN + 1, left: 1 },
  ])("are the nearest ones on each side when there are $around", ({ count, left }) => {
    const [before, after] = [linesNamed("before", count), linesNamed("after", count)];
    const file = [...before, "trunk\n", "stream\n", ...after];
    expect(cutLinesAroundPlace(file, { from: count, until: count + 2 })).toEqual({
      before: before.slice(left).join(""),
      after: after.slice(0, count - left).join(""),
    });
  });

  it("are none before a place at the start of a file, and none after one at its end", () => {
    const file = ["one\n", "two\n", "three"];
    expect(cutLinesAroundPlace(file, { from: 0, until: 1 })).toEqual({ before: "", after: "two\nthree" });
    expect(cutLinesAroundPlace(file, { from: 2, until: 3 })).toEqual({ before: "one\ntwo\n", after: "" });
  });
});
