import { describe, expect, it } from "vitest";
import { MAX_CLOSING_CHARS } from "./constants.ts";
import { found, noticed, outcome } from "./testing/found.ts";
import { reportOf, verdictOf } from "./verdict.ts";

const unjudged = (file: string, line: number) => outcome(file, line, "`listen();` left out", "unjudged");

function closingOf(report: string): string {
  return report.slice(report.indexOf("Mutation: "));
}

describe("test files that were not run inside a run", () => {
  it("are counted and named in the closing lines, which say that the forge runs them, and refuse nothing", () => {
    const notRun = ["src/serve.test.ts", "src/watch.test.ts"];
    const verdict = verdictOf(found({ outcomes: noticed(2), lines: 2, notRun }));
    expect(verdict.passes).toBe(true);
    expect(reportOf(verdict).split("\n")).toEqual([
      "These test files cannot pass inside a run. They were not run here, and the forge runs them:",
      "src/serve.test.ts",
      "src/watch.test.ts",
      "",
      "Mutation: 2 wrong changes were made to the lines of this change, one at a time, and a test noticed every one.",
      "2 test files were not run, since mutation.json names what cannot pass inside a run. The forge runs what was left out: src/serve.test.ts, src/watch.test.ts",
    ]);
    const one = verdictOf(found({ outcomes: noticed(1), lines: 1, notRun: ["src/serve.test.ts"] }));
    expect(reportOf(one).split("\n").at(-1)).toBe(
      "1 test file was not run, since mutation.json names what cannot pass inside a run. The forge runs what was left out: src/serve.test.ts",
    );
  });
});

describe("wrong changes that nothing here could judge", () => {
  it("are named apart, each line once in the closing lines, and do not refuse the work", () => {
    const outcomes = [
      ...noticed(2),
      unjudged("src/serve.ts", 7),
      unjudged("src/serve.ts", 7),
      unjudged("src/watch.ts", 9),
    ];
    const verdict = verdictOf(found({ outcomes, lines: 4 }));
    expect(verdict.passes).toBe(true);
    expect(verdict.unnoticed).toEqual([]);
    expect(reportOf(verdict).split("\n")).toEqual([
      "Wrong changes in code that no test file run here reaches, which only the forge can judge:",
      "src/serve.ts:7 `listen();` left out",
      "src/serve.ts:7 `listen();` left out",
      "src/watch.ts:9 `listen();` left out",
      "",
      "Mutation: 2 wrong changes were made to the lines of this change, one at a time, and a test noticed every one. 3 more were not judged here.",
      "3 wrong changes are in code that no test file run here reaches. That refuses nothing here, and the forge, which runs the test files left out, judges it: src/serve.ts:7, src/watch.ts:9",
    ]);
  });

  it("do not hide one that a test which ran here let pass: that one refuses the work, and is counted alone", () => {
    const loose = outcome("src/price.ts", 3, "`round();` left out");
    const outcomes = [...noticed(2), loose, unjudged("src/serve.ts", 7)];
    const verdict = verdictOf(found({ outcomes, lines: 4 }));
    expect(verdict.passes).toBe(false);
    expect(verdict.unnoticed).toEqual([loose]);
    const closing = closingOf(reportOf(verdict)).split("\n");
    expect(closing.slice(0, 4)).toEqual([
      "Mutation: 3 wrong changes were made to the lines of this change, one at a time, and a test noticed 2. Every one has to be noticed. 1 more was not judged here.",
      "1 wrong change is in code that no test file run here reaches. That refuses nothing here, and the forge, which runs the test files left out, judges it: src/serve.ts:7",
      "The work is refused: 1 went unnoticed, on these lines:",
      "src/price.ts: 3",
    ]);
    expect(closing.slice(-2)).toEqual(["The first of them:", "1. src/price.ts:3 `round();` left out"]);
  });
});

describe("the closing lines when test files were not run", () => {
  const fileNamed = (index: number) => `packages/adapters/some-long-adapter-name/src/file-number-${index}.ts`;
  const loose = Array.from({ length: 300 }, (_, index) =>
    outcome(fileNamed(index % 9), 10 + index * 2, `\`const value = callNumber(${index});\` left out`),
  );
  const left = Array.from({ length: 300 }, (_, index) => unjudged(fileNamed(index % 9), 11 + index * 2));
  const notRun = Array.from({ length: 40 }, (_, index) => `packages/cli/src/scenario-${index}.test.ts`);

  it("fit whole in what a gate keeps, naming fewer files of unnoticed changes when they would not", () => {
    const closing = closingOf(
      reportOf(verdictOf(found({ outcomes: [...loose, ...left], lines: 600, notRun }))),
    );
    expect(closing.length).toBeLessThanOrEqual(MAX_CLOSING_CHARS);
    expect(closing).toContain("\n40 test files were not run, since mutation.json names");
    expect(closing).toContain("The forge runs what was left out: packages/cli/src/scenario-0.test.ts, ");
    expect(closing).toContain("\n300 wrong changes are in code that no test file run here reaches.");
    const lines = closing.split("\n");
    const from = lines.indexOf("The work is refused: 300 went unnoticed, on these lines:") + 1;
    const named = lines.slice(
      from,
      lines.findIndex((line) => line.startsWith("For each one, ")),
    );
    expect(named.length).toBeGreaterThan(2);
    expect(named.length).toBeLessThan(7);
    expect(named.at(-1)).toBe(`and ${9 - (named.length - 1)} more files.`);
  });

  it("name one more of those files when it fits to the last character, and not when it is one too long", () => {
    const closingFor = (shown: string) => {
      const outcomes = [outcome("src/a.ts", 1, shown), outcome("src/b.ts", 2, "`b();` left out")];
      return closingOf(reportOf(verdictOf(found({ outcomes, lines: 2 }))));
    };
    const second = "\n2. src/b.ts:2 `b();` left out";
    const room = MAX_CLOSING_CHARS - closingFor("").replace(second, "").length;
    const exact = closingFor("x".repeat(room));
    expect(exact).toHaveLength(MAX_CLOSING_CHARS);
    expect(exact).toContain("\nsrc/a.ts: 1\nsrc/b.ts: 2\nFor each one, ");
    expect(closingFor("x".repeat(room + 1))).toContain("\nsrc/a.ts: 1\nand 1 more file.\nFor each one, ");
    expect(closingFor("x".repeat(MAX_CLOSING_CHARS))).toContain(
      "\nsrc/a.ts: 1\nand 1 more file.\nFor each one, ",
    );
  });
});
