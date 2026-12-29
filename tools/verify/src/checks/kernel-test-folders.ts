import type { Finding } from "../finding.ts";
import type { TextOfFile } from "./doc-paths.ts";
import { type PackageWithTestsInFolders, testFolderFindings } from "./package-folders.ts";

const KERNEL_WITH_TESTS_IN_FOLDERS: PackageWithTestsInFolders = {
  rule: "boros/kernel-test-folder",
  source: "packages/kernel/src/",
};

export function kernelTestFolderFindings(
  repositoryPaths: readonly string[],
  filesOfCode: readonly TextOfFile[],
): Finding[] {
  return testFolderFindings(KERNEL_WITH_TESTS_IN_FOLDERS, repositoryPaths, filesOfCode);
}
