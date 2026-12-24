import { checkMatchedNothingFindings } from "./checks/matched-nothing.ts";
import {
  isDocumentPath,
  releaseNameInPathFindings,
  releaseNameInTitleFindings,
} from "./checks/release-names.ts";
import { suppressionFindings } from "./checks/suppressions.ts";
import type { Finding } from "./finding.ts";
import { isSourcePath, type RepositoryFiles, readTextOfRepositoryFile } from "./repository-files.ts";
import { withTypeScriptParser } from "./typescript-parser.ts";

function suppressionFindingsOfRepository(repository: RepositoryFiles): Finding[] {
  const sourcePaths = repository.paths.filter(isSourcePath);
  return [
    ...checkMatchedNothingFindings("boros/no-suppression", "**/*.ts", sourcePaths),
    ...withTypeScriptParser((parseSourceFile) =>
      sourcePaths
        .map((path) => parseSourceFile(path, readTextOfRepositoryFile(repository, path)))
        .flatMap(suppressionFindings),
    ),
  ];
}

/** The rules that hold for every file of the repository, swept or not. */
export function everyFileFindings(repository: RepositoryFiles): Finding[] {
  return [
    ...suppressionFindingsOfRepository(repository),
    ...repository.paths.filter(isDocumentPath).flatMap(releaseNameInPathFindings),
    ...repository.paths
      .filter(isDocumentPath)
      .map((path) => ({ path, text: readTextOfRepositoryFile(repository, path) }))
      .flatMap(releaseNameInTitleFindings),
  ];
}
