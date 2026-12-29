import type { Finding } from "../finding.ts";
import type { TextOfFile } from "../shared/doc-paths.ts";
import type { ImportOfFile } from "../shared/imports.ts";
import { type PackageInFolders, packageFolderFindings } from "./package-folders.ts";

const MAX_SOURCE_FILES_IN_SHARED = 5;

const SAME_FOR_EACH_ADAPTER = {
  rule: "boros/adapter-folder",
  looseFilesHaveTests: true,
  maxSourceFilesInShared: MAX_SOURCE_FILES_IN_SHARED,
  pathOfThisList: "tools/verify/src/folders/adapter-folders.ts",
} as const;

export const ADAPTERS_IN_FOLDERS: readonly PackageInFolders[] = [
  {
    ...SAME_FOR_EACH_ADAPTER,
    name: "workspace-git",
    source: "packages/adapters/workspace-git/src/",
    rowsOfFoldersFromTheTop: [["workspaces"], ["seal", "trunk"], ["candidate"], ["reading"], ["shared"]],
    filesThatMayBeLoose: ["index.ts", "git-workspaces.ts", "integrate.ts", "checkup.ts"],
    looseFilesThatAnyFolderMayImport: [],
  },
  {
    ...SAME_FOR_EACH_ADAPTER,
    name: "issues-github",
    source: "packages/adapters/issues-github/src/",
    rowsOfFoldersFromTheTop: [["checks", "issues"], ["shared"]],
    filesThatMayBeLoose: ["index.ts", "pull-requests.ts", "checkup.ts", "constants.ts"],
    looseFilesThatAnyFolderMayImport: ["constants.ts"],
  },
];

export function adapterFolderFindings(
  repositoryPaths: readonly string[],
  filesOfCode: readonly TextOfFile[],
  imports: readonly ImportOfFile[],
): Finding[] {
  return ADAPTERS_IN_FOLDERS.flatMap((adapter) =>
    packageFolderFindings(adapter, repositoryPaths, filesOfCode, imports),
  );
}
