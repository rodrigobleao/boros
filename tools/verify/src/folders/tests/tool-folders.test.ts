import { describe, expect, it } from "vitest";
import { type TextOfEachName, writeImportsOf } from "../../testing/trees-of-adapters.ts";
import { findingsOfTool, REFUSED_AMONG_THE_TESTS_OF_A_TOOL } from "../../testing/trees-of-tools.ts";

const NEW_FOLDER =
  "A subject that has no folder gets one, with a place in the order at the top of tools/verify/src/folders/tool-folders.ts and a line in the map of docs/architecture.md.";

const TOOLS_WITH_AN_ORDER = [
  {
    tool: "tools/mutation",
    rowOfEachFolder: [
      { folder: "shards", row: 1 },
      { folder: "proof", row: 1 },
      { folder: "preparation", row: 2 },
      { folder: "verdict", row: 2 },
      { folder: "kept", row: 2 },
      { folder: "runs", row: 3 },
      { folder: "mutants", row: 4 },
      { folder: "shared", row: 5 },
    ],
    looseFiles: "cli.ts, constants.ts",
    importedByAnyFolder: ["../constants.ts"],
    wordsForThem: "from constants.ts",
    refusedImports: [
      ["an import upwards", "mutants", "../runs/tree.ts", "runs"],
      ["an import between two folders of a row", "proof", "../shards/fit.ts", "shards"],
      ["an import of a loose file", "shards", "../cli.ts", "cli.ts"],
    ],
  },
  {
    tool: "tools/verify",
    rowOfEachFolder: [
      { folder: "folders", row: 1 },
      { folder: "names", row: 1 },
      { folder: "documents", row: 1 },
      { folder: "repository", row: 1 },
      { folder: "shared", row: 2 },
    ],
    looseFiles:
      "change-under-review.ts, cli.ts, constants.ts, documents.ts, every-file.ts, finding.ts, forge-guards.ts, git-commits.ts, git-paths.ts, language.ts, names-not-comments-of-change.ts, names-not-comments.ts, outside-a-run.ts, repository-files.ts, run-sandbox.ts, sandbox-tests-skipped.ts, tests-tried-again.ts, typescript-parser.ts",
    importedByAnyFolder: [
      "../constants.ts",
      "../finding.ts",
      "../repository-files.ts",
      "../typescript-parser.ts",
    ],
    wordsForThem: "from constants.ts, from finding.ts, from repository-files.ts, from typescript-parser.ts",
    refusedImports: [
      ["an import upwards", "shared", "../names/swept.ts", "names"],
      ["an import between two folders of a row", "documents", "../names/swept.ts", "names"],
      ["an import of a loose file", "repository", "../git-paths.ts", "git-paths.ts"],
    ],
  },
];

function nameEmptyFiles(folder: string, count: number): TextOfEachName {
  return Object.fromEntries(
    Array.from({ length: count }, (_, index) => [`${folder}/file-${index + 1}.ts`, ""]),
  );
}

describe.each(TOOLS_WITH_AN_ORDER)(
  "the folders of $tool",
  ({ tool, rowOfEachFolder, looseFiles, importedByAnyFolder, wordsForThem, refusedImports }) => {
    it("are let through when each file is in a folder of the list, imports downwards and has its tests in place", () => {
      const importsOfEveryFolder = rowOfEachFolder.map(({ folder }) => `./${folder}/${folder}.ts`);
      const sourceOfEachFolder = rowOfEachFolder.map(({ folder, row }) => [
        `${folder}/${folder}.ts`,
        writeImportsOf([
          "node:path",
          "@boros/verify",
          "./beside.ts",
          ...importedByAnyFolder,
          ...rowOfEachFolder
            .filter((other) => other.row > row)
            .map((other) => `../${other.folder}/${other.folder}.ts`),
        ]),
      ]);
      const looseSources = looseFiles
        .split(", ")
        .map((name) => [name, writeImportsOf(["./cli.ts", ...importsOfEveryFolder])]);

      expect(
        findingsOfTool(tool, {
          ...Object.fromEntries(sourceOfEachFolder),
          ...Object.fromEntries(looseSources),
          "tests/cli.test.ts": writeImportsOf(["../cli.ts", "../shared/shared.ts", "./answers.json"]),
          "tests/answers.json": "{}",
          "shared/tests/shared.test.ts": writeImportsOf(["../../cli.ts", "./read.json"]),
          "shared/tests/read.json": "{}",
          "scenarios/whole.test.ts": writeImportsOf(["../cli.ts", "../testing/bench.ts"]),
          "testing/bench.ts": writeImportsOf(["../cli.ts", "../shared/shared.ts"]),
          "testing/bench.test.ts": "",
        }),
      ).toEqual([]);
    });

    it.each(rowOfEachFolder)(
      "refuse in $folder an import from each folder that is not below it",
      ({ folder, row }) => {
        const importsOfEveryFolder = rowOfEachFolder.map((other) => `../${other.folder}/two.ts`);
        const linesRefused = rowOfEachFolder.flatMap((other, index) =>
          other.row <= row && other.folder !== folder ? [index + 1] : [],
        );

        expect(
          findingsOfTool(tool, { [`${folder}/one.ts`]: writeImportsOf(importsOfEveryFolder) }).map(
            ({ where }) => where,
          ),
        ).toEqual(linesRefused.map((line) => `${tool}/src/${folder}/one.ts:${line}`));
      },
    );

    it.each(refusedImports)("refuse %s, at its line", (_, folder, specifier, imported) => {
      expect(
        findingsOfTool(tool, { [`${folder}/one.ts`]: writeImportsOf(["node:path", `${specifier}`]) }),
      ).toEqual([
        {
          rule: "boros/tool-folder",
          where: `${tool}/src/${folder}/one.ts:2`,
          problem: `It imports ${specifier}, and ${imported} is not below ${folder} in the order of the folders, which docs/architecture.md shows.`,
          fix: `Import only from ${folder}, ${wordsForThem} and from the folders below. Move the code that both files need into a folder below the two, or move this file into a folder above the one it imports.`,
        },
      ]);
    });

    it("refuse a file that is loose and not in the list of those that may be, a test too", () => {
      const refused = {
        rule: "boros/tool-folder",
        problem: `It is loose in ${tool}/src/, where only ${looseFiles} may be.`,
        fix: `Move it into the folder of its subject, and a test into the folder tests inside that one. The test of a file that may be loose goes into ${tool}/src/tests. ${NEW_FOLDER}`,
      };

      expect(findingsOfTool(tool, { "index.ts": "", "cli.test.ts": "" })).toEqual([
        { ...refused, where: `${tool}/src/index.ts` },
        { ...refused, where: `${tool}/src/cli.test.ts` },
      ]);
    });

    it("refuse a folder that is not in the list, at each file it holds", () => {
      const refused = {
        rule: "boros/tool-folder",
        problem: `It is in checks, which is not in the list of the folders of ${tool}.`,
        fix: `Move it into the folder of its subject. ${NEW_FOLDER}`,
      };

      expect(findingsOfTool(tool, { "checks/one.ts": "", "checks/tests/one.test.ts": "" })).toEqual([
        { ...refused, where: `${tool}/src/checks/one.ts` },
        { ...refused, where: `${tool}/src/checks/tests/one.test.ts` },
      ]);
    });

    it("refuse a test beside what it tests, and any folder but tests inside a folder", () => {
      expect(findingsOfTool(tool, { "shared/one.test.ts": "", "shared/deep/two.ts": "" })).toEqual([
        {
          rule: "boros/tool-folder",
          where: `${tool}/src/shared/one.test.ts`,
          problem: "It is a test, and it is outside tests, scenarios and testing.",
          fix: `Move it to ${tool}/src/shared/tests, or to scenarios when it tests several subjects together.`,
        },
        {
          rule: "boros/tool-folder",
          where: `${tool}/src/shared/deep/two.ts`,
          problem: "It is in deep inside shared, and the only folder inside a folder is tests.",
          fix: `Move a source file up into shared, and a test or its data into scenarios or into the tests of its subject. ${NEW_FOLDER}`,
        },
      ]);
    });

    it("refuse a folder inside the tests of the loose files", () => {
      expect(findingsOfTool(tool, { "tests/deep/cli.test.ts": "" })).toEqual([
        {
          rule: "boros/tool-folder",
          where: `${tool}/src/tests/deep/cli.test.ts`,
          problem:
            "It is a test, and it is neither in testing nor directly in the folder tests of what it tests.",
          fix: `Move it to ${tool}/src/tests.`,
        },
      ]);
    });

    it.each(["shared/tests", "scenarios", "tests"])(
      "refuse in %s what is neither a test nor data that a test beside it names",
      (folder) => {
        expect(findingsOfTool(tool, { [`${folder}/bench.ts`]: "", [`${folder}/unread.json`]: "{}" })).toEqual(
          [
            { ...REFUSED_AMONG_THE_TESTS_OF_A_TOOL, where: `${tool}/src/${folder}/bench.ts` },
            { ...REFUSED_AMONG_THE_TESTS_OF_A_TOOL, where: `${tool}/src/${folder}/unread.json` },
          ],
        );
      },
    );

    it("refuse more than 5 source files in shared, and more than 20 in any other folder", () => {
      const [{ folder } = { folder: "" }] = rowOfEachFolder;
      const listOfFiles = (count: number) =>
        Array.from({ length: count }, (_, index) => `file-${index + 1}.ts`).join(", ");
      const refused = {
        rule: "boros/tool-folder",
        fix: `Move the files of another subject into the folder of that subject. ${NEW_FOLDER}`,
      };

      expect(findingsOfTool(tool, { ...nameEmptyFiles("shared", 5), ...nameEmptyFiles(folder, 20) })).toEqual(
        [],
      );
      expect(findingsOfTool(tool, { ...nameEmptyFiles("shared", 6), ...nameEmptyFiles(folder, 21) })).toEqual(
        [
          {
            ...refused,
            where: `${tool}/src/${folder}`,
            problem: `It has 21 source files, and the limit is 20: ${listOfFiles(21)}.`,
          },
          {
            ...refused,
            where: `${tool}/src/shared`,
            problem: `It has 6 source files, and the limit is 5: ${listOfFiles(6)}.`,
          },
        ],
      );
    });
  },
);
