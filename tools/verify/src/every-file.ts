import {
  isDocumentPath,
  releaseNameInPathFindings,
  releaseNameInTitleFindings,
} from "./documents/release-names.ts";
import type { Finding } from "./finding.ts";
import { adapterFolderFindings } from "./folders/adapter-folders.ts";
import { applicationFolderFindings } from "./folders/application-folders.ts";
import { commandLineFolderFindings } from "./folders/command-line-folders.ts";
import { kernelFolderFindings } from "./folders/kernel-folders.ts";
import { isManifestOfAPackage, packageEdgeFindings } from "./folders/package-edges.ts";
import { smallPackageTestFolderFindings } from "./folders/small-package-test-folders.ts";
import { toolFolderFindings } from "./folders/tool-folders.ts";
import { suppressionFindings } from "./names/suppressions.ts";
import {
  type FileOfCode,
  UNOBSERVABLE_LINES_ALLOWED,
  unobservableLineFindings,
} from "./repository/unobservable-counts.ts";
import { isSourcePath, type RepositoryFiles, readTextOfRepositoryFile } from "./repository-files.ts";
import { importsOfSourceFile } from "./shared/imports.ts";
import { checkMatchedNothingFindings } from "./shared/matched-nothing.ts";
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
        ...toolFolderFindings(repository.paths, sourceFiles, imports),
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
