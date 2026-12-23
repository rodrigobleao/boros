import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { z } from "zod";
import { BIOME_CONFIGURATION_PATH, patternsThatHoldFunctionSize } from "./function-size-list.ts";

const REPOSITORY_ROOT = join(import.meta.dirname, "..", "..", "..", "..");
const BIOME_PROGRAM = join(REPOSITORY_ROOT, "node_modules", ".bin", "biome");
const RULE_OF_FUNCTION_SIZE = "noExcessiveLinesPerFunction";
const LINES_AT_THE_LIMIT = 40;

const ConfigurationSchema = z.object({ overrides: z.array(z.looseObject({})) });
const ReportSchema = z.object({
  diagnostics: z.array(z.object({ category: z.string(), location: z.object({ path: z.string() }) })),
});

const fixtureFolders: string[] = [];
afterAll(() => {
  for (const folder of fixtureFolders) rmSync(folder, { recursive: true, force: true });
});

function writeFunctionOfLines(lines: number): string {
  const body = Array.from({ length: lines }, (_, index) => `  const value${index} = ${index};`);
  return ["export function buildFixtureValues() {", ...body, "}", ""].join("\n");
}

function writeGroupOfCases(cases: number): string {
  const body = Array.from({ length: cases }, (_, index) => `  it("holds case ${index}", () => {});`);
  return ['describe("a group of cases", () => {', ...body, "});", ""].join("\n");
}

const TEXT_OF_EACH_FIXTURE_PATH: Record<string, string> = {
  "swept/src/long.ts": writeFunctionOfLines(LINES_AT_THE_LIMIT + 1),
  "swept/src/at-the-limit.ts": writeFunctionOfLines(LINES_AT_THE_LIMIT),
  "swept/src/long.test.ts": writeGroupOfCases(LINES_AT_THE_LIMIT + 1),
  "swept/src/testing/long-contract.ts": writeFunctionOfLines(LINES_AT_THE_LIMIT + 1),
  "unswept/src/long.ts": writeFunctionOfLines(LINES_AT_THE_LIMIT + 1),
};

function writeConfigurationHoldingSizeFor(sweptPathPrefixes: readonly string[]): string {
  const ownConfiguration = JSON.parse(readFileSync(join(REPOSITORY_ROOT, BIOME_CONFIGURATION_PATH), "utf8"));
  const overridesHoldingSize = ConfigurationSchema.parse(ownConfiguration)
    .overrides.filter((override) => JSON.stringify(override).includes(RULE_OF_FUNCTION_SIZE))
    .map((override) => ({ ...override, includes: patternsThatHoldFunctionSize(sweptPathPrefixes) }));
  return JSON.stringify({ overrides: overridesHoldingSize });
}

function pathsRefusedForFunctionSize(sweptPathPrefixes: readonly string[]): string[] {
  const fixtureRoot = mkdtempSync(join(tmpdir(), "boros-verify-function-size-"));
  fixtureFolders.push(fixtureRoot);
  writeFileSync(
    join(fixtureRoot, BIOME_CONFIGURATION_PATH),
    writeConfigurationHoldingSizeFor(sweptPathPrefixes),
  );
  for (const [path, text] of Object.entries(TEXT_OF_EACH_FIXTURE_PATH)) {
    mkdirSync(join(fixtureRoot, path, ".."), { recursive: true });
    writeFileSync(join(fixtureRoot, path), text);
  }
  const biomeRun = spawnSync(BIOME_PROGRAM, ["lint", "--reporter=json", "--max-diagnostics=none", "."], {
    cwd: fixtureRoot,
    encoding: "utf8",
  });
  return ReportSchema.parse(JSON.parse(biomeRun.stdout))
    .diagnostics.filter((diagnostic) => diagnostic.category.endsWith(RULE_OF_FUNCTION_SIZE))
    .map((diagnostic) => diagnostic.location.path)
    .sort();
}

describe("the size of a function, as Biome holds it with the override of this repository", () => {
  it("is refused one line over the limit in an enrolled source file, and let through at the limit", () => {
    expect(pathsRefusedForFunctionSize(["swept/"])).toEqual(["swept/src/long.ts"]);
  });

  it("is not held for a long group of cases in a test file, nor for a long contract suite", () => {
    const refusedWithBothFoldersEnrolled = pathsRefusedForFunctionSize(["swept/", "unswept/"]);

    expect(refusedWithBothFoldersEnrolled).not.toContain("swept/src/long.test.ts");
    expect(refusedWithBothFoldersEnrolled).not.toContain("swept/src/testing/long-contract.ts");
    expect(refusedWithBothFoldersEnrolled).toEqual(["swept/src/long.ts", "unswept/src/long.ts"]);
  });

  it("is held for no path while nothing is enrolled", () => {
    expect(pathsRefusedForFunctionSize([])).toEqual([]);
  });
});
