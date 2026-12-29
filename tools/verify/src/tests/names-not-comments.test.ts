import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { patternsOfBlockForPrefix } from "../names/function-size-list.ts";
import { PLANNED_SWEEP_ORDER, SWEPT_PATH_PREFIXES } from "../names/swept.ts";
import { namesNotCommentsFindings } from "../names-not-comments.ts";

const REPOSITORY_ROOT = join(import.meta.dirname, "..", "..", "..", "..");
const FOLDERS_THAT_HOLD_NO_SOURCE = new Set(["node_modules", ".git", ".claude", "dist", "coverage"]);

const TEXT_OF_EACH_FIXTURE_PATH: Record<string, string> = {
  "biome.json": JSON.stringify({
    overrides: PLANNED_SWEEP_ORDER.map((prefix) => ({
      includes: patternsOfBlockForPrefix(prefix),
      linter: {
        rules: { complexity: { noExcessiveLinesPerFunction: prefix === "tools/verify/" ? "error" : "off" } },
      },
    })),
  }),
  "tools/verify/src/commented.ts": "// a comment in TypeScript\nexport const one = 1;\n",
  "tools/verify/src/commented.mts": "// a comment in a module of TypeScript\nexport const two = 2;\n",
  "tools/verify/src/commented.mjs": "#!/usr/bin/env node\n// a comment in a module of JavaScript\n",
  "tools/verify/src/commented.js": "// a comment in JavaScript\n",
  "tools/verify/notes.md": "// a file that holds no code\n",
  "tools/verify/src/named.ts": "export function get(at: number): number {\n  return at;\n}\n",
  "tools/verify/src/gate.ts": "export function openGate(): void {}\n",
  "tools/verify/src/door.ts": "export function openGate(): void {}\n",
  "tools/verify/src/reasons.ts": [
    '// why: a rebase outlives its process; held by "keeps the branch when the process dies"',
    "export const first = 1;",
    '// why: a store may be asked twice; held by "gives the same answer when asked again"',
    "export const second = 2;",
    '// why: a message may come twice; held by "tells a repeat from a first message"',
    "export const third = 3;",
    '// why: a title is no test; held by "is only a text in a source file"',
    "export const fourth = 4;",
    '// why: a container outlives its run; held by "starts a container where docker is there"',
    "export const fifth = 5;",
    "",
  ].join("\n"),
  "tools/verify/src/rounds.ts": [
    "// why: a cap of eight took 3.8 more rounds on average; measured in docs/measurements.md#the-cap-of-rounds",
    "export const MAX_ROUNDS = 12;",
    "// why: three tries were enough in every run; measured in docs/measurements.md#a-heading-nobody-wrote",
    "export const MAX_TRIES = 3;",
    "// why: four steps were the most any run took; measured in docs/measurements.md#the-cap-of-rounds",
    "export const mostSteps = 4;",
    "",
  ].join("\n"),
  "docs/measurements.md":
    "# Measurements\n\n## The cap of rounds\n\nA cap of eight took 3.8 more rounds on average.\n",
  "packages/kernel/src/replant.test.ts": 'it("keeps the branch when the process dies", () => {});\n',
  "packages/application/src/testing/store-contract.ts":
    'export function describeStore() {\n  it("gives the same answer when asked again", () => {});\n}\n',
  "packages/kernel/src/notices.test.ts": 'it.skip("tells a repeat from a first message", () => {});\n',
  "packages/adapters/container-docker/src/docker.test.ts":
    'describe.runIf(false)("a docker", () => {\n  it("starts a container where docker is there", () => {});\n});\n',
  "packages/kernel/src/titles.ts": 'it("is only a text in a source file", () => {});\n',
  "packages/kernel/src/unswept.ts": "// a comment in code that was not swept\nexport const unswept = 1;\n",
};

const fixtureRoot = mkdtempSync(join(tmpdir(), "boros-verify-names-not-comments-"));
afterAll(() => rmSync(fixtureRoot, { recursive: true, force: true }));

for (const [path, text] of Object.entries(TEXT_OF_EACH_FIXTURE_PATH)) {
  mkdirSync(join(fixtureRoot, path, ".."), { recursive: true });
  writeFileSync(join(fixtureRoot, path), text);
}

function rulesRefusedInFixture(paths: readonly string[], sweptPathPrefixes: readonly string[]): string[] {
  return namesNotCommentsFindings({ root: fixtureRoot, paths }, sweptPathPrefixes).map(
    (finding) => `${finding.rule} at ${finding.where}`,
  );
}

function listFilesUnderFolder(folder: string): string[] {
  return readdirSync(join(REPOSITORY_ROOT, folder), { withFileTypes: true })
    .filter((entry) => !FOLDERS_THAT_HOLD_NO_SOURCE.has(entry.name))
    .flatMap((entry) => {
      const path = join(folder, entry.name);
      return entry.isDirectory() ? listFilesUnderFolder(path) : [path];
    });
}

describe("the rule of names and no comments, over a repository", () => {
  it("holds for the files of code under an enrolled prefix, and reads the tests and the measurements of the repository", () => {
    expect(rulesRefusedInFixture(Object.keys(TEXT_OF_EACH_FIXTURE_PATH), ["tools/verify/"])).toEqual([
      "boros/no-comment at tools/verify/src/commented.ts:1",
      "boros/no-comment at tools/verify/src/commented.mts:1",
      "boros/no-comment at tools/verify/src/commented.mjs:2",
      "boros/no-comment at tools/verify/src/commented.js:1",
      "boros/why-line-test at tools/verify/src/reasons.ts:5",
      "boros/why-line-test at tools/verify/src/reasons.ts:7",
      "boros/why-line-test at tools/verify/src/reasons.ts:9",
      "boros/why-line-measurement at tools/verify/src/rounds.ts:3",
      "boros/why-line-constant at tools/verify/src/rounds.ts:5",
      "boros/function-name-says-nothing at tools/verify/src/named.ts:1",
      "boros/parameter-name at tools/verify/src/named.ts:1",
      "boros/function-name-taken at tools/verify/src/gate.ts:1",
      "boros/function-name-taken at tools/verify/src/door.ts:1",
      "boros/function-body-taken at tools/verify/src/gate.ts:1",
      "boros/function-body-taken at tools/verify/src/door.ts:1",
    ]);
  });

  it("reads no code while no prefix is enrolled, and still holds Biome to the marks of the list", () => {
    expect(rulesRefusedInFixture(Object.keys(TEXT_OF_EACH_FIXTURE_PATH), [])).toEqual([
      "boros/function-size-mark at biome.json",
    ]);
  });

  it("refuses an enrolled prefix that is not planned and that Biome was not told, before it reads the code", () => {
    expect(rulesRefusedInFixture(Object.keys(TEXT_OF_EACH_FIXTURE_PATH), ["packages/kernel/src/un"])).toEqual(
      [
        "boros/swept-list at tools/verify/src/names/swept.ts",
        "boros/function-size-mark at biome.json",
        "boros/no-comment at packages/kernel/src/unswept.ts:1",
      ],
    );
  });

  it("reads the code under a prefix asked as if it were swept, and holds no list to that prefix", () => {
    const findings = namesNotCommentsFindings(
      { root: fixtureRoot, paths: Object.keys(TEXT_OF_EACH_FIXTURE_PATH) },
      ["tools/verify/"],
      ["packages/kernel/src/un"],
    ).filter((finding) => !finding.where.startsWith("tools/verify/"));

    expect(findings.map((finding) => `${finding.rule} at ${finding.where}`)).toEqual([
      "boros/no-comment at packages/kernel/src/unswept.ts:1",
    ]);
  });

  it("does not read the tests when no line of the swept code names one", () => {
    const paths = ["biome.json", "tools/verify/src/commented.ts", "packages/kernel/src/missing.test.ts"];

    expect(rulesRefusedInFixture(paths, ["tools/verify/"])).toEqual([
      "boros/no-comment at tools/verify/src/commented.ts:1",
    ]);
  });
});

describe("a reason that was measured, in a repository", () => {
  it("is refused when the repository holds no measurements, whatever heading it points at", () => {
    const paths = ["biome.json", "tools/verify/src/rounds.ts"];

    expect(
      namesNotCommentsFindings({ root: fixtureRoot, paths }, ["tools/verify/"]).map(
        (finding) => `${finding.where}: ${finding.problem}`,
      ),
    ).toEqual([
      "tools/verify/src/rounds.ts:1: docs/measurements.md was not found, so no measurement can hold this reason.",
      "tools/verify/src/rounds.ts:3: docs/measurements.md was not found, so no measurement can hold this reason.",
      "tools/verify/src/rounds.ts:5: A reason that is measured in docs/measurements.md is accepted only on the line right above the declaration of a named constant, an UPPER_SNAKE_CASE const.",
    ]);
  });
});

describe("this repository as it is", () => {
  it("holds the rule for every prefix that is enrolled", () => {
    const findings = namesNotCommentsFindings(
      { root: REPOSITORY_ROOT, paths: listFilesUnderFolder("") },
      SWEPT_PATH_PREFIXES,
    );

    expect(findings).toEqual([]);
  });
});
