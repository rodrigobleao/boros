import { describe, expect, it } from "vitest";
import { found, noticed, outcome } from "./testing/found.ts";
import { excusable, ranges, reportOf, verdictOf } from "./verdict.ts";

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
    expect(reportOf(verdict)).toBe(
      "Mutation: 3 wrong changes were made to the lines of this change, one at a time, and a test noticed every one.",
    );
    expect(reportOf(verdictOf(found({ outcomes: noticed(1), lines: 1 })))).toBe(
      "Mutation: 1 wrong change was made to the lines of this change, one at a time, and a test noticed every one.",
    );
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
        "The work is refused: 1 went unnoticed, on these lines:",
        "packages/cli/src/serve.ts: 143",
        WHAT_TO_DO,
        "The first of them:",
        "1. packages/cli/src/serve.ts:143 `app.clock` not handed to `TokenAccess`",
      ].join("\n"),
    );
  });

  it("counts a wrong change in code that no test runs as unnoticed, and says that no test runs it", () => {
    const outcomes = [outcome("packages/cli/src/main.ts", 210, "`say(line);` left out", "unreached")];
    const verdict = verdictOf(found({ outcomes, lines: 1 }));
    expect(verdict.passes).toBe(false);
    expect(reportOf(verdict).split("\n").at(-1)).toBe(
      "1. packages/cli/src/main.ts:210 `say(line);` left out, in code that no test of its package runs",
    );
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
      ].join("\n"),
    );
    const one = verdictOf(found({ outcomes: noticed(4), excused: excused(1), lines: 5 }));
    expect(reportOf(one).split("\n").at(-1)).toBe(
      "Mutation: 4 wrong changes were made to the lines of this change, one at a time, and a test noticed every one. 1 line says that no test can see it go wrong.",
    );
  });

  it("refuse the work when they are more than may be, though every wrong change that was tried was noticed", () => {
    const verdict = verdictOf(found({ outcomes: noticed(4), excused: excused(3), lines: 7 }));
    expect(verdict.passes).toBe(false);
    expect(reportOf(verdict).split("\n").slice(-2)).toEqual([
      "Mutation: 4 wrong changes were made to the lines of this change, one at a time, and a test noticed every one. 3 lines say that no test can see them go wrong.",
      "The work is refused: 3 lines say that no test can see them go wrong, and at most 2 may in a change of this size. Test the ones that can be tested.",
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
    { kind: "failing" as const, file: "packages/api/src/api.test.ts", output: "listen EPERM" },
    { kind: "failing" as const, file: "packages/api/src/steering.test.ts", output: "listen EPERM" },
  ];

  it("are named first and again in the closing lines, since they could notice nothing", () => {
    const verdict = verdictOf(found({ outcomes: noticed(2), failing, lines: 2 }));
    expect(verdict.passes).toBe(true);
    expect(reportOf(verdict)).toBe(
      [
        "These test files fail with the code as it is. They were left out, and can notice nothing:",
        "packages/api/src/api.test.ts",
        "packages/api/src/steering.test.ts",
        "",
        "Mutation: 2 wrong changes were made to the lines of this change, one at a time, and a test noticed every one.",
        "2 test files fail with the code as it is, and could notice nothing: packages/api/src/api.test.ts, packages/api/src/steering.test.ts",
      ].join("\n"),
    );
  });

  it("are said as one when there is one, and their names are cut when they are too many to read", () => {
    const one = verdictOf(found({ outcomes: noticed(1), failing: failing.slice(0, 1), lines: 1 }));
    expect(reportOf(one).split("\n").at(-1)).toBe(
      "1 test file fails with the code as it is, and could notice nothing: packages/api/src/api.test.ts",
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

describe("the closing lines of a refusal", () => {
  /** A change with many unnoticed wrong changes, in many files, each with a long name. */
  const many = Array.from({ length: 300 }, (_, index) =>
    outcome(
      `packages/adapters/some-long-adapter-name/src/file-number-${index % 9}.ts`,
      10 + index * 2,
      `\`const value = aRatherLongFunctionName(withArguments, ${index});\` left out`,
    ),
  );
  const report = reportOf(verdictOf(found({ outcomes: many, lines: 300 })));
  const closing = report.slice(report.indexOf("Mutation: "));

  it("fit in what a gate keeps of what it prints, whole, with what to do right after the lines of each file", () => {
    expect(closing.length).toBeLessThanOrEqual(1_800);
    expect(closing.length).toBeGreaterThan(1_500);
    expect(closing).toContain(`\nand 3 more files.\n${WHAT_TO_DO}\nThe first of them:\n1. packages/`);
  });

  it("show where every unnoticed change is in a few lines: the files, at most six, each with its lines, cut when too long", () => {
    const lines = closing.split("\n");
    expect(lines[1]).toBe("The work is refused: 300 went unnoticed, on these lines:");
    expect(lines.slice(2, 9)).toEqual([
      "packages/adapters/some-long-adapter-name/src/file-number-0.ts: 10, 28, 46, 64, 82, 100, 118, 136, 154, 172, 190, 208, 226, 244, 262, 280, 298, 316, 334, ...",
      "packages/adapters/some-long-adapter-name/src/file-number-1.ts: 12, 30, 48, 66, 84, 102, 120, 138, 156, 174, 192, 210, 228, 246, 264, 282, 300, 318, 336, ...",
      "packages/adapters/some-long-adapter-name/src/file-number-2.ts: 14, 32, 50, 68, 86, 104, 122, 140, 158, 176, 194, 212, 230, 248, 266, 284, 302, 320, 338, ...",
      "packages/adapters/some-long-adapter-name/src/file-number-3.ts: 16, 34, 52, 70, 88, 106, 124, 142, 160, 178, 196, 214, 232, 250, 268, 286, 304, 322, 340, ...",
      "packages/adapters/some-long-adapter-name/src/file-number-4.ts: 18, 36, 54, 72, 90, 108, 126, 144, 162, 180, 198, 216, 234, 252, 270, 288, 306, 324, 342, ...",
      "packages/adapters/some-long-adapter-name/src/file-number-5.ts: 20, 38, 56, 74, 92, 110, 128, 146, 164, 182, 200, 218, 236, 254, 272, 290, 308, 326, 344, ...",
      "and 3 more files.",
    ]);
  });

  it("name the first unnoticed changes word for word, as many as fit, and always one", () => {
    const lines = closing.split("\n");
    expect(lines[10]).toBe("The first of them:");
    expect(lines[11]).toBe(
      "1. packages/adapters/some-long-adapter-name/src/file-number-0.ts:10 `const value = aRatherLongFunctionName(withArguments, 0);` left out",
    );
    const examples = lines.slice(11);
    expect(examples.length).toBeGreaterThan(1);
    expect(examples.length).toBeLessThan(10);
    expect(examples.at(-1)?.startsWith(`${examples.length}. packages/adapters/`)).toBe(true);

    const huge = outcome("src/a.ts", 1, `\`${"x".repeat(2_500)}\` left out`);
    const one = reportOf(verdictOf(found({ outcomes: [huge, huge], lines: 2 })));
    expect(one.slice(one.indexOf("The first of them:")).split("\n")).toEqual([
      "The first of them:",
      `1. src/a.ts:1 \`${"x".repeat(2_500)}\` left out`,
    ]);
  });

  it("end with the wrong changes shown, after what to do and every other reason to refuse the work", () => {
    const excused = (count: number) =>
      Array.from({ length: count }, (_, index) => ({
        file: "src/timer.ts",
        line: index + 1,
        reason: "duration: the timer only keeps the program from ending late",
      }));
    const unkinded = [{ file: "src/types.ts", line: 4, reason: "only the types need it" }];
    const closingWith = (outcomes: typeof many, excusedLines: number) => {
      const verdict = verdictOf(
        found({ outcomes, lines: outcomes.length, excused: excused(excusedLines), notTried: 1, unkinded }),
      );
      const report = reportOf(verdict);
      return report.slice(report.indexOf("Mutation: "));
    };
    const reasons = (excusedLines: number, most: number) => [
      "The work is refused: 1 wrong change that the change offers was not tried, and none may be. Split the change into smaller ones, or try it with a larger --most.",
      `The work is refused: ${excusedLines} lines say that no test can see them go wrong, and at most ${most} may in a change of this size. Test the ones that can be tested.`,
      "The work is refused: 1 line says that no test can see the line below go wrong, and not which kind of line that is. Say which kind of line each is, as `// unobservable: <kind>: <reason>`: quiet, encoding, duration, order, fence. A line that is there for the compiler is none of them: make the type say what is true and delete the line.",
    ];

    expect(
      closingWith([outcome("src/a.ts", 1, "`a();` left out")], 3)
        .split("\n")
        .slice(1),
    ).toEqual([
      ...reasons(3, 2),
      "The work is refused: 1 went unnoticed, on these lines:",
      "src/a.ts: 1",
      WHAT_TO_DO,
      "The first of them:",
      "1. src/a.ts:1 `a();` left out",
    ]);

    const short = Array.from({ length: 300 }, (_, index) =>
      outcome("src/a.ts", index + 1, `\`call(${index + 1});\` left out`),
    );
    const crowded = closingWith(short, 31);
    expect(crowded.length).toBeLessThanOrEqual(1_800);
    const lines = crowded.split("\n");
    expect(lines.slice(1, 8)).toEqual([
      ...reasons(31, 30),
      "The work is refused: 300 went unnoticed, on these lines:",
      "src/a.ts: 1-300",
      WHAT_TO_DO,
      "The first of them:",
    ]);
    const shown = lines.slice(8);
    expect(shown.length).toBeGreaterThan(1);
    expect(shown).toEqual(
      shown.map((_, index) => `${index + 1}. src/a.ts:${index + 1} \`call(${index + 1});\` left out`),
    );
  });

  it("take one more of them when it fits to the last character, and not when it is one too long", () => {
    const two = (second: string) => [
      outcome("src/a.ts", 1, "`a();` left out"),
      outcome("src/a.ts", 2, second),
    ];
    const closingOf = (second: string) => {
      const report = reportOf(verdictOf(found({ outcomes: two(second), lines: 2 })));
      return report.slice(report.indexOf("Mutation: "));
    };
    const short = closingOf("`b();` left out");
    const filling = "x".repeat(1_800 - short.length);

    const exact = closingOf(`\`b();\` left out${filling}`);
    expect(exact).toHaveLength(1_800);
    expect(exact.endsWith(`\n2. src/a.ts:2 \`b();\` left out${filling}`)).toBe(true);
    const over = closingOf(`\`b();\` left out${filling}x`);
    expect(over).not.toContain("\n2. src/a.ts:2");
    expect(over.endsWith("\nThe first of them:\n1. src/a.ts:1 `a();` left out")).toBe(true);
  });

  it("say one more file as one", () => {
    const seven = Array.from({ length: 7 }, (_, index) =>
      outcome(`src/file-${index}.ts`, 1, "`a();` left out"),
    );
    expect(reportOf(verdictOf(found({ outcomes: seven, lines: 7 })))).toContain(
      "\nsrc/file-5.ts: 1\nand 1 more file.\n",
    );
  });
});

describe("numbers as a short list", () => {
  it("joins the ones that follow each other, and keeps the others apart, in rising order and once each", () => {
    expect(ranges([22, 23, 30, 69, 70, 71, 75])).toBe("22-23, 30, 69-71, 75");
    expect(ranges([5, 3, 4, 4, 10, 1])).toBe("1, 3-5, 10");
    expect(ranges([7])).toBe("7");
    expect(ranges([7, 8])).toBe("7-8");
    expect(ranges([])).toBe("");
  });
});
