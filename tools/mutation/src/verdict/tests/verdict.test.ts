import { describe, expect, it } from "vitest";
import { found, noticed, outcome, SEED_GIVEN } from "../../testing/found.ts";
import { excusable, reportOf, verdictOf } from "../verdict.ts";

const WHAT_TO_DO =
  "For each one, make that change by hand, see the tests of its package still pass, and write the test that fails with it. Code that nothing needs is better removed. Only a line that no test can see go wrong may say so, in a comment of its own right above it: `// unobservable: `, the kind of line, and the reason, which a reviewer reads.";

describe("the verdict on a change", () => {
  it("passes a change that has no line of code to try, and says so", () => {
    const verdict = verdictOf(found({}));
    expect(verdict.passes).toBe(true);
    expect(reportOf(verdict)).toBe("Mutation: the change has no line of code to make a wrong change to.");
  });

  it("passes when a test noticed every wrong change, and says how many there were", () => {
    const verdict = verdictOf(found({ outcomes: noticed(3), lines: 3 }));
    expect(verdict.passes).toBe(true);
    expect(reportOf(verdict).split("\n")).toEqual([
      "Mutation: 3 wrong changes were made to the lines of this change, one at a time, and a test noticed every one.",
      SEED_GIVEN,
    ]);
    expect(reportOf(verdictOf(found({ outcomes: noticed(1), lines: 1 }))).split("\n")).toEqual([
      "Mutation: 1 wrong change was made to the lines of this change, one at a time, and a test noticed every one.",
      SEED_GIVEN,
    ]);
  });

  it("refuses a change with one wrong change unnoticed, however many others were noticed", () => {
    const wiring = outcome("packages/cli/src/serve.ts", 143, "`app.clock` not handed to `TokenAccess`");
    const verdict = verdictOf(found({ outcomes: [...noticed(200), wiring], lines: 150 }));
    expect(verdict.passes).toBe(false);
    expect(verdict.unnoticed).toEqual([wiring]);
    expect(reportOf(verdict)).toBe(
      [
        "Every wrong change that no test noticed:",
        "packages/cli/src/serve.ts:143 `app.clock` not handed to `TokenAccess`",
        "",
        "Mutation: 201 wrong changes were made to the lines of this change, one at a time, and a test noticed 200. Every one has to be noticed.",
        SEED_GIVEN,
        "The work is refused: 1 went unnoticed.",
        WHAT_TO_DO,
        "The mutation gate refused these lines of the change:",
        "packages/cli/src/serve.ts:143 `app.clock` not handed to `TokenAccess`",
      ].join("\n"),
    );
  });

  it("counts a wrong change in code that no test runs as unnoticed, and says that no test runs it", () => {
    const outcomes = [outcome("packages/cli/src/main.ts", 210, "`say(line);` left out", "unreached")];
    const verdict = verdictOf(found({ outcomes, lines: 1 }));
    expect(verdict.passes).toBe(false);
    expect(reportOf(verdict).split("\n").at(-1)).toBe(
      "packages/cli/src/main.ts:210 `say(line);` left out, in code that no test of its package runs",
    );
  });
});

describe("the seed in the closing lines", () => {
  it("is named also when nothing here could judge the wrong changes, since the tests were run", () => {
    const outcomes = [outcome("src/serve.ts", 7, "`listen();` left out", "unjudged")];
    expect(reportOf(verdictOf(found({ outcomes, lines: 1 }))).split("\n")).toContain(SEED_GIVEN);
  });

  it("is not named when nothing was tried: no line of code, only excused lines, or too many of them", () => {
    const excused = [1, 2, 3].map((line) => ({ file: "src/a.ts", line, reason: "quiet: shown to nobody" }));
    for (const count of [0, 1, 3]) {
      const nothingTried = found({ excused: excused.slice(0, count), lines: count });
      expect(reportOf(verdictOf(nothingTried))).not.toMatch(/seed/i);
    }
  });
});

describe("lines that say no test can see them go wrong", () => {
  const excused = (count: number) =>
    Array.from({ length: count }, (_, index) => ({
      file: "src/timer.ts",
      line: index + 10,
      reason: "the timer only keeps the program from ending late",
    }));

  it("may be two in a small change, and one line in ten of a larger one", () => {
    expect([0, 1, 5, 29, 30, 39, 40, 100].map(excusable)).toEqual([2, 2, 2, 2, 3, 3, 4, 10]);
  });

  it("are named with their reasons, and the work passes while they are no more than may be", () => {
    const verdict = verdictOf(found({ outcomes: noticed(4), excused: excused(2), lines: 6 }));
    expect(verdict.passes).toBe(true);
    expect(reportOf(verdict)).toBe(
      [
        "Lines that say no test can see them go wrong, and were not tried:",
        "src/timer.ts:10 the timer only keeps the program from ending late",
        "src/timer.ts:11 the timer only keeps the program from ending late",
        "",
        "Mutation: 4 wrong changes were made to the lines of this change, one at a time, and a test noticed every one. 2 lines say that no test can see them go wrong.",
        SEED_GIVEN,
      ].join("\n"),
    );
    const one = verdictOf(found({ outcomes: noticed(4), excused: excused(1), lines: 5 }));
    expect(reportOf(one).split("\n").slice(-2)).toEqual([
      "Mutation: 4 wrong changes were made to the lines of this change, one at a time, and a test noticed every one. 1 line says that no test can see it go wrong.",
      SEED_GIVEN,
    ]);
  });

  it("refuse the work when they are more than may be, though every wrong change that was tried was noticed", () => {
    const verdict = verdictOf(found({ outcomes: noticed(4), excused: excused(3), lines: 7 }));
    expect(verdict.passes).toBe(false);
    expect(reportOf(verdict).split("\n").slice(-7)).toEqual([
      "Mutation: 4 wrong changes were made to the lines of this change, one at a time, and a test noticed every one. 3 lines say that no test can see them go wrong.",
      SEED_GIVEN,
      "The work is refused: 3 lines say that no test can see them go wrong, and at most 2 may in a change of this size. Test the ones that can be tested.",
      "The mutation gate refused these lines of the change:",
      "src/timer.ts:10 is one of too many lines that say no test can see them go wrong: the timer only keeps the program from ending late",
      "src/timer.ts:11 is one of too many lines that say no test can see them go wrong: the timer only keeps the program from ending late",
      "src/timer.ts:12 is one of too many lines that say no test can see them go wrong: the timer only keeps the program from ending late",
    ]);
  });

  it("are a change with nothing else to try: it is said, and not that there was nothing", () => {
    const verdict = verdictOf(found({ excused: excused(1), lines: 1 }));
    expect(reportOf(verdict).split("\n").at(-1)).toBe(
      "Mutation: 0 wrong changes were made to the lines of this change, one at a time, and a test noticed every one. 1 line says that no test can see it go wrong.",
    );
  });
});

describe("test files that fail with the code as it is", () => {
  const failing = [
    { kind: "failing" as const, file: "packages/api/src/tests/api.test.ts", output: "listen EPERM" },
    { kind: "failing" as const, file: "packages/api/src/tests/steering.test.ts", output: "listen EPERM" },
  ];

  it("are named first and again in the closing lines, since they could notice nothing", () => {
    const verdict = verdictOf(found({ outcomes: noticed(2), failing, lines: 2 }));
    expect(verdict.passes).toBe(true);
    expect(reportOf(verdict)).toBe(
      [
        "These test files fail with the code as it is. They were left out, and can notice nothing:",
        "packages/api/src/tests/api.test.ts",
        "packages/api/src/tests/steering.test.ts",
        "",
        "Mutation: 2 wrong changes were made to the lines of this change, one at a time, and a test noticed every one.",
        SEED_GIVEN,
        "2 test files fail with the code as it is, and could notice nothing: packages/api/src/tests/api.test.ts, packages/api/src/tests/steering.test.ts",
      ].join("\n"),
    );
  });

  it("are said as one when there is one, and their names are cut when they are too many to read", () => {
    const one = verdictOf(found({ outcomes: noticed(1), failing: failing.slice(0, 1), lines: 1 }));
    expect(reportOf(one).split("\n").at(-1)).toBe(
      "1 test file fails with the code as it is, and could notice nothing: packages/api/src/tests/api.test.ts",
    );
    const many = Array.from({ length: 9 }, (_, index) => ({
      ...failing[0],
      kind: "failing" as const,
      output: "",
      file: `packages/api/src/number-${index}.test.ts`,
    }));
    const last =
      reportOf(verdictOf(found({ outcomes: noticed(1), failing: many, lines: 1 })))
        .split("\n")
        .at(-1) ?? "";
    expect(last).toBe(
      "9 test files fail with the code as it is, and could notice nothing: packages/api/src/number-0.test.ts, packages/api/src/number-1.test.ts, ...",
    );
  });
});
