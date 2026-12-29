import type { Finding } from "../finding.ts";
import type { TextOfFile } from "./doc-paths.ts";
import type { ImportOfFile } from "./imports.ts";
import { type PackageInFolders, packageFolderFindings } from "./package-folders.ts";

const MAX_SOURCE_FILES_IN_SHARED = 5;

const COMMAND_LINE_IN_FOLDERS: PackageInFolders = {
  rule: "boros/command-line-folder",
  name: "the command line",
  source: "packages/cli/src/",
  rowsOfFoldersFromTheTop: [
    ["commands"],
    ["doctor"],
    ["reports", "service"],
    ["updates"],
    ["backups", "history"],
    ["installation", "shared"],
  ],
  filesThatMayBeLoose: ["main.ts", "runner-main.ts", "constants.ts"],
  looseFilesThatAnyFolderMayImport: ["constants.ts"],
  maxSourceFilesInShared: MAX_SOURCE_FILES_IN_SHARED,
  pathOfThisList: "tools/verify/src/checks/command-line-folders.ts",
};

export function commandLineFolderFindings(
  repositoryPaths: readonly string[],
  filesOfCode: readonly TextOfFile[],
  imports: readonly ImportOfFile[],
): Finding[] {
  return packageFolderFindings(COMMAND_LINE_IN_FOLDERS, repositoryPaths, filesOfCode, imports);
}
