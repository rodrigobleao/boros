import { describe, expect, it } from "vitest";
import type { Finding } from "../../finding.ts";
import {
  findingsOfTreeWithAdapters,
  placeUnderSource,
  SMALLEST_TREE_OF_BOTH_ADAPTERS,
  type TextOfEachName,
  WAY_TO_ADD_A_FOLDER_OF_AN_ADAPTER,
  writeImportsOf,
} from "../../testing/trees-of-adapters.ts";
import { applicationFolderFindings } from "../application-folders.ts";

const ROW_OF_EACH_FOLDER_OF_WORKSPACE_GIT = [
  { folder: "workspaces", row: 1 },
  { folder: "seal", row: 2 },
  { folder: "trunk", row: 2 },
  { folder: "candidate", row: 3 },
  { folder: "reading", row: 4 },
  { folder: "shared", row: 5 },
];

function findingsOfWorkspaceGit(textOfEachName: TextOfEachName): Finding[] {
  return findingsOfTreeWithAdapters({
    ...SMALLEST_TREE_OF_BOTH_ADAPTERS,
    ...placeUnderSource("packages/adapters/workspace-git/src/", textOfEachName),
  });
}

describe("the folders of workspace-git", () => {
  it("are let through when each file is in a folder of the list, imports downwards and has its tests in place", () => {
    const importsOfEveryFolder = ROW_OF_EACH_FOLDER_OF_WORKSPACE_GIT.map(
      ({ folder }) => `./${folder}/${folder}.ts`,
    );
    const sourceOfEachFolder = ROW_OF_EACH_FOLDER_OF_WORKSPACE_GIT.map(({ folder, row }) => [
      `${folder}/${folder}.ts`,
      writeImportsOf([
        "node:path",
        "@boros/kernel",
        "./beside.ts",
        ...ROW_OF_EACH_FOLDER_OF_WORKSPACE_GIT.filter((other) => other.row > row).map(
          (other) => `../${other.folder}/${other.folder}.ts`,
        ),
      ]),
    ]);

    expect(
      findingsOfWorkspaceGit({
        ...Object.fromEntries(sourceOfEachFolder),
        "index.ts": writeImportsOf(["./git-workspaces.ts", "./checkup.ts"]),
        "git-workspaces.ts": writeImportsOf(["./integrate.ts", ...importsOfEveryFolder]),
        "integrate.ts": writeImportsOf(importsOfEveryFolder),
        "checkup.ts": writeImportsOf(importsOfEveryFolder),
        "tests/checkup.test.ts": writeImportsOf(["../checkup.ts", "../shared/shared.ts", "./answers.json"]),
        "tests/answers.json": "{}",
        "trunk/tests/trunk.test.ts":
          'import "../../workspaces/workspaces.ts";\nreadFileSync("remote.txt");\n',
        "trunk/tests/remote.txt": "",
        "scenarios/replay.test.ts": writeImportsOf(["../index.ts", "../testing/index.ts"]),
        "testing/index.ts": writeImportsOf(["../git-workspaces.ts", "../trunk/trunk.ts"]),
        "testing/index.test.ts": "",
      }),
    ).toEqual([]);
  });

  it.each(ROW_OF_EACH_FOLDER_OF_WORKSPACE_GIT)(
    "refuse in $folder an import from each folder that is not below it",
    ({ folder, row }) => {
      const importsOfEveryFolder = ROW_OF_EACH_FOLDER_OF_WORKSPACE_GIT.map(
        (other) => `../${other.folder}/${other.folder}.ts`,
      );
      const linesRefused = ROW_OF_EACH_FOLDER_OF_WORKSPACE_GIT.flatMap((other, index) =>
        other.row <= row && other.folder !== folder ? [index + 1] : [],
      );

      expect(
        findingsOfWorkspaceGit({ [`${folder}/one.ts`]: writeImportsOf(importsOfEveryFolder) }).map(
          ({ where }) => where,
        ),
      ).toEqual(linesRefused.map((line) => `packages/adapters/workspace-git/src/${folder}/one.ts:${line}`));
    },
  );

  it.each([
    ["an import upwards", "reading", "../candidate/checkout.ts", "candidate"],
    ["an import between two folders of a row", "seal", "../trunk/replant.ts", "trunk"],
    ["an import of a loose file", "workspaces", "../integrate.ts", "integrate.ts"],
    ["an import from the tests of the loose files", "workspaces", "../tests/answers.ts", "tests"],
  ])("refuse %s, at its line", (_, folder, specifier, imported) => {
    expect(
      findingsOfWorkspaceGit({ [`${folder}/one.ts`]: writeImportsOf(["node:path", specifier]) }),
    ).toEqual([
      {
        rule: "boros/adapter-folder",
        where: `packages/adapters/workspace-git/src/${folder}/one.ts:2`,
        problem: `It imports ${specifier}, and ${imported} is not below ${folder} in the order of the folders, which docs/architecture.md shows.`,
        fix: `Import only from ${folder} and from the folders below. Move the code that both files need into a folder below the two, or move this file into a folder above the one it imports.`,
      },
    ]);
  });

  it("refuse a file that is loose and not one of the four that may be, and say where the test of a loose file goes", () => {
    const refused = {
      rule: "boros/adapter-folder",
      problem:
        "It is loose in packages/adapters/workspace-git/src/, where only index.ts, git-workspaces.ts, integrate.ts, checkup.ts may be.",
      fix: `Move it into the folder of its subject, and a test into the folder tests inside that one. The test of a file that may be loose goes into packages/adapters/workspace-git/src/tests. ${WAY_TO_ADD_A_FOLDER_OF_AN_ADAPTER}`,
    };

    expect(
      findingsOfWorkspaceGit({
        "index.ts": "",
        "git-workspaces.ts": "",
        "integrate.ts": "",
        "checkup.ts": "",
        "constants.ts": "",
        "checkup.test.ts": "",
      }),
    ).toEqual([
      { ...refused, where: "packages/adapters/workspace-git/src/constants.ts" },
      { ...refused, where: "packages/adapters/workspace-git/src/checkup.test.ts" },
    ]);
  });

  it("refuse a folder that is not in the list, at each file it holds", () => {
    const refused = {
      rule: "boros/adapter-folder",
      problem: "It is in issues, which is not in the list of the folders of workspace-git.",
      fix: `Move it into the folder of its subject. ${WAY_TO_ADD_A_FOLDER_OF_AN_ADAPTER}`,
    };

    expect(findingsOfWorkspaceGit({ "issues/issue.ts": "", "issues/tests/issue.test.ts": "" })).toEqual([
      { ...refused, where: "packages/adapters/workspace-git/src/issues/issue.ts" },
      { ...refused, where: "packages/adapters/workspace-git/src/issues/tests/issue.test.ts" },
    ]);
  });

  it("refuse a test that is beside what it tests", () => {
    expect(findingsOfWorkspaceGit({ "seal/seal.test.ts": "" })).toEqual([
      {
        rule: "boros/adapter-folder",
        where: "packages/adapters/workspace-git/src/seal/seal.test.ts",
        problem: "It is a test, and it is outside tests, scenarios and testing.",
        fix: "Move it to packages/adapters/workspace-git/src/seal/tests, or to scenarios when it tests several subjects together.",
      },
    ]);
  });

  it("refuse any folder but tests inside a folder", () => {
    expect(findingsOfWorkspaceGit({ "trunk/remote/reach.ts": "" })).toEqual([
      {
        rule: "boros/adapter-folder",
        where: "packages/adapters/workspace-git/src/trunk/remote/reach.ts",
        problem: "It is in remote inside trunk, and the only folder inside a folder is tests.",
        fix: `Move a source file up into trunk, and a test or its data into scenarios or into the tests of its subject. ${WAY_TO_ADD_A_FOLDER_OF_AN_ADAPTER}`,
      },
    ]);
  });

  it.each(["trunk/tests", "scenarios", "tests"])(
    "refuse in %s what is neither a test nor data that a test beside it names",
    (folder) => {
      const refused = {
        rule: "boros/adapter-folder",
        problem: "It is among tests, and it is neither a test nor data that a test beside it names.",
        fix: "Move code that helps tests to testing, any other code to the folder of its subject, and data beside the test that reads it. Delete data that no test reads.",
      };

      expect(
        findingsOfWorkspaceGit({
          [`${folder}/one.test.ts`]: writeImportsOf(["./bench.ts", "./read.json"]),
          [`${folder}/bench.ts`]: "",
          [`${folder}/read.json`]: "{}",
          [`${folder}/unread.json`]: "{}",
        }),
      ).toEqual([
        { ...refused, where: `packages/adapters/workspace-git/src/${folder}/bench.ts` },
        { ...refused, where: `packages/adapters/workspace-git/src/${folder}/unread.json` },
      ]);
    },
  );

  it.each(["tests/deep/checkup.test.ts", "tests/tests/checkup.test.ts"])(
    "refuse a folder inside the tests of the loose files: %s",
    (name) => {
      expect(findingsOfWorkspaceGit({ [name]: "" })).toEqual([
        {
          rule: "boros/adapter-folder",
          where: `packages/adapters/workspace-git/src/${name}`,
          problem:
            "It is a test, and it is neither in testing nor directly in the folder tests of what it tests.",
          fix: "Move it to packages/adapters/workspace-git/src/tests.",
        },
      ]);
    },
  );

  it("refuse more than 5 source files in shared", () => {
    const sixFiles = { "a.ts": "", "b.ts": "", "c.ts": "", "d.ts": "", "e.ts": "", "f.ts": "" };

    expect(findingsOfWorkspaceGit(placeUnderSource("shared/", sixFiles))).toEqual([
      {
        rule: "boros/adapter-folder",
        where: "packages/adapters/workspace-git/src/shared",
        problem: "It has 6 source files, and the limit is 5: a.ts, b.ts, c.ts, d.ts, e.ts, f.ts.",
        fix: `Move the files of another subject into the folder of that subject. ${WAY_TO_ADD_A_FOLDER_OF_AN_ADAPTER}`,
      },
    ]);
  });
});

describe("the check of the two large adapters", () => {
  it("does not read a file of another package, nor one outside the source of the two", () => {
    expect(
      findingsOfTreeWithAdapters({
        ...SMALLEST_TREE_OF_BOTH_ADAPTERS,
        "packages/adapters/workspace-git/bench.test.ts": "",
        "packages/adapters/store-sqlite/src/rows.test.ts": "",
        "vendor/packages/adapters/issues-github/src/loose.ts": "",
      }),
    ).toEqual([]);
  });

  it("lets the tests of the loose files be in src/tests, which the check of the application still refuses", () => {
    expect(findingsOfWorkspaceGit({ "tests/index.test.ts": "" })).toEqual([]);
    expect(applicationFolderFindings(["packages/application/src/tests/index.test.ts"], [], [])).toEqual([
      {
        rule: "boros/application-folder",
        where: "packages/application/src/tests/index.test.ts",
        problem: "It is in tests, which is not in the list of the folders of the application.",
        fix: "Move it into the folder of its subject. A subject that has no folder gets one, with a place in the order at the top of tools/verify/src/folders/application-folders.ts and a line in the map of docs/architecture.md.",
      },
    ]);
  });

  it("is refused for each of the two that has no file to read, since it would have read nothing", () => {
    const refused = {
      rule: "boros/check-matched-nothing",
      problem: "The check boros/adapter-folder found no file to read, so it would pass having read nothing.",
      fix: "Run the rules from the root of the repository, or correct which files the check reads in tools/verify.",
    };

    expect(findingsOfTreeWithAdapters({ "packages/adapters/store-sqlite/src/index.ts": "" })).toEqual([
      { ...refused, where: "packages/adapters/workspace-git/src/**" },
      { ...refused, where: "packages/adapters/issues-github/src/**" },
    ]);
  });
});
