import { afterAll, describe, expect, it } from "vitest";
import type { Finding } from "../../finding.ts";
import { startTypeScriptParser } from "../../typescript-parser.ts";
import { MAX_WHY_REASON_CHARS, whyLineFindings } from "../why-lines.ts";

const parser = startTypeScriptParser();
afterAll(() => parser.stopCompiler());

const MEASURED =
  "// why: a cap of eight took 3.8 more rounds on average; measured in docs/measurements.md#the-cap-of-rounds";

const NAMED_CONSTANT = "const MAX_ROUNDS = 12;";

function readAnchorsOfFixtureMeasurements(): ReadonlySet<string> {
  return new Set(["the-cap-of-rounds"]);
}

function findNoMeasurements(): undefined {
  return undefined;
}

function failBecauseMeasurementsWereRead(): never {
  throw new Error("the measurements were read for a line that is refused before any heading is looked for");
}

function failBecauseTestsWereRead(): never {
  throw new Error("the tests were read for a line that names no test");
}

function whyLineFindingsIn(
  text: string,
  readAnchors: () => ReadonlySet<string> | undefined = readAnchorsOfFixtureMeasurements,
): Finding[] {
  return whyLineFindings(
    parser.parseSourceFile("fixture/rounds.ts", text),
    failBecauseTestsWereRead,
    readAnchors,
  );
}

function whyLineRulesRefusedIn(
  text: string,
  readAnchors: () => ReadonlySet<string> | undefined = readAnchorsOfFixtureMeasurements,
): string[] {
  return whyLineFindingsIn(text, readAnchors).map((finding) => `${finding.rule} at ${finding.where}`);
}

describe("a line that gives a reason that was measured", () => {
  it.each([
    ["a named constant", NAMED_CONSTANT],
    ["a named constant that is exported", "export const MAX_ROUNDS = 12;"],
    ["a named constant with its type written", "const MAX_ROUNDS: number = 12;"],
    ["a named constant with a digit in its name", "const MAX_ROUNDS_OF_STEP_2 = 12;"],
    ["a named constant of one word", "const ROUNDS = 12;"],
  ])("is let through right above %s, when a heading gives its anchor", (_what, code) => {
    expect(whyLineRulesRefusedIn(`const one = 1;\n${MEASURED}\n${code}\n`)).toEqual([]);
  });

  it("is let through above a named constant inside a function", () => {
    const text = `function climb(): number {\n  ${MEASURED}\n  ${NAMED_CONSTANT}\n  return MAX_ROUNDS;\n}\n`;

    expect(whyLineRulesRefusedIn(text)).toEqual([]);
  });

  it("is let through as the first line of a file", () => {
    expect(whyLineRulesRefusedIn(`${MEASURED}\n${NAMED_CONSTANT}\n`)).toEqual([]);
  });

  it("is let through when it also names a test, as a line that is held by that test", () => {
    const line =
      '// why: a cap of eight took more rounds; measured in docs/measurements.md#nowhere; held by "caps the rounds"';
    const findings = whyLineFindings(
      parser.parseSourceFile("fixture/rounds.ts", `${line}\nconst two = 2;\n`),
      () => ({ alwaysRun: new Set(["caps the rounds"]), runOnACondition: new Set<string>() }),
      failBecauseMeasurementsWereRead,
    );

    expect(findings).toEqual([]);
  });
});

describe("the place of a reason that was measured", () => {
  it("is right above a named constant, and the refusal says that elsewhere a reason needs its test", () => {
    expect(
      whyLineFindingsIn(`${MEASURED}\nconst maxRounds = 12;\n`, failBecauseMeasurementsWereRead),
    ).toEqual([
      {
        rule: "boros/why-line-constant",
        where: "fixture/rounds.ts:1",
        problem:
          "A reason that is measured in docs/measurements.md is accepted only on the line right above the declaration of a named constant, an UPPER_SNAKE_CASE const.",
        fix: 'Anywhere else a reason needs its test: end the line with held by "<the name of a test>", naming a test that fails when the code is made the simpler way, or give the measured value a named constant and put the line right above it.',
      },
    ]);
  });

  it.each([
    ["a constant with a name in camel case", "const maxRounds = 12;"],
    ["a constant whose name only starts in upper case", "const Max_ROUNDS = 12;"],
    ["a constant whose name only ends in upper case", "const max_ROUNDS = 12;"],
    ["an exported constant with a name in camel case", "export const maxRounds = 12;"],
    ["a variable with the name of a constant", "let MAX_ROUNDS = 12;"],
    ["an exported variable with the name of a constant", "export let MAX_ROUNDS = 12;"],
    ["a function with the name of a constant", "function MAX_ROUNDS() {}"],
    ["a constant that is only declared", "declare const MAX_ROUNDS: number;"],
    ["an enumeration", "const enum MAX_ROUNDS {}"],
    ["constants taken out of a list", "const [MAX_ROUNDS] = [12];"],
    ["a use of a named constant", "climb(MAX_ROUNDS);"],
    ["a type", "export type MAX_ROUNDS = 12;"],
  ])("is refused above %s", (_what, code) => {
    expect(whyLineRulesRefusedIn(`${MEASURED}\n${code}\n`, failBecauseMeasurementsWereRead)).toEqual([
      "boros/why-line-constant at fixture/rounds.ts:1",
    ]);
  });

  it("is refused above the word const with no name after it", () => {
    expect(whyLineRulesRefusedIn(`${MEASURED}\nconst`, failBecauseMeasurementsWereRead)).toEqual([
      "boros/why-line-constant at fixture/rounds.ts:1",
    ]);
  });

  it.each([
    ["at the end of a line of code", `const one = 1; ${MEASURED}\n${NAMED_CONSTANT}\n`, 1],
    ["above an empty line", `${MEASURED}\n\n${NAMED_CONSTANT}\n`, 1],
    ["below a comment", `// a note\n${MEASURED}\n${NAMED_CONSTANT}\n`, 2],
    ["on the last line of a file", `${NAMED_CONSTANT}\n${MEASURED}\n`, 2],
  ])("is refused %s as any reason line is", (_where, text, line) => {
    expect(whyLineRulesRefusedIn(text, failBecauseMeasurementsWereRead)).toEqual([
      `boros/why-line-place at fixture/rounds.ts:${line}`,
    ]);
  });
});

describe("the heading that a measured reason points at", () => {
  it("must be in the measurements, and the refusal says how its anchor is written", () => {
    const line =
      "// why: a cap of eight took more rounds; measured in docs/measurements.md#a-heading-nobody-wrote";

    expect(whyLineFindingsIn(`const one = 1;\n${line}\n${NAMED_CONSTANT}\n`)).toEqual([
      {
        rule: "boros/why-line-measurement",
        where: "fixture/rounds.ts:2",
        problem: 'No heading of docs/measurements.md gives the anchor "a-heading-nobody-wrote".',
        fix: "Write the measurement under a heading of docs/measurements.md, and write the anchor here as GitHub makes it from that heading: lower case, a hyphen for each space, punctuation dropped, and -1, -2 after the anchor of a heading that repeats an earlier one.",
      },
    ]);
  });

  it.each([
    ["a part of an anchor", "the-cap"],
    ["an anchor and more", "the-cap-of-rounds-1"],
    ["an anchor in upper case", "The-Cap-Of-Rounds"],
  ])("is not found by %s", (_what, anchor) => {
    const line = `// why: a cap of eight took more rounds; measured in docs/measurements.md#${anchor}`;

    expect(whyLineRulesRefusedIn(`${line}\n${NAMED_CONSTANT}\n`)).toEqual([
      "boros/why-line-measurement at fixture/rounds.ts:1",
    ]);
  });

  it("cannot be found when the measurements are missing, and the refusal says so", () => {
    expect(whyLineFindingsIn(`${MEASURED}\n${NAMED_CONSTANT}\n`, findNoMeasurements)).toEqual([
      {
        rule: "boros/why-line-measurement",
        where: "fixture/rounds.ts:1",
        problem: "docs/measurements.md was not found, so no measurement can hold this reason.",
        fix: "Write the measurement under a heading of docs/measurements.md and point this line at that heading. A number that was never measured gets no reason line: delete the line.",
      },
    ]);
  });
});

describe("the form of a reason that was measured", () => {
  it.each([
    ["has no reason", "// why: ; measured in docs/measurements.md#the-cap-of-rounds"],
    ["has no anchor", "// why: a reason; measured in docs/measurements.md#"],
    ["names the measurements and no heading", "// why: a reason; measured in docs/measurements.md"],
    [
      "goes on after the anchor",
      "// why: a reason; measured in docs/measurements.md#the-cap-of-rounds always",
    ],
    [
      "puts the anchor between quotes",
      '// why: a reason; measured in docs/measurements.md#"the-cap-of-rounds"',
    ],
    ["points at another document", "// why: a reason; measured in docs/architecture.md#the-cap-of-rounds"],
    [
      "points at a document of another folder",
      "// why: a reason; measured in measurements.md#the-cap-of-rounds",
    ],
    [
      "points at a document of another kind",
      "// why: a reason; measured in docs/measurementsXmd#the-cap-of-rounds",
    ],
    [
      "has no semicolon before the pointer",
      "// why: a reason measured in docs/measurements.md#the-cap-of-rounds",
    ],
  ])("is refused when the line %s", (_what, line) => {
    expect(whyLineRulesRefusedIn(`${line}\n${NAMED_CONSTANT}\n`, failBecauseMeasurementsWereRead)).toEqual([
      "boros/why-line-form at fixture/rounds.ts:1",
    ]);
  });

  it("lets a reason be as long as the limit, and refuses one character more", () => {
    const lineWithReasonOf = (chars: number) =>
      `// why: ${"r".repeat(chars)}; measured in docs/measurements.md#the-cap-of-rounds\n${NAMED_CONSTANT}\n`;

    expect(whyLineRulesRefusedIn(lineWithReasonOf(MAX_WHY_REASON_CHARS))).toEqual([]);
    expect(whyLineRulesRefusedIn(lineWithReasonOf(MAX_WHY_REASON_CHARS + 1))).toEqual([
      "boros/why-line-form at fixture/rounds.ts:1",
    ]);
  });
});
