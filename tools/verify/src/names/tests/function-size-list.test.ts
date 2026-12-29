import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  BIOME_CONFIGURATION_PATH,
  functionSizeListFindings,
  patternsOfBlockForPrefix,
} from "../function-size-list.ts";
import { PLANNED_SWEEP_ORDER, SWEEP_OF_EACH_PLANNED_PREFIX, SWEPT_LIST_PATH } from "../swept.ts";

const REPOSITORY_ROOT = join(import.meta.dirname, "..", "..", "..", "..", "..");
const PLANNED = ["tools/verify/", "lint-rules/", "vitest.config.ts"];
const FEWEST_LINES_BETWEEN_MARKS = 3;

type BlockOfFixture = Readonly<{ includes: readonly string[]; level: unknown }>;

function blockHoldingSizeFor(prefix: string, level: unknown): BlockOfFixture {
  return { includes: patternsOfBlockForPrefix(prefix), level };
}

function biomeConfigurationOfBlocks(blocks: readonly BlockOfFixture[]): string {
  return JSON.stringify({
    overrides: [
      { includes: ["packages/kernel/**"], linter: { rules: { style: { noRestrictedGlobals: "error" } } } },
      { includes: ["docs/**"], formatter: { enabled: false } },
      ...blocks.map(({ includes, level }) => ({
        includes,
        linter: { rules: { complexity: { noExcessiveLinesPerFunction: level } } },
      })),
    ],
  });
}

function blocksOfPlannedOrderWithSwept(swept: readonly string[]): BlockOfFixture[] {
  return PLANNED.map((prefix) =>
    blockHoldingSizeFor(prefix, { level: swept.includes(prefix) ? "error" : "off" }),
  );
}

function rulesRefused(configuration: string, swept: readonly string[]): string[] {
  return functionSizeListFindings(configuration, swept, PLANNED).map((finding) => finding.rule);
}

function linesOfFileThatFollow(path: string, mark: string, lineBefore: string): number[] {
  const lines = readFileSync(join(REPOSITORY_ROOT, path), "utf8").split("\n");
  return lines.flatMap((line, index) =>
    line.trim().startsWith(mark) && (lines[index - 1] ?? "").includes(lineBefore) ? [index] : [],
  );
}

function fewestLinesBetween(lineNumbers: readonly number[]): number {
  return Math.min(...lineNumbers.slice(1).map((line, index) => line - (lineNumbers[index] ?? 0)));
}

describe("the blocks in which Biome holds the size of a function", () => {
  it("are one for each prefix of the planned order, held at the level off while none is swept", () => {
    expect(
      functionSizeListFindings(biomeConfigurationOfBlocks(blocksOfPlannedOrderWithSwept([])), [], PLANNED),
    ).toEqual([]);
  });

  it("hold the size, at a level other than off, exactly for the prefixes marked swept", () => {
    const configuration = biomeConfigurationOfBlocks(blocksOfPlannedOrderWithSwept(["lint-rules/"]));

    expect(functionSizeListFindings(configuration, ["lint-rules/"], PLANNED)).toEqual([]);
  });

  it("may give the level as a word alone", () => {
    const blocks = PLANNED.map((prefix) =>
      blockHoldingSizeFor(prefix, prefix === "lint-rules/" ? "error" : "off"),
    );

    expect(functionSizeListFindings(biomeConfigurationOfBlocks(blocks), ["lint-rules/"], PLANNED)).toEqual(
      [],
    );
  });

  it("are refused when a prefix is marked swept in the list and not in Biome, naming the prefix and both files", () => {
    const configuration = biomeConfigurationOfBlocks(blocksOfPlannedOrderWithSwept([]));

    expect(functionSizeListFindings(configuration, ["lint-rules/"], PLANNED)).toEqual([
      {
        rule: "boros/function-size-mark",
        where: "biome.json",
        problem:
          "The prefix lint-rules/ is marked swept in tools/verify/src/names/swept.ts and not in biome.json.",
        fix: "Enrol a prefix in both files in one change: swept: true in its block of tools/verify/src/names/swept.ts, and a level other than off in its block of biome.json.",
      },
    ]);
  });

  it("are refused when a prefix is marked swept in Biome and not in the list", () => {
    const configuration = biomeConfigurationOfBlocks(blocksOfPlannedOrderWithSwept(["vitest.config.ts"]));

    expect(functionSizeListFindings(configuration, [], PLANNED).map((finding) => finding.problem)).toEqual([
      "The prefix vitest.config.ts is marked swept in biome.json and not in tools/verify/src/names/swept.ts.",
    ]);
  });

  it("are refused when a block of a prefix is missing, and the refusal shows both lists of blocks", () => {
    const configuration = biomeConfigurationOfBlocks(blocksOfPlannedOrderWithSwept([]).slice(0, 1));

    expect(functionSizeListFindings(configuration, [], ["tools/verify/", "lint-rules/"])).toEqual([
      {
        rule: "boros/function-size-list",
        where: "biome.json",
        problem:
          "Biome sets the limit of lines of a function in the blocks [tools/verify/**, !**/*.test.ts, !**/testing/**], and the planned order of tools/verify/src/names/swept.ts asks for the blocks [tools/verify/**, !**/*.test.ts, !**/testing/**] [lint-rules/**, !**/*.test.ts, !**/testing/**].",
        fix: "Give each prefix of the planned order, in the same order, one override of its own that sets noExcessiveLinesPerFunction: its includes are the prefix, a folder followed by ** and a file as it is, then the two patterns that leave out test files and folders named testing.",
      },
    ]);
  });

  it("are refused in another order than the planned one, and then say nothing of the marks", () => {
    const blocks = blocksOfPlannedOrderWithSwept(["tools/verify/"]).reverse();

    expect(rulesRefused(biomeConfigurationOfBlocks(blocks), [])).toEqual(["boros/function-size-list"]);
  });

  it("are refused when a block holds the size for test files or for folders named testing", () => {
    const withTestsHeld = blocksOfPlannedOrderWithSwept([]).map((block) => ({
      ...block,
      includes: block.includes.filter((pattern) => pattern !== "!**/*.test.ts"),
    }));
    const withTestingHeld = blocksOfPlannedOrderWithSwept([]).map((block) => ({
      ...block,
      includes: block.includes.filter((pattern) => pattern !== "!**/testing/**"),
    }));

    expect(rulesRefused(biomeConfigurationOfBlocks(withTestsHeld), [])).toEqual(["boros/function-size-list"]);
    expect(rulesRefused(biomeConfigurationOfBlocks(withTestingHeld), [])).toEqual([
      "boros/function-size-list",
    ]);
  });

  it("are refused when the pattern of a folder does not reach every file under it", () => {
    const blocks = blocksOfPlannedOrderWithSwept([]).map((block) => ({
      ...block,
      includes: block.includes.map((pattern) => pattern.replace("/**", "/")),
    }));

    expect(rulesRefused(biomeConfigurationOfBlocks(blocks), [])).toEqual(["boros/function-size-list"]);
  });

  it("are refused in a configuration with no override, and an override with no includes holds no prefix", () => {
    expect(functionSizeListFindings("{}", [], ["tools/verify/"]).map((finding) => finding.problem)).toEqual([
      "Biome sets the limit of lines of a function in the blocks [], and the planned order of tools/verify/src/names/swept.ts asks for the blocks [tools/verify/**, !**/*.test.ts, !**/testing/**].",
    ]);
    const withoutIncludes = JSON.stringify({
      overrides: [{ linter: { rules: { complexity: { noExcessiveLinesPerFunction: "off" } } } }],
    });
    expect(rulesRefused(withoutIncludes, [])).toEqual(["boros/function-size-list"]);
  });

  it("leave aside an override whose linter has no rules", () => {
    const blocks = JSON.parse(biomeConfigurationOfBlocks(blocksOfPlannedOrderWithSwept([])));
    const configuration = JSON.stringify({
      overrides: [{ includes: ["scripts/**"], linter: { enabled: false } }, ...blocks.overrides],
    });

    expect(functionSizeListFindings(configuration, [], PLANNED)).toEqual([]);
  });

  it("are none and refuse nothing when nothing is planned", () => {
    expect(functionSizeListFindings("{}", [], [])).toEqual([]);
  });
});

describe("the patterns of the block of a prefix", () => {
  it("are a folder followed by two stars or a file as it is, then test files and contract suites left out", () => {
    expect(patternsOfBlockForPrefix("tools/verify/")).toEqual([
      "tools/verify/**",
      "!**/*.test.ts",
      "!**/testing/**",
    ]);
    expect(patternsOfBlockForPrefix("vitest.config.ts")).toEqual([
      "vitest.config.ts",
      "!**/*.test.ts",
      "!**/testing/**",
    ]);
  });
});

describe("enrolling a prefix in this repository", () => {
  it("changes one line of each file, at least three lines away from the line of any other prefix", () => {
    const marksOfList = linesOfFileThatFollow(SWEPT_LIST_PATH, "swept:", "prefix:");
    const marksOfBiome = linesOfFileThatFollow(
      BIOME_CONFIGURATION_PATH,
      '"level":',
      "noExcessiveLinesPerFunction",
    );

    expect(marksOfList).toHaveLength(PLANNED_SWEEP_ORDER.length);
    expect(marksOfBiome).toHaveLength(PLANNED_SWEEP_ORDER.length);
    expect(fewestLinesBetween(marksOfList)).toBeGreaterThanOrEqual(FEWEST_LINES_BETWEEN_MARKS);
    expect(fewestLinesBetween(marksOfBiome)).toBeGreaterThanOrEqual(FEWEST_LINES_BETWEEN_MARKS);
  });

  it("is marked in every block of the list as swept or not, never left out", () => {
    expect(SWEEP_OF_EACH_PLANNED_PREFIX.filter((block) => typeof block.swept !== "boolean")).toEqual([]);
  });
});
