import type { Finding } from "../finding.ts";
import type { TextOfFile } from "../shared/doc-paths.ts";
import { ADAPTERS_IN_FOLDERS } from "./adapter-folders.ts";
import { testFolderFindings } from "./package-folders.ts";

const SOURCES_OF_PACKAGES_THAT_ARE_NO_ADAPTER = ["packages/jobs/src/", "packages/api/src/"];

const FOLDER_OF_AN_ADAPTER = /^packages\/adapters\/[^/]+\//;

function listSourcesOfSmallAdapters(repositoryPaths: readonly string[]): string[] {
  const foldersOfAdapters = new Set(repositoryPaths.flatMap((path) => FOLDER_OF_AN_ADAPTER.exec(path) ?? []));
  return [...foldersOfAdapters]
    .map((folder) => `${folder}src/`)
    .filter((source) => !ADAPTERS_IN_FOLDERS.some((adapter) => adapter.source === source));
}

export function smallPackageTestFolderFindings(
  repositoryPaths: readonly string[],
  filesOfCode: readonly TextOfFile[],
): Finding[] {
  return [...SOURCES_OF_PACKAGES_THAT_ARE_NO_ADAPTER, ...listSourcesOfSmallAdapters(repositoryPaths)].flatMap(
    (source) =>
      testFolderFindings({ rule: "boros/small-package-test-folder", source }, repositoryPaths, filesOfCode),
  );
}
