import { importsOfSourceFile } from "./checks/imports.ts";
import { checkMatchedNothingFindings } from "./checks/matched-nothing.ts";
import { isManifestOfAPackage, packageEdgeFindings } from "./checks/package-edges.ts";
import {
  isDocumentPath,
  releaseNameInPathFindings,
  releaseNameInTitleFindings,
} from "./checks/release-names.ts";
import { suppressionFindings } from "./checks/suppressions.ts";
import type { Finding } from "./finding.ts";
import { isSourcePath, type RepositoryFiles, readTextOfRepositoryFile } from "./repository-files.ts";
import { withTypeScriptParser } from "./typescript-parser.ts";

function sourceFindingsOfRepository(repository: RepositoryFiles): Finding[] {
  const sourcePaths = repository.paths.filter(isSourcePath);
  const manifests = repository.paths
    .filter(isManifestOfAPackage)
    .map((path) => ({ path, text: readTextOfRepositoryFile(repository, path) }));
  return [
    ...checkMatchedNothingFindings("boros/no-suppression", "**/*.ts", sourcePaths),
    ...checkMatchedNothingFindings(
      "boros/package-edge",
      "packages/*/package.json",
      manifests.map((manifest) => manifest.path),
    ),
    ...withTypeScriptParser((parseSourceFile) => {
      const sourceFiles = sourcePaths.map((path) =>
        parseSourceFile(path, readTextOfRepositoryFile(repository, path)),
      );
      return [
        ...sourceFiles.flatMap(suppressionFindings),
        ...packageEdgeFindings(manifests, sourceFiles.flatMap(importsOfSourceFile)),
      ];
    }),
  ];
}

/** The rules that hold for every file of the repository, swept or not. */
export function everyFileFindings(repository: RepositoryFiles): Finding[] {
  return [
    ...sourceFindingsOfRepository(repository),
    ...repository.paths.filter(isDocumentPath).flatMap(releaseNameInPathFindings),
    ...repository.paths
      .filter(isDocumentPath)
      .map((path) => ({ path, text: readTextOfRepositoryFile(repository, path) }))
      .flatMap(releaseNameInTitleFindings),
  ];
}
