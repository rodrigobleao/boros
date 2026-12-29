import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { patternsOfBlockForPrefix } from "../names/function-size-list.ts";
import { functionSizeFindingsOnLines } from "../names/function-size-of-change.ts";
import { PLANNED_SWEEP_ORDER } from "../names/swept.ts";
import { namesNotCommentsFindings } from "../names-not-comments.ts";
import { SENTENCE_OF_A_LINE_THE_CHANGE_TOUCHES } from "../names-not-comments-of-change.ts";

const LINES_AT_THE_LIMIT = 40;
const LINES_PAST_THE_LIMIT_OF_A_TEST_FILE = 60;
const MORE_FUNCTIONS_THAN_BIOME_SHOWS_BY_ITSELF = 21;

function writeFunctionOfLines(name: string, lines: number): string[] {
  const body = Array.from({ length: lines }, (_, index) => `  const value${index} = ${index};`);
  return [`export function ${name}(): void {`, ...body, "}"];
}

const TEXT_OF_EACH_FIXTURE_PATH: Record<string, string> = {
  "biome.json": JSON.stringify({
    files: { includes: ["**", "!lint-rules/fixtures"] },
    overrides: PLANNED_SWEEP_ORDER.map((prefix) => ({
      includes: patternsOfBlockForPrefix(prefix),
      linter: {
        rules: {
          complexity: {
            noExcessiveLinesPerFunction: {
              level: "off",
              options: { maxLines: LINES_AT_THE_LIMIT, skipBlankLines: true },
            },
          },
        },
      },
    })),
  }),
  "docs/measurements.md": "# Measurements\n\n## The cap of rounds\n\nA cap of eight took longer.\n",
  "packages/cli/src/added.ts": [
    "// a comment the change adds",
    "export const ONE = 1;",
    "// a comment the change leaves alone",
    "export const TWO = 2;",
    "// unobservable: the order of the keys changes no result",
    "export const THREE = 3;",
    '// why: a store may be asked twice; held by "gives the same answer when asked again"',
    "export const FOUR = 4;",
    '// why: no test has this name; held by "a test that is nowhere"',
    "export const FIVE = 5;",
    "// why: a cap of eight took longer; measured in docs/measurements.md#the-cap-of-rounds",
    "export const MAX_ROUNDS = 12;",
    "export function get(at: number): number {",
    "  return at;",
    "}",
    "export function opened(): void {}",
    "export function openGate(): void {}",
    "export function forgotten(): void {}",
    "",
  ].join("\n"),
  "packages/kernel/src/gate.ts": "export function openGate(): void {}\n",
  "packages/cli/src/reasons.test.ts": [
    "// arrange",
    "function arrange(): void {}",
    'it("gives the same answer when asked again", () => arrange());',
    "",
  ].join("\n"),
  "packages/cli/src/script.mjs": "#!/usr/bin/env node\nexport const one = 1;\n",
  "lint-rules/fixtures/delay.ts": "export const delay = 250; // expect: boros/no-loose-number\n",
  "tools/verify/src/swept.ts": "// a comment in swept code\nexport const one = 1;\n",
  "packages/cli/src/long.ts": [
    ...writeFunctionOfLines("buildLongValues", LINES_AT_THE_LIMIT + 1),
    ...writeFunctionOfLines("buildValuesAtTheLimit", LINES_AT_THE_LIMIT),
    ...writeFunctionOfLines("buildOldLongValues", LINES_AT_THE_LIMIT + 1),
    "",
  ].join("\n"),
  "packages/cli/src/long.test.ts": [
    ...writeFunctionOfLines("buildLongCase", LINES_PAST_THE_LIMIT_OF_A_TEST_FILE),
    "",
  ].join("\n"),
  "packages/cli/src/many.ts": [
    ...Array.from({ length: MORE_FUNCTIONS_THAN_BIOME_SHOWS_BY_ITSELF }, (_, index) =>
      writeFunctionOfLines(`buildLongValues${index}`, LINES_AT_THE_LIMIT + 1),
    ).flat(),
    "",
  ].join("\n"),
  "packages/cli/src/testing/long.ts": [
    ...writeFunctionOfLines("buildLongContract", LINES_AT_THE_LIMIT + 1),
    "",
  ].join("\n"),
  "packages/cli/src/broken.ts": "export function buildBroken( {\n",
  "notes.md": "// a file that holds no code\n",
};

const FIRST_LINE_OF_FUNCTION_AT_THE_LIMIT = LINES_AT_THE_LIMIT + 4;
const BODY_LINE_OF_OLD_LONG_FUNCTION = 2 * LINES_AT_THE_LIMIT + 7;

const fixtureRoot = mkdtempSync(join(tmpdir(), "boros-verify-names-of-change-"));
const roots = [fixtureRoot];
afterAll(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
});

for (const [path, text] of Object.entries(TEXT_OF_EACH_FIXTURE_PATH)) {
  mkdirSync(join(fixtureRoot, path, ".."), { recursive: true });
  writeFileSync(join(fixtureRoot, path), text);
}

function patchTouchingLines(linesOfEachPath: Record<string, readonly number[]>): string {
  return Object.entries(linesOfEachPath)
    .map(([path, lines]) =>
      [
        `diff --git a/${path} b/${path}`,
        `--- a/${path}`,
        `+++ b/${path}`,
        ...lines.flatMap((line) => [`@@ -${line},0 +${line} @@`, "+a line of the change"]),
      ].join("\n"),
    )
    .join("\n");
}

function findingsOfChange(
  linesOfEachPath: Record<string, readonly number[]>,
  paths: readonly string[] = Object.keys(TEXT_OF_EACH_FIXTURE_PATH),
  sweptPathPrefixes: readonly string[] = [],
) {
  return namesNotCommentsFindings(
    { root: fixtureRoot, paths },
    sweptPathPrefixes,
    [],
    patchTouchingLines(linesOfEachPath),
  );
}

function placesRefusedInChange(linesOfEachPath: Record<string, readonly number[]>): string[] {
  return findingsOfChange(linesOfEachPath).map((finding) => `${finding.rule} at ${finding.where}`);
}

describe("the rule of names and no comments, on the lines a change touches outside swept code", () => {
  it("refuses what the change adds and leaves to the sweep the lines it does not touch", () => {
    expect(
      placesRefusedInChange({
        "packages/cli/src/added.ts": [1, 5, 7, 9, 11, 13, 16, 17],
        "packages/cli/src/reasons.test.ts": [1, 2],
      }),
    ).toEqual([
      "boros/no-comment at packages/cli/src/added.ts:1",
      "boros/no-comment at packages/cli/src/reasons.test.ts:1",
      "boros/why-line-test at packages/cli/src/added.ts:9",
      "boros/function-name-says-nothing at packages/cli/src/added.ts:13",
      "boros/parameter-name at packages/cli/src/added.ts:13",
      "boros/function-name-one-word at packages/cli/src/added.ts:16",
      "boros/function-name-taken at packages/cli/src/added.ts:17",
    ]);
  });

  it("says the rule, the way out, and that the line is held because the change adds it", () => {
    expect(findingsOfChange({ "packages/cli/src/added.ts": [1, 17] })).toEqual([
      {
        rule: "boros/no-comment",
        where: "packages/cli/src/added.ts:1",
        problem: `This is a comment, and the code of boros carries none but the kinds a program reads. ${SENTENCE_OF_A_LINE_THE_CHANGE_TOUCHES}`,
        fix: 'Say it in a name, in a test, in the contract suite of a port or in docs/architecture.md, as .claude/skills/names-not-comments/SKILL.md tells under "Removing a comment".',
      },
      {
        rule: "boros/function-name-taken",
        where: "packages/cli/src/added.ts:17",
        problem: `The function name openGate is also declared at packages/kernel/src/gate.ts:1. ${SENTENCE_OF_A_LINE_THE_CHANGE_TOUCHES}`,
        fix: "One meaning has one name in the whole repository. Merge first: if the functions do the same thing, keep the one that both may import and delete the other. Then rename only what is left, each for what only it does.",
      },
    ]);
    expect(SENTENCE_OF_A_LINE_THE_CHANGE_TOUCHES).toBe(
      "The rule holds for this line because the change under review adds or changes it, though its package is not swept yet.",
    );
  });

  it("lets through a shebang, a mark of a lint fixture and a one-word name in a test file", () => {
    expect(
      placesRefusedInChange({
        "packages/cli/src/script.mjs": [1],
        "lint-rules/fixtures/delay.ts": [1],
        "packages/cli/src/reasons.test.ts": [2, 3],
      }),
    ).toEqual([]);
    expect(placesRefusedInChange({ "lint-rules/fixtures/delay.ts": [1] })).toEqual([]);
  });

  it("refuses a line of swept code once, as swept code, and reads nothing for a path that is no code", () => {
    expect(
      findingsOfChange(
        { "tools/verify/src/swept.ts": [1], "notes.md": [1] },
        ["biome.json", "notes.md", "tools/verify/src/swept.ts"],
        ["tools/verify/"],
      )
        .filter((finding) => finding.where !== "biome.json")
        .map((finding) => `${finding.where}: ${finding.problem}`),
    ).toEqual([
      "tools/verify/src/swept.ts:1: This is a comment, and the code of boros carries none but the kinds a program reads.",
    ]);
  });

  it("reads no file of code when the change touches none, nor a file that the change took away", () => {
    const paths = ["biome.json", "notes.md", "packages/cli/src/missing.ts"];

    expect(
      findingsOfChange({ "notes.md": [1], "packages/cli/src/gone.ts": [1] }, paths).map(
        (finding) => finding.rule,
      ),
    ).toEqual([]);
  });

  it("holds nothing but the swept code when there is no change under review", () => {
    const paths = ["biome.json", "packages/cli/src/added.ts", "packages/cli/src/missing.ts"];

    expect(namesNotCommentsFindings({ root: fixtureRoot, paths }, [])).toEqual([]);
  });
});

describe("the size of a function that a change adds outside swept code", () => {
  it("refuses a new function longer than Biome allows, with the count Biome gives", () => {
    expect(
      findingsOfChange({ "packages/cli/src/long.ts": [1, FIRST_LINE_OF_FUNCTION_AT_THE_LIMIT] }),
    ).toEqual([
      {
        rule: "boros/function-size",
        where: "packages/cli/src/long.ts:1",
        problem: `This function has too many lines (${LINES_AT_THE_LIMIT + 1}). Maximum allowed is ${LINES_AT_THE_LIMIT}. Biome counts the lines of the function that starts here, blank lines left out. ${SENTENCE_OF_A_LINE_THE_CHANGE_TOUCHES}`,
        fix: 'Split the function where a part has a name of its own, as .claude/skills/names-not-comments/SKILL.md tells under "Splitting a function".',
      },
    ]);
  });

  it("leaves a long function whose first line the change does not touch, and code Biome cannot read", () => {
    expect(
      placesRefusedInChange({
        "packages/cli/src/long.ts": [BODY_LINE_OF_OLD_LONG_FUNCTION],
        "packages/cli/src/broken.ts": [1, 2],
      }),
    ).toEqual([]);
  });

  it("refuses every long function the change adds, however many there are", () => {
    const firstLines = Array.from(
      { length: MORE_FUNCTIONS_THAN_BIOME_SHOWS_BY_ITSELF },
      (_, index) => index * (LINES_AT_THE_LIMIT + 3) + 1,
    );

    expect(
      findingsOfChange({ "packages/cli/src/many.ts": firstLines }).map((finding) => finding.where),
    ).toEqual(firstLines.map((line) => `packages/cli/src/many.ts:${line}`));
  });

  it("leaves long functions in test files and in testing folders", () => {
    expect(
      placesRefusedInChange({
        "packages/cli/src/long.test.ts": [1],
        "packages/cli/src/testing/long.ts": [1],
      }),
    ).toEqual([]);
    expect(placesRefusedInChange({ "packages/cli/src/long.test.ts": [1] })).toEqual([]);
    expect(
      placesRefusedInChange({ "packages/cli/src/long.ts": [1], "packages/cli/src/long.test.ts": [1] }),
    ).toEqual(["boros/function-size at packages/cli/src/long.ts:1"]);
  });
});

describe("a repository whose configuration Biome cannot read", () => {
  it("stops the check with what Biome said", () => {
    const brokenRoot = mkdtempSync(join(tmpdir(), "boros-verify-names-of-change-broken-"));
    roots.push(brokenRoot);
    const touched = "packages/cli/src/long.ts";
    mkdirSync(join(brokenRoot, touched, ".."), { recursive: true });
    writeFileSync(join(brokenRoot, touched), TEXT_OF_EACH_FIXTURE_PATH[touched] ?? "");
    writeFileSync(join(brokenRoot, "biome.json"), "{ not json\n");

    expect(() => functionSizeFindingsOnLines(brokenRoot, new Map([[touched, new Set([1])]]))).toThrow(
      /^Biome gave no report of the size of functions: .*Property key must be double quoted/s,
    );
  });
});
