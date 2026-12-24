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
import { findingsOfLinesTheChangeTouches } from "./names-not-comments-of-change.ts";
import { isSourcePath, type RepositoryFiles, readTextOfRepositoryFile } from "./repository-files.ts";
import { type ParsedSourceFile, type ParseSourceFile, withTypeScriptParser } from "./typescript-parser.ts";

export type ReadingOfRepository = Readonly<{
  root: string;
  sourcePaths: readonly string[];
  parseFileOfRepository: (path: string) => ParsedSourceFile;
  readTitlesOfTests: () => TitlesOfTests;
  readAnchorsOfMeasurements: () => ReadonlySet<string> | undefined;
}>;

function computeOnceWhenFirstRead<Computed>(compute: () => Computed): () => Computed {
  let held: { computed: Computed } | undefined;
  return () => {
    held ??= { computed: compute() };
    return held.computed;
  };
}

function startReadingOfRepository(
  repository: RepositoryFiles,
  parseSourceFile: ParseSourceFile,
): ReadingOfRepository {
  const parseFileOfRepository = (path: string) =>
    parseSourceFile(path, readTextOfRepositoryFile(repository, path));
  const sourcePaths = repository.paths.filter(isSourcePath);
  return {
    root: repository.root,
    sourcePaths,
    parseFileOfRepository,
    readTitlesOfTests: computeOnceWhenFirstRead(() => {
      const titles: TitlesOfTests = { alwaysRun: new Set(), runOnACondition: new Set() };
      for (const path of sourcePaths.filter(canFileDeclareTests)) {
        collectTitlesOfTests(parseFileOfRepository(path).syntaxTree, titles);
      }
      return titles;
    }),
    readAnchorsOfMeasurements: computeOnceWhenFirstRead(() =>
      repository.paths.includes(MEASUREMENTS_PATH)
        ? anchorsOfMarkdownHeadings(readTextOfRepositoryFile(repository, MEASUREMENTS_PATH))
        : undefined,
    ),
  };
}

function findingsOfSweptCode(reading: ReadingOfRepository, sweptPathPrefixes: readonly string[]): Finding[] {
  const sweptFiles = reading.sourcePaths
    .filter((path) => isPathUnderSweptPrefix(path, sweptPathPrefixes))
    .map(reading.parseFileOfRepository);
  return [
    ...sweptFiles.flatMap((file) => commentFindings(file)),
    ...sweptFiles.flatMap((file) =>
      whyLineFindings(file, reading.readTitlesOfTests, reading.readAnchorsOfMeasurements),
    ),
    ...sweptFiles.flatMap(functionNameFindings),
    ...functionNameTakenFindings(sweptFiles),
    ...functionBodyTakenFindings(sweptFiles),
  ];
}

export function namesNotCommentsFindings(
  repository: RepositoryFiles,
  sweptPathPrefixes: readonly string[],
  prefixesReadAsIfSwept: readonly string[] = [],
  patchOfChange?: string,
): Finding[] {
  const prefixesHeldWhole = [...sweptPathPrefixes, ...prefixesReadAsIfSwept];
  return [
    ...sweptListFindings(sweptPathPrefixes, PLANNED_SWEEP_ORDER),
    ...functionSizeListFindings(
      readTextOfRepositoryFile(repository, BIOME_CONFIGURATION_PATH),
      sweptPathPrefixes,
      PLANNED_SWEEP_ORDER,
    ),
    ...withTypeScriptParser((parseSourceFile) => {
      const reading = startReadingOfRepository(repository, parseSourceFile);
      return [
        ...findingsOfSweptCode(reading, prefixesHeldWhole),
        ...findingsOfLinesTheChangeTouches(reading, prefixesHeldWhole, patchOfChange),
      ];
    }),
  ];
}
