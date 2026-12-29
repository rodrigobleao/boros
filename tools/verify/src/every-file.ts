import { adapterFolderFindings } from "./checks/adapter-folders.ts";
import { applicationFolderFindings } from "./checks/application-folders.ts";
import { commandLineFolderFindings } from "./checks/command-line-folders.ts";
import { importsOfSourceFile } from "./checks/imports.ts";
import { kernelFolderFindings } from "./checks/kernel-folders.ts";
import { checkMatchedNothingFindings } from "./checks/matched-nothing.ts";
import { isManifestOfAPackage, packageEdgeFindings } from "./checks/package-edges.ts";
import {
  isDocumentPath,
  releaseNameInPathFindings,
  releaseNameInTitleFindings,
} from "./checks/release-names.ts";
import { smallPackageTestFolderFindings } from "./checks/small-package-test-folders.ts";
import { suppressionFindings } from "./checks/suppressions.ts";
import {
  type FileOfCode,
  UNOBSERVABLE_LINES_ALLOWED,
  unobservableLineFindings,
} from "./checks/unobservable-counts.ts";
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
      const imports = sourceFiles.flatMap(importsOfSourceFile);
      return [
        ...sourceFiles.flatMap(suppressionFindings),
        ...packageEdgeFindings(manifests, imports),
        ...applicationFolderFindings(repository.paths, sourceFiles, imports),
        ...commandLineFolderFindings(repository.paths, sourceFiles, imports),
        ...kernelFolderFindings(repository.paths, sourceFiles, imports),
        ...adapterFolderFindings(repository.paths, sourceFiles, imports),
        ...smallPackageTestFolderFindings(repository.paths, sourceFiles),
      ];
    }),
  ];
}

const CODE_THAT_THE_MUTATION_GATE_READS = ".ts";

const TEST_FILE_ENDING = ".test.ts";

function filesThatTheMutationGateReads(repository: RepositoryFiles): FileOfCode[] {
  return repository.paths
    .filter((path) => path.endsWith(CODE_THAT_THE_MUTATION_GATE_READS) && !path.endsWith(TEST_FILE_ENDING))
    .map((path) => ({ path, text: readTextOfRepositoryFile(repository, path) }));
}

/** The rules that hold for every file of the repository, swept or not. */
export function everyFileFindings(repository: RepositoryFiles): Finding[] {
  return [
    ...sourceFindingsOfRepository(repository),
    ...unobservableLineFindings(filesThatTheMutationGateReads(repository), UNOBSERVABLE_LINES_ALLOWED),
    ...repository.paths.filter(isDocumentPath).flatMap(releaseNameInPathFindings),
    ...repository.paths
      .filter(isDocumentPath)
      .map((path) => ({ path, text: readTextOfRepositoryFile(repository, path) }))
      .flatMap(releaseNameInTitleFindings),
  ];
}
