import { suppressionFindings } from "./checks/suppressions.ts";
import type { Finding } from "./finding.ts";
import { isSourcePath, type RepositoryFiles, readTextOfRepositoryFile } from "./repository-files.ts";
import { withTypeScriptParser } from "./typescript-parser.ts";

/** The rules that hold for every file of the repository, swept or not. */
export function everyFileFindings(repository: RepositoryFiles): Finding[] {
  return withTypeScriptParser((parseSourceFile) =>
    repository.paths
      .filter(isSourcePath)
      .map((path) => parseSourceFile(path, readTextOfRepositoryFile(repository, path)))
      .flatMap(suppressionFindings),
  );
}
