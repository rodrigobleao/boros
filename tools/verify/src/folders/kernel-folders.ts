import type { Finding } from "../finding.ts";
import type { TextOfFile } from "../shared/doc-paths.ts";
import type { ImportOfFile } from "../shared/imports.ts";
import { type PackageInFolders, packageFolderFindings } from "./package-folders.ts";

const MAX_SOURCE_FILES_IN_SHARED = 9;

const KERNEL_IN_FOLDERS: PackageInFolders = {
  rule: "boros/kernel-folder",
  name: "the kernel",
  source: "packages/kernel/src/",
  rowsOfFoldersFromTheTop: [
    ["effects", "scheduling"],
    ["decide", "evolve"],
    ["retry"],
    ["state"],
    ["comparison", "policy"],
    ["plan"],
    ["envelope", "keys"],
    ["shared"],
  ],
  filesThatMayBeLoose: ["index.ts"],
  looseFilesThatAnyFolderMayImport: [],
  maxSourceFilesInShared: MAX_SOURCE_FILES_IN_SHARED,
  pathOfThisList: "tools/verify/src/folders/kernel-folders.ts",
};

export function kernelFolderFindings(
  repositoryPaths: readonly string[],
  filesOfCode: readonly TextOfFile[],
  imports: readonly ImportOfFile[],
): Finding[] {
  return packageFolderFindings(KERNEL_IN_FOLDERS, repositoryPaths, filesOfCode, imports);
}
