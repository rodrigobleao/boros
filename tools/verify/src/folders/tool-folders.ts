import type { Finding } from "../finding.ts";
import type { TextOfFile } from "../shared/doc-paths.ts";
import type { ImportOfFile } from "../shared/imports.ts";
import {
  type PackageInFolders,
  type PackageWithTestsInFolders,
  packageFolderFindings,
  testFolderFindings,
} from "./package-folders.ts";

const RULE_OF_THE_TOOLS = "boros/tool-folder";
const MAX_SOURCE_FILES_IN_SHARED = 5;

const SAME_FOR_EACH_TOOL_IN_FOLDERS = {
  rule: RULE_OF_THE_TOOLS,
  looseFilesHaveTests: true,
  maxSourceFilesInShared: MAX_SOURCE_FILES_IN_SHARED,
  pathOfThisList: "tools/verify/src/folders/tool-folders.ts",
} as const;

const TOOLS_IN_FOLDERS: readonly PackageInFolders[] = [
  {
    ...SAME_FOR_EACH_TOOL_IN_FOLDERS,
    name: "tools/mutation",
    source: "tools/mutation/src/",
    rowsOfFoldersFromTheTop: [
      ["shards", "proof"],
      ["preparation", "verdict", "kept"],
      ["runs"],
      ["mutants"],
      ["shared"],
    ],
    filesThatMayBeLoose: ["cli.ts", "constants.ts"],
    looseFilesThatAnyFolderMayImport: ["constants.ts"],
  },
  {
    ...SAME_FOR_EACH_TOOL_IN_FOLDERS,
    name: "tools/verify",
    source: "tools/verify/src/",
    rowsOfFoldersFromTheTop: [["folders", "names", "documents", "repository"], ["shared"]],
    filesThatMayBeLoose: [
      "change-under-review.ts",
      "cli.ts",
      "constants.ts",
      "documents.ts",
      "every-file.ts",
      "finding.ts",
      "forge-guards.ts",
      "git-commits.ts",
      "git-paths.ts",
      "language.ts",
      "names-not-comments-of-change.ts",
      "names-not-comments.ts",
      "outside-a-run.ts",
      "repository-files.ts",
      "run-sandbox.ts",
      "sandbox-tests-skipped.ts",
      "tests-tried-again.ts",
      "typescript-parser.ts",
    ],
    looseFilesThatAnyFolderMayImport: [
      "constants.ts",
      "finding.ts",
      "repository-files.ts",
      "typescript-parser.ts",
    ],
  },
];

const TOOL_WITH_TESTS_IN_FOLDERS: PackageWithTestsInFolders = {
  rule: RULE_OF_THE_TOOLS,
  source: "tools/sweep/src/",
};

export function toolFolderFindings(
  repositoryPaths: readonly string[],
  filesOfCode: readonly TextOfFile[],
  imports: readonly ImportOfFile[],
): Finding[] {
  return [
    ...TOOLS_IN_FOLDERS.flatMap((tool) => packageFolderFindings(tool, repositoryPaths, filesOfCode, imports)),
    ...testFolderFindings(TOOL_WITH_TESTS_IN_FOLDERS, repositoryPaths, filesOfCode),
  ];
}
