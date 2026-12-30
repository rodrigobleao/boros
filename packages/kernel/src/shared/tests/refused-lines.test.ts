import { describe, expect, it } from "vitest";
import {
  LINE_THAT_OPENS_REFUSED_LINES,
  VARIABLE_OF_WRONG_CHANGES,
  WORDS_OF_EXCUSE_BEYOND_LIMIT,
  WORDS_OF_EXCUSE_WITHOUT_KIND,
  WORDS_OF_LINES_LEFT_OUT,
  WrongChangesToTryAgainSchema,
} from "../../index.ts";

describe("the line that opens the refused lines", () => {
  it("is the one that the mutation tool prints and that a reader of its output looks for", () => {
    expect(LINE_THAT_OPENS_REFUSED_LINES).toBe("The mutation gate refused these lines of the change:");
  });
});

describe("the words for a line that excuses itself wrongly", () => {
  it("are the ones that the mutation tool prints before the reason", () => {
    expect(WORDS_OF_EXCUSE_WITHOUT_KIND).toBe(
      "says that no test can see it go wrong, and names no kind of line",
    );
    expect(WORDS_OF_EXCUSE_BEYOND_LIMIT).toBe(
      "is one of too many lines that say no test can see them go wrong",
    );
  });
});

describe("the words for refused lines that had no room", () => {
  it("are the ones that the mutation tool prints before its list", () => {
    expect(WORDS_OF_LINES_LEFT_OUT).toBe("left out of the list below for want of room");
  });
});

describe("the wrong changes that the mutation tool is asked to make again", () => {
  const refused = { path: "src/a.ts", line: 1, wrong: "`a();` left out" };
  const asked = { refusedLines: [refused], changedPaths: ["src/a.test.ts"] };

  it("are read from the variable of that name", () => {
    expect(VARIABLE_OF_WRONG_CHANGES).toBe("BOROS_WRONG_CHANGES");
  });

  it.each([
    ["one refused line and one path", asked],
    ["no path that the mend changed", { ...asked, changedPaths: [] }],
  ])("may be %s", (_, value) => {
    expect(WrongChangesToTryAgainSchema.parse(value)).toEqual(value);
  });

  it.each([
    ["no refused line", { ...asked, refusedLines: [] }],
    ["a line without its path", { ...asked, refusedLines: [{ ...refused, path: "" }] }],
    ["a line with the number zero", { ...asked, refusedLines: [{ ...refused, line: 0 }] }],
    ["a line with a broken number", { ...asked, refusedLines: [{ ...refused, line: 1.5 }] }],
    ["a line of which nothing is said", { ...asked, refusedLines: [{ ...refused, wrong: "" }] }],
    ["a line with a key that is not known", { ...asked, refusedLines: [{ ...refused, kind: "text" }] }],
    ["a key that is not known", { ...asked, more: true }],
    ["no list of paths", { refusedLines: [refused] }],
  ])("are not %s", (_, value) => {
    expect(WrongChangesToTryAgainSchema.safeParse(value).success).toBe(false);
  });
});
