import { describe, expect, it } from "vitest";
import { found, noticed, outcome } from "./testing/found.ts";
import { nothingTriedOf, reportOf, verdictOf } from "./verdict.ts";

describe("what the verdict says it did not try, or tried only in part", () => {
  it("refuses a round that left wrong changes untried, though every one that was tried was noticed", () => {
    const verdict = verdictOf(found({ outcomes: noticed(2), lines: 2, notTried: 40 }));
    expect(verdict.passes).toBe(false);
    expect(reportOf(verdict).split("\n")).toEqual([
      "Mutation: 2 wrong changes were made to the lines of this change, one at a time, and a test noticed every one. 40 more were not tried.",
      "The work is refused: 40 wrong changes that the change offers were not tried, and none may be. Split the change into smaller ones, or try it with a larger --most.",
    ]);
    const one = reportOf(verdictOf(found({ outcomes: noticed(2), lines: 2, notTried: 1 })));
    expect(one.split("\n").at(-1)).toBe(
      "The work is refused: 1 wrong change that the change offers was not tried, and none may be. Split the change into smaller ones, or try it with a larger --most.",
    );
  });

  it("says how many were noticed only because the tests ran out of time, and passes them", () => {
    const late = (line: number) => outcome("src/loop.ts", line, "`left -= 100;` left out", "timed out");
    const verdict = verdictOf(found({ outcomes: [...noticed(3), late(7), late(9)], lines: 5 }));
    expect(verdict.passes).toBe(true);
    expect(reportOf(verdict).split("\n")).toEqual([
      "Mutation: 5 wrong changes were made to the lines of this change, one at a time, and a test noticed every one.",
      "2 of them were noticed only because the tests had to be ended for taking too long: a loop that never ends does that, and so does a machine under load.",
    ]);
    const one = reportOf(verdictOf(found({ outcomes: [...noticed(1), late(7)], lines: 2 })));
    expect(one.split("\n").at(-1)).toBe(
      "1 of them was noticed only because the tests had to be ended for taking too long: a loop that never ends does that, and so does a machine under load.",
    );
  });

  it("refuses the wrong changes of a file whose tests pass when it is broken at its top, and names the file", () => {
    const unheld = (line: number) => outcome("src/lazy.ts", line, "`load();` left out", "unheld");
    const verdict = verdictOf(
      found({ outcomes: [...noticed(1), unheld(4)], lines: 2, unheld: ["src/lazy.ts"] }),
    );
    expect(verdict.passes).toBe(false);
    expect(verdict.unnoticed).toEqual([unheld(4)]);
    const closing = reportOf(verdict).split("\n");
    expect(closing[0]).toBe("Every wrong change that no test noticed:");
    expect(closing[1]).toBe(
      "src/lazy.ts:4 `load();` left out, in a file whose tests pass even when it is broken at its top",
    );
    expect(closing[4]).toBe(
      "No test of its package fails when this is broken at its top, so none of its wrong changes was tried: src/lazy.ts. First write a test that loads it and fails when it breaks.",
    );
  });
});

describe("a change that offers nothing to try", () => {
  const nothing = nothingTriedOf;

  it("is said to remove lines of code and add none, when that is what it does", () => {
    expect(nothing({ codeAdded: 0, codeRemoved: 12, testFiles: 1 })).toBe(
      "Mutation: this change removes 12 lines of code and adds none: nothing was tried. What was taken away is for whoever reviews it.",
    );
    expect(nothing({ codeAdded: 0, codeRemoved: 1, testFiles: 0 })).toBe(
      "Mutation: this change removes 1 line of code and adds none: nothing was tried. What was taken away is for whoever reviews it.",
    );
  });

  it("is said to touch tests and no code, when that is what it does", () => {
    expect(nothing({ codeAdded: 0, codeRemoved: 0, testFiles: 2 })).toBe(
      "Mutation: this change touches 2 test files and no code: nothing was tried. Whether a test was weakened is for whoever reviews it.",
    );
    expect(nothing({ codeAdded: 0, codeRemoved: 0, testFiles: 1 })).toBe(
      "Mutation: this change touches 1 test file and no code: nothing was tried. Whether a test was weakened is for whoever reviews it.",
    );
  });

  it("is said to have no line to try when it adds code that offers none, or touches neither code nor tests", () => {
    const none = "Mutation: the change has no line of code to make a wrong change to.";
    expect(nothing({ codeAdded: 2, codeRemoved: 5, testFiles: 1 })).toBe(none);
    expect(nothing({ codeAdded: 0, codeRemoved: 0, testFiles: 0 })).toBe(none);
  });
});
