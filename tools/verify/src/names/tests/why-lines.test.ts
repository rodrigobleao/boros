import { afterAll, describe, expect, it } from "vitest";
import { startTypeScriptParser } from "../../typescript-parser.ts";
import type { TitlesOfTests } from "../test-titles.ts";
import { MAX_WHY_REASON_CHARS, whyLineFindings } from "../why-lines.ts";

const parser = startTypeScriptParser();
afterAll(() => parser.stopCompiler());

const HELD =
  '// why: a rebase outlives the process that started it; held by "keeps the branch when the process dies"';

function readTitlesOfFixtureTests(): TitlesOfTests {
  return {
    alwaysRun: new Set(["keeps the branch when the process dies"]),
    runOnACondition: new Set(["starts a container where docker is there"]),
  };
}

function failBecauseTestsWereRead(): never {
  throw new Error("the tests were read for a line that is refused before any test is looked for");
}

function failBecauseMeasurementsWereRead(): never {
  throw new Error("the measurements were read for a line that points at none");
}

function whyLineRulesRefusedIn(
  text: string,
  readTitles: () => TitlesOfTests = readTitlesOfFixtureTests,
): string[] {
  return whyLineFindings(
    parser.parseSourceFile("fixture/replant.ts", text),
    readTitles,
    failBecauseMeasurementsWereRead,
  ).map((finding) => `${finding.rule} at ${finding.where}`);
}

describe("a line that gives a reason held by a test", () => {
  it("is let through alone on its line, right above code, when the test it names runs", () => {
    expect(whyLineRulesRefusedIn(`const one = 1;\n${HELD}\nconst two = 2;\n`)).toEqual([]);
  });

  it("is let through as the first line of a file", () => {
    expect(whyLineRulesRefusedIn(`${HELD}\nconst two = 2;\n`)).toEqual([]);
  });

  it("is let through twice with the same test, above two pieces of code", () => {
    expect(whyLineRulesRefusedIn(`${HELD}\nconst one = 1;\n${HELD}\nconst two = 2;\n`)).toEqual([]);
  });

  it("leaves every other comment to the check of comments", () => {
    expect(
      whyLineRulesRefusedIn("// a note\nconst one = 1; /* why: in a block */\n", failBecauseTestsWereRead),
    ).toEqual([]);
  });
});

describe("the form of such a line", () => {
  it("is refused when it is not the whole form, and the refusal writes both forms out", () => {
    const text = "// why: a rebase outlives the process that started it\nconst two = 2;\n";

    expect(
      whyLineFindings(
        parser.parseSourceFile("fixture/replant.ts", text),
        failBecauseTestsWereRead,
        failBecauseMeasurementsWereRead,
      ),
    ).toEqual([
      {
        rule: "boros/why-line-form",
        where: "fixture/replant.ts:1",
        problem:
          'A line that starts "// why:" reads exactly: // why: <one sentence of at most 200 characters>; held by "<the name of a test>". Right above a named constant it may end instead: ; measured in docs/measurements.md#<the anchor of a heading>.',
        fix: "Write the reason, and the name of the test or the anchor of the measurement, in exactly that form, on one line.",
      },
    ]);
  });

  it.each([
    ["has no reason", '// why: ; held by "keeps the branch when the process dies"'],
    ["has only spaces for a reason", '// why:    ; held by "keeps the branch when the process dies"'],
    ["has no space after the colon", '// why:a reason; held by "keeps the branch when the process dies"'],
    ["names an empty test", '// why: a reason; held by ""'],
    [
      "does not close the name of the test",
      '// why: a reason; held by "keeps the branch when the process dies',
    ],
    [
      "goes on after the name of the test",
      '// why: a reason; held by "keeps the branch when the process dies" always',
    ],
    ["names the test without quotes", "// why: a reason; held by keeps the branch when the process dies"],
  ])("is refused when the line %s", (_what, line) => {
    expect(whyLineRulesRefusedIn(`${line}\nconst two = 2;\n`, failBecauseTestsWereRead)).toEqual([
      "boros/why-line-form at fixture/replant.ts:1",
    ]);
  });

  it("lets a reason be as long as the limit, and refuses one character more", () => {
    const lineWithReasonOf = (chars: number) =>
      `// why: ${"r".repeat(chars)}; held by "keeps the branch when the process dies"\nconst two = 2;\n`;

    expect(whyLineRulesRefusedIn(lineWithReasonOf(MAX_WHY_REASON_CHARS))).toEqual([]);
    expect(whyLineRulesRefusedIn(lineWithReasonOf(MAX_WHY_REASON_CHARS + 1))).toEqual([
      "boros/why-line-form at fixture/replant.ts:1",
    ]);
  });

  it("holds the limit at two hundred characters", () => {
    expect(MAX_WHY_REASON_CHARS).toBe(200);
  });
});

describe("the place of such a line", () => {
  it("is refused at the end of a line of code, and the refusal says where it stands", () => {
    const text = `const one = 1; ${HELD}\nconst two = 2;\n`;

    expect(
      whyLineFindings(
        parser.parseSourceFile("fixture/replant.ts", text),
        failBecauseTestsWereRead,
        failBecauseMeasurementsWereRead,
      ),
    ).toEqual([
      {
        rule: "boros/why-line-place",
        where: "fixture/replant.ts:1",
        problem:
          'A "// why:" line stands alone on its line, right above the code it explains, with no comment above or below it.',
        fix: "Keep the reason to this one line and put it on the line right above the code.",
      },
    ]);
  });

  it("is refused for both of two such lines one above the other", () => {
    expect(
      whyLineRulesRefusedIn(`const one = 1;\n${HELD}\n${HELD}\nconst two = 2;\n`, failBecauseTestsWereRead),
    ).toEqual([
      "boros/why-line-place at fixture/replant.ts:2",
      "boros/why-line-place at fixture/replant.ts:3",
    ]);
  });

  it.each([
    ["below a line comment", `// a note\n${HELD}\nconst two = 2;\n`, 2],
    ["below a block comment", `/* a note */\n${HELD}\nconst two = 2;\n`, 2],
    ["above a line comment", `${HELD}\n// unobservable: the order changes no result\nconst two = 2;\n`, 1],
    ["above a block comment", `${HELD}\n/* a note */ const two = 2;\n`, 1],
    ["above an empty line", `${HELD}\n\nconst two = 2;\n`, 1],
    ["on the last line of a file", `const one = 1;\n${HELD}\n`, 2],
    ["at the very end of a file", `const one = 1;\n${HELD}`, 2],
  ])("is refused %s", (_where, text, line) => {
    expect(whyLineRulesRefusedIn(text, failBecauseTestsWereRead)).toEqual([
      `boros/why-line-place at fixture/replant.ts:${line}`,
    ]);
  });
});

describe("the test that such a line names", () => {
  it("must be among the tests that run, and the refusal says what the test is for", () => {
    const text = '// why: a rebase outlives its process; held by "a test nobody wrote"\nconst two = 2;\n';

    expect(
      whyLineFindings(
        parser.parseSourceFile("fixture/replant.ts", text),
        readTitlesOfFixtureTests,
        failBecauseMeasurementsWereRead,
      ),
    ).toEqual([
      {
        rule: "boros/why-line-test",
        where: "fixture/replant.ts:1",
        problem: 'The test named "a test nobody wrote" was not found among the tests that run.',
        fix: "The reason must be held by a test that fails when the code is made the simpler way: write that test, or name it here exactly as its title is written.",
      },
    ]);
  });

  it("is looked for by its whole name", () => {
    const text = '// why: a rebase outlives its process; held by "keeps the branch"\nconst two = 2;\n';

    expect(whyLineRulesRefusedIn(text)).toEqual(["boros/why-line-test at fixture/replant.ts:1"]);
  });

  it("must run on every machine, and the refusal says that it stands under a condition", () => {
    const text =
      '// why: a container outlives its run; held by "starts a container where docker is there"\nconst two = 2;\n';

    expect(
      whyLineFindings(
        parser.parseSourceFile("fixture/replant.ts", text),
        readTitlesOfFixtureTests,
        failBecauseMeasurementsWereRead,
      ),
    ).toEqual([
      {
        rule: "boros/why-line-test",
        where: "fixture/replant.ts:1",
        problem:
          'The test named "starts a container where docker is there" runs only on some machines: it stands under skipIf or runIf.',
        fix: "Name a test that runs on every machine, or move the test that holds the reason out of its conditional group.",
      },
    ]);
  });

  it("is let through when one test of that name runs on every machine and another only on some", () => {
    const text = `${HELD}\nconst two = 2;\n`;
    const titles = (): TitlesOfTests => ({
      alwaysRun: new Set(["keeps the branch when the process dies"]),
      runOnACondition: new Set(["keeps the branch when the process dies"]),
    });

    expect(whyLineRulesRefusedIn(text, titles)).toEqual([]);
  });
});
