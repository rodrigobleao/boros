import { describe, expect, it } from "vitest";
import type { Finding } from "../../finding.ts";
import {
  findingsOfTreeWithAdapters,
  placeUnderSource,
  SMALLEST_TREE_OF_BOTH_ADAPTERS,
  type TextOfEachName,
  writeImportsOf,
} from "../../testing/trees-of-adapters.ts";

const ROW_OF_EACH_FOLDER_OF_ISSUES_GITHUB = [
  { folder: "checks", row: 1 },
  { folder: "issues", row: 1 },
  { folder: "shared", row: 2 },
];

function findingsOfIssuesGithub(textOfEachName: TextOfEachName): Finding[] {
  return findingsOfTreeWithAdapters({
    ...SMALLEST_TREE_OF_BOTH_ADAPTERS,
    ...placeUnderSource("packages/adapters/issues-github/src/", textOfEachName),
  });
}

describe("the folders of issues-github", () => {
  it("are let through when each file imports downwards or from constants.ts and has its tests in place", () => {
    const importsOfEveryFolder = ["./checks/checks.ts", "./issues/issues.ts", "./shared/rest.ts"];

    expect(
      findingsOfIssuesGithub({
        "index.ts": writeImportsOf(importsOfEveryFolder),
        "pull-requests.ts": writeImportsOf(importsOfEveryFolder),
        "checkup.ts": writeImportsOf(importsOfEveryFolder),
        "constants.ts": "",
        "checks/checks.ts": writeImportsOf(["../constants.ts", "../shared/rest.ts"]),
        "issues/issues.ts": writeImportsOf(["../constants.ts", "../shared/rest.ts"]),
        "shared/rest.ts": writeImportsOf(["../constants.ts"]),
        "tests/pull-requests.test.ts": writeImportsOf(["../pull-requests.ts"]),
        "checks/tests/checks.test.ts": writeImportsOf(["../../issues/issues.ts"]),
        "testing/shop.ts": writeImportsOf(["../pull-requests.ts", "../checks/checks.ts"]),
      }),
    ).toEqual([]);
  });

  it.each(ROW_OF_EACH_FOLDER_OF_ISSUES_GITHUB)(
    "refuse in $folder an import from each folder that is not below it",
    ({ folder, row }) => {
      const notBelow = ROW_OF_EACH_FOLDER_OF_ISSUES_GITHUB.filter(
        (other) => other.row <= row && other.folder !== folder,
      );

      expect(
        ROW_OF_EACH_FOLDER_OF_ISSUES_GITHUB.flatMap((other) =>
          findingsOfIssuesGithub({ [`${folder}/one.ts`]: writeImportsOf([`../${other.folder}/two.ts`]) }),
        ),
      ).toEqual(
        notBelow.map((other) => ({
          rule: "boros/adapter-folder",
          where: `packages/adapters/issues-github/src/${folder}/one.ts:1`,
          problem: `It imports ../${other.folder}/two.ts, and ${other.folder} is not below ${folder} in the order of the folders, which docs/architecture.md shows.`,
          fix: `Import only from ${folder}, from constants.ts and from the folders below. Move the code that both files need into a folder below the two, or move this file into a folder above the one it imports.`,
        })),
      );
    },
  );

  it("refuse a loose file and a folder that workspace-git may have and issues-github may not", () => {
    expect(
      findingsOfIssuesGithub({ "git-workspaces.ts": "", "trunk/remote.ts": "" }).map(
        ({ where, problem }) => ({
          where,
          problem,
        }),
      ),
    ).toEqual([
      {
        where: "packages/adapters/issues-github/src/git-workspaces.ts",
        problem:
          "It is loose in packages/adapters/issues-github/src/, where only index.ts, pull-requests.ts, checkup.ts, constants.ts may be.",
      },
      {
        where: "packages/adapters/issues-github/src/trunk/remote.ts",
        problem: "It is in trunk, which is not in the list of the folders of issues-github.",
      },
    ]);
  });
});
