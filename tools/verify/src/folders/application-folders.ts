import type { Finding } from "../finding.ts";
import type { TextOfFile } from "../shared/doc-paths.ts";
import type { ImportOfFile } from "../shared/imports.ts";
import { type PackageInFolders, packageFolderFindings } from "./package-folders.ts";

const MAX_SOURCE_FILES_IN_SHARED = 5;

const APPLICATION_IN_FOLDERS: PackageInFolders = {
  rule: "boros/application-folder",
  name: "the application",
  source: "packages/application/src/",
  rowsOfFoldersFromTheTop: [
    ["weekly"],
    ["improve", "issues"],
    ["service"],
    ["notifications", "recovery", "rounds"],
    ["planning", "queue", "reports", "review", "runs"],
    ["readings"],
    ["gates"],
    ["sending"],
    ["briefs", "installation", "merge", "requests"],
    ["agent"],
    ["orders"],
    ["log", "project", "shared"],
  ],
  filesThatMayBeLoose: ["index.ts", "ports.ts", "platform.d.ts"],
  looseFilesThatAnyFolderMayImport: ["ports.ts"],
  maxSourceFilesInShared: MAX_SOURCE_FILES_IN_SHARED,
  pathOfThisList: "tools/verify/src/folders/application-folders.ts",
};

export function applicationFolderFindings(
  repositoryPaths: readonly string[],
  filesOfCode: readonly TextOfFile[],
  imports: readonly ImportOfFile[],
): Finding[] {
  return packageFolderFindings(APPLICATION_IN_FOLDERS, repositoryPaths, filesOfCode, imports);
}
