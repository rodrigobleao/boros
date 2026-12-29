import { describe, expect, it } from "vitest";
import { MAX_GROWN_CLOSING_CHARS } from "../constants.ts";
import { found, noticed, outcome, SEED_GIVEN } from "../testing/found.ts";
import { reportOf, verdictOf } from "../verdict/verdict.ts";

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
      SEED_GIVEN,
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
      SEED_GIVEN,
      "3 wrong changes are in code that no test file run here reaches. That refuses nothing here, and the forge, which runs the test files left out, judges it: src/serve.ts:7, src/watch.ts:9",
    ]);
  });

  it("do not hide one that a test which ran here let pass: that one refuses the work, and is counted alone", () => {
    const loose = outcome("src/price.ts", 3, "`round();` left out");
    const outcomes = [...noticed(2), loose, unjudged("src/serve.ts", 7)];
    const verdict = verdictOf(found({ outcomes, lines: 4 }));
    expect(verdict.passes).toBe(false);
    expect(verdict.unnoticed).toEqual([loose]);
    expect(closingOf(reportOf(verdict)).split("\n")).toEqual([
      "Mutation: 3 wrong changes were made to the lines of this change, one at a time, and a test noticed 2. Every one has to be noticed. 1 more was not judged here.",
      SEED_GIVEN,
      "1 wrong change is in code that no test file run here reaches. That refuses nothing here, and the forge, which runs the test files left out, judges it: src/serve.ts:7",
      "The work is refused: 1 went unnoticed.",
      expect.stringMatching(/^For each one, make that change by hand, .* which a reviewer reads\.$/),
      "The mutation gate refused these lines of the change:",
      "src/price.ts:3 `round();` left out",
    ]);
  });
});

describe("the closing lines when test files were not run", () => {
  const fileNamed = (index: number) => `packages/adapters/some-long-adapter-name/src/file-number-${index}.ts`;
  const loose = Array.from({ length: 300 }, (_, index) =>
    outcome(fileNamed(index % 9), 10 + index * 2, `\`const value = callNumber(${index});\` left out`),
  );
  const left = Array.from({ length: 300 }, (_, index) => unjudged(fileNamed(index % 9), 11 + index * 2));
  const notRun = Array.from({ length: 40 }, (_, index) => `packages/cli/src/scenario-${index}.test.ts`);

  it("say it beside as many of the refused lines as have room, and count the others", () => {
    const closing = closingOf(
      reportOf(verdictOf(found({ outcomes: [...loose, ...left], lines: 600, notRun }))),
    );
    expect(closing.length).toBeLessThanOrEqual(MAX_GROWN_CLOSING_CHARS);
    expect(closing).toContain("\n40 test files were not run, since mutation.json names");
    expect(closing).toContain("The forge runs what was left out: packages/cli/src/scenario-0.test.ts, ");
    expect(closing).toContain("\n300 wrong changes are in code that no test file run here reaches.");
    const lines = closing.split("\n");
    const told = lines.slice(lines.indexOf("The mutation gate refused these lines of the change:") + 1);
    expect(told.length).toBeGreaterThan(50);
    expect(lines).toContain(
      `${300 - told.length} refused lines are left out of the list below for want of room: the list further up in the output has all of them.`,
    );
  });
});
