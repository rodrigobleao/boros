import { commentFindings } from "./checks/comments.ts";
import { canFileDeclareTests } from "./checks/file-kinds.ts";
import { functionBodyTakenFindings } from "./checks/function-bodies.ts";
import { functionNameFindings, functionNameTakenFindings } from "./checks/function-names.ts";
import { BIOME_CONFIGURATION_PATH, functionSizeListFindings } from "./checks/function-size-list.ts";
import { anchorsOfMarkdownHeadings, MEASUREMENTS_PATH } from "./checks/measurement-anchors.ts";
import { isPathUnderSweptPrefix, PLANNED_SWEEP_ORDER, sweptListFindings } from "./checks/swept.ts";
import { collectTitlesOfTests, type TitlesOfTests } from "./checks/test-titles.ts";
import { whyLineFindings } from "./checks/why-lines.ts";
import type { Finding } from "./finding.ts";
import { isSourcePath, type RepositoryFiles, readTextOfRepositoryFile } from "./repository-files.ts";
import { withTypeScriptParser } from "./typescript-parser.ts";

function computeOnceWhenFirstRead<Computed>(compute: () => Computed): () => Computed {
  let held: { computed: Computed } | undefined;
  return () => {
    held ??= { computed: compute() };
    return held.computed;
  };
}

function findingsOfSweptCode(repository: RepositoryFiles, sweptPathPrefixes: readonly string[]): Finding[] {
  return withTypeScriptParser((parseSourceFile) => {
    const parseFileOfRepository = (path: string) =>
      parseSourceFile(path, readTextOfRepositoryFile(repository, path));
    const sourcePaths = repository.paths.filter(isSourcePath);
    const sweptFiles = sourcePaths
      .filter((path) => isPathUnderSweptPrefix(path, sweptPathPrefixes))
      .map(parseFileOfRepository);
    const readTitlesOfTests = computeOnceWhenFirstRead(() => {
      const titles: TitlesOfTests = { alwaysRun: new Set(), runOnACondition: new Set() };
      for (const path of sourcePaths.filter(canFileDeclareTests)) {
        collectTitlesOfTests(parseFileOfRepository(path).syntaxTree, titles);
      }
      return titles;
    });
    const readAnchorsOfMeasurements = computeOnceWhenFirstRead(() =>
      repository.paths.includes(MEASUREMENTS_PATH)
        ? anchorsOfMarkdownHeadings(readTextOfRepositoryFile(repository, MEASUREMENTS_PATH))
        : undefined,
    );
    return [
      ...sweptFiles.flatMap(commentFindings),
      ...sweptFiles.flatMap((file) => whyLineFindings(file, readTitlesOfTests, readAnchorsOfMeasurements)),
      ...sweptFiles.flatMap(functionNameFindings),
      ...functionNameTakenFindings(sweptFiles),
      ...functionBodyTakenFindings(sweptFiles),
    ];
  });
}

export function namesNotCommentsFindings(
  repository: RepositoryFiles,
  sweptPathPrefixes: readonly string[],
  prefixesReadAsIfSwept: readonly string[] = [],
): Finding[] {
  return [
    ...sweptListFindings(sweptPathPrefixes, PLANNED_SWEEP_ORDER),
    ...functionSizeListFindings(
      readTextOfRepositoryFile(repository, BIOME_CONFIGURATION_PATH),
      sweptPathPrefixes,
      PLANNED_SWEEP_ORDER,
    ),
    ...findingsOfSweptCode(repository, [...sweptPathPrefixes, ...prefixesReadAsIfSwept]),
  ];
}
